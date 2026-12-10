/**
 * Risk scorer tests: component normalization, weighted totals, deterministic
 * tie-breaking, and the synthetic "hottest marker" scenario — a marker that is
 * a HACK, old, in the hottest file, with a large blast radius and no owner
 * must exceed a high risk threshold, and ranking must be stable across runs.
 */

import { describe, expect, it } from "vitest";

import {
  AGE_SATURATION_DAYS,
  BLAST_SATURATION_IMPORTERS,
  DEFAULT_RISK_WEIGHTS,
  RECENCY_WINDOW_DAYS,
  ageComponent,
  blastComponent,
  churnComponent,
  kindComponent,
  ownershipComponent,
  rankMarkers,
  recencyComponent,
  scoreMarkerRecord,
  type RiskWeights
} from "../src/index.js";
import type { ChurnInfo, DepsInfo, Marker, MarkerRecord } from "../src/index.js";

/** Fixed "now" so recency math is deterministic. */
const NOW = new Date("2024-03-10T12:00:00Z");

/** Build a minimal marker with sensible defaults. */
function makeMarker(overrides: Partial<Marker> = {}): Marker {
  return {
    kind: "TODO",
    file: "src/a.ts",
    line: 1,
    column: 1,
    text: "TODO: something",
    comment: "something",
    tickets: [],
    continuation: [],
    ...overrides
  };
}

/** Build a ChurnInfo with defaults. */
function makeChurn(overrides: Partial<ChurnInfo> = {}): ChurnInfo {
  return {
    commits90d: 0,
    contributors90d: 0,
    lastTouched: "",
    linesAddedSlope: 0,
    hotnessPercentile: 0,
    ...overrides
  };
}

/** Build a DepsInfo with defaults. */
function makeDeps(overrides: Partial<DepsInfo> = {}): DepsInfo {
  return {
    directImporters: 0,
    transitiveImporters: 0,
    isEntryPoint: false,
    ...overrides
  };
}

describe("component normalization", () => {
  it("kind severity orders HACK/XXX/BUG > FIXME > TODO > NOTE", () => {
    expect(kindComponent("HACK")).toBe(1);
    expect(kindComponent("XXX")).toBe(1);
    expect(kindComponent("BUG")).toBe(1);
    expect(kindComponent("FIXME")).toBe(0.7);
    expect(kindComponent("TODO")).toBe(0.4);
    expect(kindComponent("NOTE")).toBe(0.1);
  });

  it("age saturates at AGE_SATURATION_DAYS and clamps negatives", () => {
    expect(ageComponent(0)).toBe(0);
    expect(ageComponent(-5)).toBe(0);
    expect(ageComponent(undefined)).toBe(0);
    expect(ageComponent(AGE_SATURATION_DAYS / 2)).toBeCloseTo(0.5, 10);
    expect(ageComponent(AGE_SATURATION_DAYS)).toBe(1);
    expect(ageComponent(AGE_SATURATION_DAYS * 10)).toBe(1);
  });

  it("churn maps the 0..100 hotness percentile to 0..1", () => {
    expect(churnComponent(undefined)).toBe(0);
    expect(churnComponent(makeChurn({ hotnessPercentile: 0 }))).toBe(0);
    expect(churnComponent(makeChurn({ hotnessPercentile: 50 }))).toBe(0.5);
    expect(churnComponent(makeChurn({ hotnessPercentile: 100 }))).toBe(1);
  });

  it("blast is log-scaled, saturates at BLAST_SATURATION_IMPORTERS, entry points max out", () => {
    expect(blastComponent(undefined)).toBe(0);
    expect(blastComponent(makeDeps())).toBe(0);
    expect(blastComponent(makeDeps({ isEntryPoint: true }))).toBe(1);
    // 10 importers: log10(11)/log10(21) ≈ 0.77
    expect(blastComponent(makeDeps({ directImporters: 10 }))).toBeCloseTo(
      Math.log10(11) / Math.log10(1 + BLAST_SATURATION_IMPORTERS),
      10
    );
    // 100 importers clamps to 1
    expect(blastComponent(makeDeps({ directImporters: 100 }))).toBe(1);
    // direct + transitive add up
    expect(
      blastComponent(makeDeps({ directImporters: 5, transitiveImporters: 5 }))
    ).toBe(blastComponent(makeDeps({ directImporters: 10 })));
  });

  it("ownership: unowned is riskiest, owner-mismatch ambiguous, owner-match safest", () => {
    const blame = {
      author: "Ada Lovelace",
      authorEmail: "ada@example.com",
      commit: "abc123",
      date: "2024-01-01T00:00:00Z",
      ageDays: 60,
      message: "commit"
    };
    expect(ownershipComponent(makeMarker(), blame)).toBe(1);
    expect(ownershipComponent(makeMarker({ owner: "grace" }), undefined)).toBe(0.5);
    expect(ownershipComponent(makeMarker({ owner: "Ada Lovelace" }), blame)).toBe(0.1);
    expect(ownershipComponent(makeMarker({ owner: "grace" }), blame)).toBe(0.4);
  });

  it("recency decays linearly over RECENCY_WINDOW_DAYS", () => {
    expect(recencyComponent(undefined, NOW)).toBe(0);
    expect(recencyComponent(makeChurn(), NOW)).toBe(0); // lastTouched ""
    expect(recencyComponent(makeChurn({ lastTouched: NOW.toISOString() }), NOW)).toBe(1);
    const half = new Date(NOW.getTime() - (RECENCY_WINDOW_DAYS / 2) * 86_400_000);
    expect(
      recencyComponent(makeChurn({ lastTouched: half.toISOString() }), NOW)
    ).toBeCloseTo(0.5, 10);
    const ancient = new Date(NOW.getTime() - RECENCY_WINDOW_DAYS * 2 * 86_400_000);
    expect(recencyComponent(makeChurn({ lastTouched: ancient.toISOString() }), NOW)).toBe(0);
  });
});

describe("scoreMarkerRecord", () => {
  it("computes the weighted total from the component breakdown", () => {
    const record: MarkerRecord = {
      marker: makeMarker({ kind: "FIXME" }),
      blame: {
        author: "Ada",
        authorEmail: "ada@example.com",
        commit: "abc",
        date: "2023-09-10T00:00:00Z",
        ageDays: 182.5,
        message: "old fix"
      },
      churn: makeChurn({ hotnessPercentile: 80, lastTouched: NOW.toISOString() }),
      deps: makeDeps({ directImporters: 3 })
    };
    const risk = scoreMarkerRecord(record, { now: NOW });
    const expected =
      DEFAULT_RISK_WEIGHTS.kind * kindComponent("FIXME") +
      DEFAULT_RISK_WEIGHTS.age * ageComponent(182.5) +
      DEFAULT_RISK_WEIGHTS.churn * churnComponent(record.churn) +
      DEFAULT_RISK_WEIGHTS.blast * blastComponent(record.deps) +
      DEFAULT_RISK_WEIGHTS.ownership * ownershipComponent(record.marker, record.blame) +
      DEFAULT_RISK_WEIGHTS.recency * recencyComponent(record.churn, NOW);
    expect(risk.score).toBeCloseTo(Math.round(expected * 10) / 10, 10);
    expect(risk.breakdown.kind).toBe(0.7);
    expect(risk.breakdown.churn).toBe(0.8);
    expect(risk.rank).toBe(0); // rank is assigned by rankMarkers
  });

  it("honors custom weights", () => {
    const weights: RiskWeights = {
      kind: 100,
      age: 0,
      churn: 0,
      blast: 0,
      ownership: 0,
      recency: 0
    };
    const record: MarkerRecord = { marker: makeMarker({ kind: "HACK" }) };
    expect(scoreMarkerRecord(record, { weights }).score).toBe(100);
    const record2: MarkerRecord = { marker: makeMarker({ kind: "NOTE" }) };
    expect(scoreMarkerRecord(record2, { weights }).score).toBe(10);
  });

  it("a bare marker with no context still scores on kind + ownership", () => {
    const record: MarkerRecord = { marker: makeMarker({ kind: "TODO" }) };
    const risk = scoreMarkerRecord(record, { now: NOW });
    const expected =
      DEFAULT_RISK_WEIGHTS.kind * 0.4 + DEFAULT_RISK_WEIGHTS.ownership * 1;
    expect(risk.score).toBeCloseTo(Math.round(expected * 10) / 10, 10);
  });

  it("clamps the score into 0..100", () => {
    const weights: RiskWeights = {
      kind: 200,
      age: 0,
      churn: 0,
      blast: 0,
      ownership: 0,
      recency: 0
    };
    const record: MarkerRecord = { marker: makeMarker({ kind: "HACK" }) };
    expect(scoreMarkerRecord(record, { weights }).score).toBe(100);
  });
});

describe("synthetic hottest marker", () => {
  /** The hottest marker: HACK, 2 years old, hottest file, big blast radius, unowned. */
  const hottest: MarkerRecord = {
    marker: makeMarker({
      kind: "HACK",
      file: "src/core/engine.ts",
      line: 42,
      text: "HACK: rewrite this whole thing"
    }),
    blame: {
      author: "Ada Lovelace",
      authorEmail: "ada@example.com",
      commit: "deadbeef",
      date: "2022-03-10T00:00:00Z",
      ageDays: 730,
      message: "quick hack"
    },
    churn: makeChurn({
      commits90d: 57,
      contributors90d: 9,
      lastTouched: NOW.toISOString(),
      hotnessPercentile: 100
    }),
    deps: makeDeps({ directImporters: 12, transitiveImporters: 30 })
  };

  it("scores above the high-risk threshold (>= 85)", () => {
    const risk = scoreMarkerRecord(hottest, { now: NOW });
    expect(risk.score).toBeGreaterThanOrEqual(85);
    expect(risk.score).toBeLessThanOrEqual(100);
  });

  it("every component is at or near its maximum", () => {
    const risk = scoreMarkerRecord(hottest, { now: NOW });
    expect(risk.breakdown.kind).toBe(1);
    expect(risk.breakdown.age).toBe(1);
    expect(risk.breakdown.churn).toBe(1);
    expect(risk.breakdown.ownership).toBe(1);
    expect(risk.breakdown.recency).toBe(1);
    expect(risk.breakdown.blast).toBeGreaterThan(0.9);
  });

  it("outranks every other synthetic marker", () => {
    const others: MarkerRecord[] = [
      {
        marker: makeMarker({ kind: "NOTE", file: "docs/readme.md", line: 3 }),
        churn: makeChurn({ hotnessPercentile: 5 }),
        deps: makeDeps()
      },
      {
        marker: makeMarker({ kind: "TODO", file: "src/util.ts", line: 10 }),
        blame: {
          author: "Ada",
          authorEmail: "ada@example.com",
          commit: "abc",
          date: "2024-03-01T00:00:00Z",
          ageDays: 9,
          message: "recent"
        },
        churn: makeChurn({ hotnessPercentile: 20, lastTouched: "2024-03-01T00:00:00Z" }),
        deps: makeDeps({ directImporters: 1 })
      },
      {
        marker: makeMarker({ kind: "FIXME", file: "src/old.ts", line: 7 }),
        churn: makeChurn({ hotnessPercentile: 40 }),
        deps: makeDeps({ directImporters: 2 })
      }
    ];
    const ranked = rankMarkers([hottest, ...others], { now: NOW });
    expect(ranked[0]!.marker.file).toBe("src/core/engine.ts");
    expect(ranked[0]!.risk!.rank).toBe(1);
    expect(ranked[0]!.risk!.score).toBeGreaterThanOrEqual(85);
  });
});

describe("deterministic ranking", () => {
  /** A set with deliberate score ties to exercise tie-breaking. */
  function buildRecords(): MarkerRecord[] {
    return [
      {
        marker: makeMarker({ kind: "TODO", file: "src/z.ts", line: 5 }),
        churn: makeChurn({ hotnessPercentile: 50 })
      },
      {
        marker: makeMarker({ kind: "TODO", file: "src/a.ts", line: 9 }),
        churn: makeChurn({ hotnessPercentile: 50 })
      },
      {
        marker: makeMarker({ kind: "TODO", file: "src/a.ts", line: 2 }),
        churn: makeChurn({ hotnessPercentile: 50 })
      },
      {
        marker: makeMarker({ kind: "HACK", file: "src/m.ts", line: 1 }),
        churn: makeChurn({ hotnessPercentile: 100 }),
        deps: makeDeps({ directImporters: 8 })
      }
    ];
  }

  it("assigns contiguous 1-based ranks, highest score first", () => {
    const ranked = rankMarkers(buildRecords(), { now: NOW });
    expect(ranked.map((r) => r.risk!.rank)).toEqual([1, 2, 3, 4]);
    for (let i = 1; i < ranked.length; i++) {
      expect(ranked[i - 1]!.risk!.score).toBeGreaterThanOrEqual(ranked[i]!.risk!.score);
    }
    // The HACK in the hottest file with importers must be rank 1.
    expect(ranked[0]!.marker.file).toBe("src/m.ts");
  });

  it("breaks ties by file, then line", () => {
    const ranked = rankMarkers(buildRecords(), { now: NOW });
    const tied = ranked.filter((r) => r.risk!.score === ranked[1]!.risk!.score);
    expect(tied.length).toBe(3);
    expect(tied.map((r) => `${r.marker.file}:${r.marker.line}`)).toEqual([
      "src/a.ts:2",
      "src/a.ts:9",
      "src/z.ts:5"
    ]);
  });

  it("ordering is stable across repeated runs and independent of input order", () => {
    const first = rankMarkers(buildRecords(), { now: NOW });
    const second = rankMarkers(buildRecords(), { now: NOW });
    const shuffled = rankMarkers([...buildRecords()].reverse(), { now: NOW });
    const key = (records: MarkerRecord[]): string =>
      records
        .map((r) => `${r.risk!.rank}|${r.marker.file}:${r.marker.line}|${r.risk!.score}`)
        .join(";");
    expect(key(second)).toBe(key(first));
    expect(key(shuffled)).toBe(key(first));
  });

  it("does not mutate the input records by default", () => {
    const records = buildRecords();
    const before = JSON.stringify(records);
    rankMarkers(records, { now: NOW });
    expect(JSON.stringify(records)).toBe(before);
  });

  it("inPlace mode sets risk on the input records", () => {
    const records = buildRecords();
    const ranked = rankMarkers(records, { now: NOW, inPlace: true });
    expect(ranked).toBe(records);
    expect(records.every((r) => r.risk !== undefined)).toBe(true);
    expect(records[0]!.risk!.rank).toBeGreaterThan(0);
  });
});