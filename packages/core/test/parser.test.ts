import { describe, expect, it } from "vitest";
import { parseMarkers } from "../src/parser.js";
import { DEFAULT_MARKER_KINDS, type Marker } from "../src/types.js";

const FILE = "src/app.ts";

function first(content: string, opts?: Parameters<typeof parseMarkers>[2]): Marker {
  const markers = parseMarkers(FILE, content, opts);
  expect(markers).toHaveLength(1);
  return markers[0]!;
}

describe("parseMarkers", () => {
  it("finds a basic TODO with kind, file, line and column", () => {
    const m = first("const a = 1;\n// TODO: refactor this later\n");
    expect(m.kind).toBe("TODO");
    expect(m.file).toBe(FILE);
    expect(m.line).toBe(2);
    expect(m.column).toBe(4); // "// " precedes, so "TODO" starts at column 4
    expect(m.comment).toBe("refactor this later");
    expect(m.text).toBe("refactor this later");
    expect(m.continuation).toEqual([]);
  });

  it("recognizes all default kinds", () => {
    for (const kind of DEFAULT_MARKER_KINDS) {
      const m = first(`# ${kind}: something\n`);
      expect(m.kind).toBe(kind);
    }
  });

  it("respects a custom kinds list", () => {
    const content = "// TODO: a\n// FIXME: b\n";
    expect(parseMarkers(FILE, content, { kinds: ["FIXME"] })).toHaveLength(1);
    expect(parseMarkers(FILE, content, { kinds: ["FIXME"] })[0]!.kind).toBe("FIXME");
  });

  it("extracts @owner", () => {
    const m = first("// TODO(@alice): fix this @deprecated usage\n");
    expect(m.owner).toBe("alice");
  });

  it("extracts #ticket refs (numeric and project-prefixed), deduped", () => {
    const m = first("// TODO: fix #123 and #PROJ-456 plus #123 again\n");
    expect(m.tickets).toEqual(["123", "PROJ-456"]);
  });

  it("extracts numeric !priority", () => {
    expect(first("// TODO: !3 lowish thing\n").priority).toBe(3);
  });

  it("extracts named !priority", () => {
    expect(first("// TODO: !high ship blocker\n").priority).toBe(1);
    expect(first("// TODO: !medium thing\n").priority).toBe(2);
    expect(first("// TODO: !low thing\n").priority).toBe(3);
  });

  it("leaves owner/tickets/priority undefined when absent", () => {
    const m = first("// TODO: plain marker\n");
    expect(m.owner).toBeUndefined();
    expect(m.tickets).toEqual([]);
    expect(m.priority).toBeUndefined();
  });

  it("collects multi-line continuation blocks", () => {
    const content = [
      "// TODO: big refactor",
      "//   - split the module",
      "//   - add tests",
      "const x = 1;",
    ].join("\n");
    const m = first(content);
    expect(m.continuation).toEqual(["//   - split the module", "//   - add tests"]);
    expect(m.text).toBe("big refactor\n//   - split the module\n//   - add tests");
  });

  it("handles block-comment markers and continuations", () => {
    const content = ["/*", " * FIXME(@bob): broken here", " * and also there", " */"].join("\n");
    const m = first(content);
    expect(m.kind).toBe("FIXME");
    expect(m.owner).toBe("bob");
    expect(m.continuation).toEqual(["* and also there"]);
  });

  it("handles python-style # markers", () => {
    const m = first("# HACK: quick and dirty\n");
    expect(m.kind).toBe("HACK");
    expect(m.comment).toBe("quick and dirty");
  });

  it("finds multiple markers on different lines", () => {
    const content = "// TODO: one\nlet a;\n// FIXME: two\n// TODO: three\n";
    const markers = parseMarkers(FILE, content);
    expect(markers.map((m) => [m.kind, m.line])).toEqual([
      ["TODO", 1],
      ["FIXME", 3],
      ["TODO", 4],
    ]);
  });

  it("does not match bare identifiers outside comments", () => {
    const content = "const TODO = 1;\nreturn FIXME;\n// TODO: real one\n";
    const markers = parseMarkers(FILE, content);
    expect(markers).toHaveLength(1);
    expect(markers[0]!.line).toBe(3);
  });

  it("does not match keywords embedded in larger words", () => {
    const content = "// TODOS: not a marker\n// FIXMEX: not a marker\n";
    expect(parseMarkers(FILE, content)).toHaveLength(0);
  });

  it("caps continuation lines at maxContinuationLines", () => {
    const content = ["// TODO: start", ...Array.from({ length: 20 }, (_, i) => `// cont ${i}`)].join("\n");
    const m = first(content, { maxContinuationLines: 3 });
    expect(m.continuation).toHaveLength(3);
  });

  it("handles CRLF line endings", () => {
    const m = first("// TODO: crlf marker\r\n// cont\r\n");
    expect(m.comment).toBe("crlf marker");
    expect(m.continuation).toEqual(["// cont"]);
  });

  it("returns an empty array for files with no markers", () => {
    expect(parseMarkers(FILE, "const a = 1;\n// just a comment\n")).toEqual([]);
  });
});