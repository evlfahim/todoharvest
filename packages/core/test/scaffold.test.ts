import { describe, expect, it } from "vitest";
import { CORE_VERSION, harvest } from "../src/index.js";

describe("core scaffold", () => {
  it("exposes the core version", () => {
    expect(CORE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("harvest() exists and is not implemented yet (step 8)", async () => {
    await expect(harvest({ repoRoot: "/nonexistent" })).rejects.toThrow(
      /not implemented yet/
    );
  });
});