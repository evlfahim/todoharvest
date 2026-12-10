/**
 * JSON Schema (draft 2020-12) for the HarvestResult produced by harvest().
 *
 * Exported as a plain object so consumers can write it to disk, embed it in
 * CI validation steps, or hand it to any JSON Schema validator. The schema
 * is hand-written (zero runtime dependencies) and kept in sync with the
 * types in types.ts.
 */

/** JSON Schema for a single HarvestResult document. */
export const HARVEST_RESULT_SCHEMA = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://todoharvest.dev/schemas/harvest-result.schema.json",
  title: "HarvestResult",
  description: "Output of @todoharvest/core harvest(): ranked TODO/FIXME/HACK markers with git context.",
  type: "object",
  required: ["version", "generatedAt", "repoRoot", "markers", "summary"],
  additionalProperties: false,
  properties: {
    version: {
      type: "string",
      description: "Core engine version that produced this result."
    },
    generatedAt: {
      type: "string",
      format: "date-time",
      description: "ISO 8601 timestamp when the harvest ran."
    },
    repoRoot: {
      type: "string",
      description: "Absolute path of the scanned repository root."
    },
    markers: {
      type: "array",
      description: "Markers, joined with blame/churn/deps/risk context, in rank order.",
      items: { $ref: "#/$defs/markerRecord" }
    },
    summary: { $ref: "#/$defs/harvestSummary" },
    baseline: {
      description: "Present only when harvest() ran with `since`; markers are then filtered to new/newly-orphaned.",
      $ref: "#/$defs/baselineInfo"
    }
  },
  $defs: {
    marker: {
      type: "object",
      required: ["kind", "file", "line", "column", "text", "comment", "tickets", "continuation"],
      additionalProperties: false,
      properties: {
        kind: {
          type: "string",
          enum: ["TODO", "FIXME", "HACK", "XXX", "BUG", "NOTE"]
        },
        file: { type: "string", description: "Repository-relative file path." },
        line: { type: "integer", minimum: 1, description: "1-based line number." },
        column: { type: "integer", minimum: 1, description: "1-based column." },
        text: { type: "string", description: "Marker text including continuation lines." },
        comment: { type: "string", description: "Text after the keyword on the first line." },
        owner: { type: "string", description: "@owner handle, without the @." },
        tickets: {
          type: "array",
          items: { type: "string" },
          description: "#ticket references (e.g. \"123\", \"PROJ-456\")."
        },
        priority: { type: "integer", minimum: 1, maximum: 5, description: "1 = highest." },
        continuation: {
          type: "array",
          items: { type: "string" },
          description: "Continuation lines belonging to this marker."
        }
      }
    },
    blameInfo: {
      type: "object",
      required: ["author", "authorEmail", "commit", "date", "ageDays", "message"],
      additionalProperties: false,
      properties: {
        author: { type: "string" },
        authorEmail: { type: "string" },
        commit: { type: "string", description: "Full commit SHA." },
        date: { type: "string", format: "date-time" },
        ageDays: { type: "integer", minimum: 0 },
        message: { type: "string", description: "Commit subject." }
      }
    },
    churnInfo: {
      type: "object",
      required: [
        "commits90d",
        "contributors90d",
        "lastTouched",
        "linesAddedSlope",
        "hotnessPercentile"
      ],
      additionalProperties: false,
      properties: {
        commits90d: { type: "integer", minimum: 0 },
        contributors90d: { type: "integer", minimum: 0 },
        lastTouched: { type: "string", format: "date-time" },
        linesAddedSlope: { type: "number", description: "Lines added per day over the window." },
        hotnessPercentile: { type: "number", minimum: 0, maximum: 100 }
      }
    },
    depsInfo: {
      type: "object",
      required: ["directImporters", "transitiveImporters", "isEntryPoint"],
      additionalProperties: false,
      properties: {
        directImporters: { type: "integer", minimum: 0 },
        transitiveImporters: { type: "integer", minimum: 0 },
        isEntryPoint: { type: "boolean" }
      }
    },
    riskScore: {
      type: "object",
      required: ["score", "breakdown", "rank"],
      additionalProperties: false,
      properties: {
        score: { type: "number", minimum: 0, maximum: 100 },
        breakdown: {
          type: "object",
          additionalProperties: { type: "number" }
        },
        rank: { type: "integer", minimum: 1 }
      }
    },
    markerRecord: {
      type: "object",
      required: ["marker"],
      additionalProperties: false,
      properties: {
        marker: { $ref: "#/$defs/marker" },
        blame: { $ref: "#/$defs/blameInfo" },
        churn: { $ref: "#/$defs/churnInfo" },
        deps: { $ref: "#/$defs/depsInfo" },
        risk: { $ref: "#/$defs/riskScore" }
      }
    },
    harvestSummary: {
      type: "object",
      required: ["totalMarkers", "byKind", "byOwner", "maxRisk"],
      additionalProperties: false,
      properties: {
        totalMarkers: { type: "integer", minimum: 0 },
        byKind: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 0 }
        },
        byOwner: {
          type: "object",
          additionalProperties: { type: "integer", minimum: 0 }
        },
        maxRisk: { type: "number", minimum: 0, maximum: 100 }
      }
    },
    baselineInfo: {
      type: "object",
      required: ["ref", "commit", "newMarkers", "newlyOrphaned"],
      additionalProperties: false,
      properties: {
        ref: { type: "string", description: "The git ref passed as `since`." },
        commit: { type: "string", description: "Full commit SHA the ref resolved to." },
        newMarkers: { type: "integer", minimum: 0 },
        newlyOrphaned: { type: "integer", minimum: 0 }
      }
    }
  }
} as const;

/**
 * Write the HarvestResult JSON schema to a file. Returns the schema object
 * for convenience.
 */
export async function writeSchemaFile(
  filePath: string,
  fsWrite: (path: string, data: string) => Promise<void>
): Promise<typeof HARVEST_RESULT_SCHEMA> {
  await fsWrite(filePath, `${JSON.stringify(HARVEST_RESULT_SCHEMA, null, 2)}\n`);
  return HARVEST_RESULT_SCHEMA;
}