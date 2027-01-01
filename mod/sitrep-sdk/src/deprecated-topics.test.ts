// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import deprecated from "./__generated__/deprecated-topics.json";

const PROBE = join(import.meta.dirname, "__deprecated_probe__.ts");
const TOPIC_MAP = join(import.meta.dirname, "__generated__", "topic-map.ts");

const SOURCE = `import type { TopicPayloadMap } from "./topics";
declare const map: TopicPayloadMap;
map["recovery.hasRecent"];
map["recovery.lastSummary"];
`;

/** What an editor strikes through in {@link SOURCE}, with the topic map as `read` returns it. */
function struckThrough(read: (text: string) => string): string[] {
  const text = (file: string): string | undefined => {
    if (file === PROBE) return SOURCE;
    const found = ts.sys.readFile(file);
    return found !== undefined && file === TOPIC_MAP ? read(found) : found;
  };
  const service = ts.createLanguageService({
    getScriptFileNames: () => [PROBE],
    getScriptVersion: () => "1",
    getScriptSnapshot: (file) => {
      const found = text(file);
      return found === undefined
        ? undefined
        : ts.ScriptSnapshot.fromString(found);
    },
    getCurrentDirectory: () => import.meta.dirname,
    getCompilationSettings: () => ({
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
    }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: (file) => file === PROBE || ts.sys.fileExists(file),
    readFile: text,
  });
  return service
    .getSuggestionDiagnostics(PROBE)
    .filter((d) => d.reportsDeprecated)
    .map((d) => SOURCE.slice(d.start, d.start + d.length));
}

describe("a deprecated Topic", () => {
  it("is struck through where an author reads it out of the Topic map", () => {
    expect(struckThrough((text) => text)).toEqual(['"recovery.hasRecent"']);
  });

  it("is not struck through once the tag is taken off its map entry", () => {
    const untagged = (text: string) => text.replaceAll("@deprecated", "");
    expect(readFileSync(TOPIC_MAP, "utf8")).toContain("@deprecated");
    expect(struckThrough(untagged)).toEqual([]);
  });

  it("is listed with what to read instead", () => {
    expect(deprecated["recovery.hasRecent"]).toContain(
      "`recovery.lastSummary`",
    );
  });
});
