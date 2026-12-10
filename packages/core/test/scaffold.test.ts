import { describe, expect, it } from "vitest";
import { CORE_VERSION, harvest } from "../src/index.js";

describe("core scaffold", () => {
  it("exposes the core version", () => {
    expect(CORE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("harvest() returns an empty result for a missing repo root", async () => {
    const result = await harvest({ repoRoot: "/nonexistent" });
    expect(result.markers).toEqual([]);
    expect(result.summary.totalMarkers).toBe(0);
    expect(result.version).toBe(CORE_VERSION);
  });
});