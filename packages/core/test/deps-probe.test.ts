import { describe, expect, it } from "vitest";
import { extractImportSpecs } from "../src/deps.js";

describe("probe", () => {
  it("AL", () => {
    console.log("AL:", JSON.stringify(extractImportSpecs("src/a.ts", 'import { x } from "./x";\nimport "./side-effect";\nimport lodash from "lodash";\nimport lodash2 from "lodash";\nimport lodash3 from "lodash";\nimport lodash4 from "lodash";\nimport lodash5 from "lodash";\nimport lodash6 from "lodash";\nimport lodash7 from "lodash";\nimport lodash8 from "lodash";\nimport lodash9 from "lodash";\nimport lodash10 from "lodash";\nimport lodash11 from "lodash";\nimport lodash12 from "lodash";\nimport lodash13 from "lodash";\nimport lodash14 from "lodash";\nimport lodash15 from "lodash";\nimport lodash16 from "lodash";\nimport lodash17 from "lodash";\nimport lodash18 from "lodash";\nimport lodash19 from "lodash";\nimport lodash20 from "lodash";\nimport lodash21 from "lodash";\nimport lodash22 from "lodash";\nimport lodash23 from "lodash";\nimport lodash24 from "lodash";\nimport lodash25 from "lodash";\nimport lodash26 from "lodash";\nimport lodash27 from "lodash";\nimport lodash28 from "lodash";\nimport lodash29 from "lodash";\nimport lodash30 from "lodash";\nimport lodash31 from "lodash";\nimport lodash32 from "lodash";\nimport lodash33 from "lodash";\n')));
    expect(true).toBe(true);
  });
});
