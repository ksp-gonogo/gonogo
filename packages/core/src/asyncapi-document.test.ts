// @vitest-environment node
//
// Node realm rather than the package's jsdom default: this walks the tree and runs a generator, and touches no DOM.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { ACRONYMS, proseMask, WORD_RE } from "./doc-emphasis.scan";

/**
 * `asyncapi.yaml` is the contract's core wire surface, generated beside the
 * README.
 *
 * ## Why this is here and not beside the generator
 *
 * It reads the whole mod tree: the generated contract slice, the topic and
 * command maps, and the C# declaration sites the channel dispositions are
 * scanned out of. core's scan suite is the one task carrying a cache key over
 * the whole tree (see `scan-tests.mjs`), so it is the only place this can live
 * without replaying a stale pass when the contract changes.
 *
 * ## What it is actually guarding
 *
 * Four things, and only one of them is "the document is valid".
 *
 * The validator can be blind. A parser that silently accepted anything would
 * report zero errors on a broken document and read exactly like a clean pass, so
 * a violation is planted and the parser has to see it before any verdict here
 * counts.
 *
 * The counts must come from the source, not from the generator. Asking the
 * generator how many channels it emitted answers "how many did the walk find",
 * which is the question a walk that quietly stopped early also answers.
 *
 * The prose must actually arrive. The document exists because the contract's C#
 * explanations now reach the generated TypeScript, and a generator that stopped
 * carrying them would still emit a perfectly valid document of named shapes.
 *
 * The bytes must be stable. The file is committed and CI diffs it, so a
 * walk-order dependency would show up as a red build on an unrelated change.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");

const read = (rel: string) => readFileSync(join(REPO_ROOT, rel), "utf8");

type UnitMap = Record<string, Record<string, string>>;

/**
 * The parts of the emitted AsyncAPI document these checks read. Declared rather
 * than reached for off a bag, so a generator that renames one of them fails
 * here instead of answering `undefined`.
 */
interface AsyncApiDocument extends Record<string, unknown> {
  channels: Record<string, Record<string, unknown>>;
  operations: Record<string, { action: string; channel: { $ref: string } }>;
  components: { schemas: Record<string, unknown> };
}

interface Generator {
  generate: () => {
    document: AsyncApiDocument;
    contract: {
      interfaces: Map<string, { description?: string }>;
      methodLeaks: string[];
    };
  };
  serialise: (document: unknown) => string;
  OUTPUT: string;
}

/**
 * The generator, loaded by URL.
 *
 * A non-literal specifier, so the module needs no declaration file: it is a
 * `.mjs` root script, and the alternative was a `.d.ts` restating its exports,
 * which is a second copy of a signature that would go stale.
 */
async function loadGenerator(): Promise<Generator> {
  const url = pathToFileURL(join(REPO_ROOT, "scripts/asyncapi-doc.mjs")).href;
  return namedExports(await import(url), url, ["generate", "serialise"]);
}

/**
 * A module loaded by a non-literal URL, once the functions the caller goes on
 * to call are present.
 *
 * A computed specifier resolves to `any`, so nothing checks that the module has
 * the shape the caller believes. These are `.mjs` root scripts and a `.d.ts`
 * restating their exports would be a second copy of a signature that goes
 * stale, so the check is on the names rather than on a declaration.
 */
function namedExports<Exports>(
  loaded: unknown,
  url: string,
  required: readonly string[],
): Exports {
  if (typeof loaded !== "object" || loaded === null) {
    throw new Error(`${url} did not load as a module`);
  }
  for (const name of required) {
    if (typeof Reflect.get(loaded, name) !== "function") {
      throw new Error(`${url} exports no ${name}()`);
    }
  }
  return loaded as Exports;
}

/** Keys of one generated map interface, straight out of the emitted TypeScript. */
function mapKeys(file: string, interfaceName: string): string[] {
  const source = read(file);
  const start = source.indexOf(`export interface ${interfaceName}`);
  expect(start, `${interfaceName} in ${file}`).toBeGreaterThan(-1);
  const body = source.slice(start, source.indexOf("\n}", start));
  return [...body.matchAll(/^ {2}"([^"]+)":/gm)].map((match) => match[1]);
}

const GENERATED = "mod/sitrep-sdk/src/__generated__";

/** The `components` block of a parsed AsyncAPI document, or a failure. */
function componentsOf(parsed: unknown): { schemas: Record<string, unknown> } {
  const components: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "components")
      : undefined;
  const schemas: unknown =
    typeof components === "object" && components !== null
      ? Reflect.get(components, "schemas")
      : undefined;
  if (typeof schemas !== "object" || schemas === null) {
    throw new Error("the shipped document carries no components.schemas");
  }
  return { schemas: schemas as Record<string, unknown> };
}

/** The `types` map of the generated unit descriptor, or a failure. */
function unitTypesOf(parsed: unknown): UnitMap {
  const types: unknown =
    typeof parsed === "object" && parsed !== null
      ? Reflect.get(parsed, "types")
      : undefined;
  if (typeof types !== "object" || types === null) {
    throw new Error("units.json carries no types map");
  }
  return types as UnitMap;
}

describe("asyncapi.yaml", () => {
  let generator: Generator;
  let document: AsyncApiDocument;
  let contract: ReturnType<Generator["generate"]>["contract"];
  let yaml: string;

  /**
   * Generated once for the whole file. A full run parses the contract, scans the
   * C# declaration sites and serialises 20,000 lines of YAML, so calling it per
   * test cost four times what it needed to and put the hook over its default
   * 10s timeout whenever the scan suite's other 36 files were competing for the
   * machine. The generous timeout is for the same reason: the work is real, and
   * a hook that fails under load is a red build that says nothing.
   */
  beforeAll(async () => {
    generator = await loadGenerator();
    const built = generator.generate();
    document = built.document;
    contract = built.contract;
    yaml = generator.serialise(document);
  }, 120_000);

  it("validates, and the validator can see a violation", async () => {
    const { Parser } = await import("@asyncapi/parser");
    const parser = new Parser();

    const errorsIn = async (source: string) => {
      const { diagnostics } = await parser.parse(source);
      return diagnostics.filter((entry) => entry.severity === 0);
    };

    /*
     * The blind check first. `action` is spec-constrained to send/receive, so a
     * parser that reports nothing about `broadcast` is reporting nothing at all,
     * and the clean verdict below would mean nothing either.
     */
    const operations = document.operations;
    const planted = structuredClone(document);
    const first = Object.keys(operations)[0];
    planted.operations[first].action = "broadcast";
    const plantedErrors = await errorsIn(generator.serialise(planted));
    expect(
      plantedErrors.length,
      "the parser did not see a planted invalid `action`, so it cannot be trusted to see a real violation",
    ).toBeGreaterThan(0);

    /*
     * And a dangling `$ref`, because the document is mostly refs and a parser
     * that only schema-checks the surface would pass a file whose 3,000 pointers
     * all went nowhere.
     */
    const dangling = structuredClone(document) as typeof document;
    (dangling.operations as Record<string, { channel: { $ref: string } }>)[
      first
    ].channel.$ref = "#/channels/nothing-of-the-sort";
    expect(
      (await errorsIn(generator.serialise(dangling))).length,
      "the parser did not see a planted dangling $ref",
    ).toBeGreaterThan(0);

    expect(await errorsIn(yaml)).toEqual([]);
  });

  it("is a document the parser actually read, not just accepted", async () => {
    /*
     * A different KIND of instrument from the two plants above, because they
     * share a blind spot: both prove the parser can reject something, and
     * neither proves it looked at all 123 channels of THIS document rather than
     * at a prefix of it. So the parse's own model is compared against the
     * document's, which no amount of leniency in the diagnostics can satisfy.
     */
    const { Parser } = await import("@asyncapi/parser");
    const parsed = await new Parser().parse(yaml);
    const model = parsed.document;
    expect(model, "the parser returned no document model").toBeTruthy();
    expect(model?.channels().all().length).toBe(
      Object.keys(document.channels).length,
    );
    expect(model?.operations().all().length).toBe(
      Object.keys(document.operations).length,
    );
    expect(model?.info().version()).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("carries every statically declared topic and command", () => {
    const topics = mapKeys(
      join(GENERATED, "topic-map.ts"),
      "GeneratedTopicPayloadMap",
    );
    const commands = mapKeys(
      join(GENERATED, "command-map.ts"),
      "GeneratedCommandArgsMap",
    );
    expect(topics.length).toBeGreaterThan(60);
    expect(commands.length).toBeGreaterThan(40);

    const channels = document.channels;
    const operations = document.operations;
    for (const topic of topics) {
      expect(channels, `channel for ${topic}`).toHaveProperty([topic]);
      expect(operations, `read operation for ${topic}`).toHaveProperty([
        `read:${topic}`,
      ]);
    }
    for (const command of commands) {
      expect(channels, `channel for ${command}`).toHaveProperty([command]);
      expect(operations, `dispatch operation for ${command}`).toHaveProperty([
        `dispatch:${command}`,
      ]);
    }
  });

  it("gives every channel and command its declared delivery and delay", () => {
    const channels = document.channels;
    const topics = mapKeys(
      join(GENERATED, "topic-map.ts"),
      "GeneratedTopicPayloadMap",
    );
    for (const topic of topics) {
      expect(channels[topic], topic).toHaveProperty("x-sitrep-delivery");
      expect(channels[topic], topic).toHaveProperty("x-sitrep-delay-role");
    }

    // The two delay classes, spelled out. Crossing them is the failure the
    // per-file const resolution in `sources.mjs` fixed: a bare `Topic =` on one
    // declaration site resolving to another class's const gave `career.status`
    // somebody else's disposition, and both of these are declared with prose
    // saying exactly which class they belong to.
    expect(channels["vessel.orbit"]["x-sitrep-delay-role"]).toBe("delayed");
    expect(channels["game.dlc"]["x-sitrep-delay-role"]).toBe("true-now");
    // Held at the home command: delayed, on the ledger's node rather than a craft's.
    expect(channels["career.status"]["x-sitrep-delay-role"]).toBe("delayed");
    expect(channels["career.status"]["x-sitrep-held-at-home"]).toBe(true);
    expect(channels["vessel.orbit"]).not.toHaveProperty(
      "x-sitrep-held-at-home",
    );

    const commands = mapKeys(
      join(GENERATED, "command-map.ts"),
      "GeneratedCommandArgsMap",
    );
    for (const command of commands) {
      expect(typeof channels[command]["x-sitrep-delayed"], command).toBe(
        "boolean",
      );
    }
    expect(channels["vessel.control.setThrottle"]["x-sitrep-delayed"]).toBe(
      true,
    );
    /*
     * A scene change is instant because every vantage shares it, and a career
     * write is an order that crosses the gap like any other.
     */
    expect(channels["ksp.launch"]["x-sitrep-delayed"]).toBe(false);
    expect(channels["career.tech.unlock"]["x-sitrep-delayed"]).toBe(true);
  });

  it("loses no unit the contract declares", async () => {
    /*
     * The check that was missing, and the reason it is here as well as in the
     * generator. A `[SitrepUnit]` reaches the client through TWO channels: in the
     * TYPE as `Value<"m/s">`, or, where the field generates bare, only in the
     * generated unit MAP. The first version of this generator read the type and
     * nothing else, and dropped 476 of the 860 declared units, the `m/s` on three
     * of the four arguments to the command that plans a burn among them.
     *
     * It was invisible. The document looked complete and every stripped field
     * read as one that had never declared a unit, so it left here as a finding
     * about the contract and came back corrected.
     *
     * Asked of the COMMITTED FILE and of the unit map read directly, sharing
     * neither the generator's walker nor its inputs. The generator refuses to
     * emit a document that has lost a unit, and a second copy of that refusal
     * built from the same parts would agree with it whatever either believed.
     */
    const { parse } = await import("yaml");
    const shippedRaw: unknown = parse(read(generator.OUTPUT));
    const shipped = { components: componentsOf(shippedRaw) };
    const declaredRaw: unknown = JSON.parse(
      read(join(GENERATED, "units.json")),
    );
    const declared = { types: unitTypesOf(declaredRaw) };

    const unitAt = (node: unknown): string | undefined => {
      if (!node || typeof node !== "object") return undefined;
      const record = node as Record<string, unknown>;
      if (typeof record["x-sitrep-unit"] === "string") {
        return record["x-sitrep-unit"];
      }
      if (record.items) return unitAt(record.items);
      const combined = record.anyOf ?? record.allOf;
      const arms: unknown[] = Array.isArray(combined) ? combined : [];
      for (const arm of arms) {
        const found = unitAt(arm);
        if (found !== undefined) return found;
      }
      return undefined;
    };

    const propertiesOf = (
      node: unknown,
    ): Record<string, unknown> | undefined => {
      if (!node || typeof node !== "object") return undefined;
      const record = node as Record<string, unknown>;
      if (record.properties)
        return record.properties as Record<string, unknown>;
      const allOf = record.allOf;
      const arms: unknown[] = Array.isArray(allOf) ? allOf : [];
      for (const arm of [...arms].reverse()) {
        const inner = propertiesOf(arm);
        if (inner) return inner;
      }
      return undefined;
    };

    const lost: string[] = [];
    const unreachable: string[] = [];
    let checked = 0;
    for (const [typeName, fields] of Object.entries(declared.types)) {
      if (!shipped.components.schemas[typeName]) continue;
      for (const [field, unit] of Object.entries(fields)) {
        let at: unknown = shipped.components.schemas[typeName];
        for (const step of field.split(".")) at = propertiesOf(at)?.[step];
        /*
         * An error rather than a skip: the type is emitted, so a field on it the
         * walk cannot reach is the walk failing, which is the case this exists
         * for. Skipping it here let a broken envelope `$ref` drop
         * `StreamData.type` silently while the suite stayed green.
         */
        if (!at) {
          unreachable.push(`${typeName}.${field}`);
          continue;
        }
        checked++;
        const carried = unitAt(at);
        if (carried !== unit) {
          lost.push(
            `${typeName}.${field} declares ${unit}, document says ${carried ?? "nothing"}`,
          );
        }
      }
    }
    expect(
      unreachable,
      "declared unit fields the walk could not reach on an emitted type",
    ).toEqual([]);
    /*
     * A floor, because the type clause above still skips a type the document
     * does not emit: a walk that resolved almost nothing would find nothing lost
     * and read as a clean pass. It is the same shape of mistake as the loss being
     * checked for.
     *
     * 850 against a live 871 here, and the generator's own copy uses the same
     * number against its 882: it reaches the three envelopes a second time
     * through an emitted message, which this walk does not. It was 700, loose
     * enough that a fifth of the walk could stop resolving unnoticed.
     *
     * RAISE it when the contract grows. Lower it only alongside the deletion
     * that made the contract smaller, never to clear a red.
     */
    expect(
      checked,
      "the walk reached too few declared units to mean anything",
    ).toBeGreaterThan(850);
    expect(lost).toEqual([]);
  });

  it("carries the contract's own prose, verbatim", () => {
    const schemas = document.components.schemas;

    // Every emitted schema whose contract declaration has a doc comment must
    // carry that doc comment's text somewhere in the document. Derived from the
    // contract rather than from a hand-picked list, so a generator that carried
    // three descriptions and dropped the rest cannot pass.
    let checked = 0;
    for (const name of Object.keys(schemas)) {
      const declared = contract.interfaces.get(name);
      if (!declared?.description) continue;
      checked++;
      expect(yaml, `${name}'s doc comment`).toContain(
        declared.description.split("\n")[0].trim(),
      );
    }
    expect(
      checked,
      "no emitted schema had a documented declaration, so this asserted nothing",
    ).toBeGreaterThan(100);
  });

  it("marks a schema deprecated where the contract type is, and no other", () => {
    const schemas = document.components.schemas;
    expect(schemas.RecoveryRecent).toHaveProperty("deprecated", true);
    expect(schemas.RecoveryReport).toBeDefined();
    expect(schemas.RecoveryReport).not.toHaveProperty("deprecated");
  });

  describe("the <internal> prose convention", () => {
    /**
     * The gate that keeps maintainer rationale off the published surface.
     *
     * Every assertion here is about the detector rather than about the contract's
     * current state, because the contract's state is a ratchet that moves every
     * time somebody converts a block, and a test asserting today's number would
     * fail on the next conversion. What must not move is the gate's ability to
     * see: a pattern that matches nothing reports zero markers, zero reads as a
     * clean contract, and the build goes green over prose nobody wanted shipped.
     */
    let hygiene: {
      FAMILIES: Record<string, { pattern: RegExp; plant: string }>;
      PROSE_DEBT: Record<string, number>;
      markersIn: (text: string) => { family: string; text: string }[];
      assertDetectorSees: () => void;
      assertProseHygiene: (
        contract: unknown,
        options?: { debt?: Record<string, number> },
      ) => { markers: number; dirty: number };
      assertMarkerWasStripped: (contract: unknown) => void;
    };

    beforeAll(async () => {
      const url = pathToFileURL(
        join(REPO_ROOT, "scripts/asyncapi/prose-hygiene.mjs"),
      ).href;
      hygiene = namedExports(await import(url), url, [
        "markersIn",
        "assertDetectorSees",
        "assertProseHygiene",
        "assertMarkerWasStripped",
      ]);
    });

    it("can see a planted violation of every family", () => {
      // The gate's own blindness check, run here as well as in the generator so a widened-then-broken pattern fails a test rather than only a build.
      expect(() => hygiene.assertDetectorSees()).not.toThrow();

      for (const [family, { plant }] of Object.entries(hygiene.FAMILIES)) {
        expect(
          hygiene.markersIn(plant).map((marker) => marker.family),
          `the ${family} plant`,
        ).toContain(family);
      }
    });

    it("sees a marker that the 76-column re-wrap split across a line", () => {
      // `RtDocText` re-wraps every summary, so where a phrase breaks depends on
      // the length of the sentence before it. A line-oriented detector read one
      // marker on `StageDeltaVSummary` and was blind to its second, and blind to
      // `CommandErrorCode` and `SasMode` entirely.
      const wrapped = "This type is never\nserialized itself.";
      expect(hygiene.markersIn(wrapped).map((m) => m.family)).toContain(
        "typing-only",
      );
      expect(hygiene.markersIn(wrapped.replace("\n", " "))).toHaveLength(
        hygiene.markersIn(wrapped).length,
      );
    });

    it("fails when a declaration publishes more than its allowance", () => {
      // The real contract plus one declaration carrying a planted marker, so the comparison is exercised even while the contract itself is clean.
      const [, { plant }] = Object.entries(hygiene.FAMILIES)[0];
      const planted = {
        ...contract,
        interfaces: new Map<string, unknown>([
          ...contract.interfaces,
          ["PlantedDeclaration", { description: plant, fields: [] }],
        ]),
      };
      expect(() => hygiene.assertProseHygiene(planted, { debt: {} })).toThrow(
        /publish maintainer prose beyond their allowance/,
      );
    });

    it("passes against its own committed debt list", () => {
      expect(() => hygiene.assertProseHygiene(contract)).not.toThrow();
    });

    it("refuses a literal <internal> that reached the emitted TypeScript", () => {
      // If the marker survives codegen the strip did not run, so every conversion in the tree is inert while reading as deliberate publication.
      expect(() => hygiene.assertMarkerWasStripped(contract)).not.toThrow();

      const leaked = {
        interfaces: new Map([
          [
            "Planted",
            {
              name: "Planted",
              description: "What it is. <internal>Why it is.</internal>",
              fields: [],
            },
          ],
        ]),
        enums: new Map(),
      };
      expect(() => hygiene.assertMarkerWasStripped(leaked)).toThrow(
        /still carry a literal <internal> marker/,
      );
    });

    it("keeps the debt list shrink-only, and the converted blocks off it", () => {
      // The five converted in the landing commit. Named rather than counted:
      // a count would pass if a different five were converted and these five
      // silently came back.
      for (const converted of [
        "StageDeltaVEntry",
        "PayloadMeta",
        "NoCommandArgs",
        "CareerStatus",
        "CareerStatus.facilities",
      ]) {
        expect(
          hygiene.PROSE_DEBT[converted],
          `${converted} was converted; it must not reappear on the debt list`,
        ).toBeUndefined();
      }
    });
  });

  it("is not carrying the codegen's method leaks as wire fields", () => {
    // Two C# static factory helpers reach the emitted contract as method
    // signatures on a payload type. They are not fields, and a schema listing
    // them would tell a reader the wire carries a `Refused` property.
    expect(contract.methodLeaks.length).toBeGreaterThan(0);
    for (const leak of contract.methodLeaks) {
      const member = leak.split(".")[1];
      expect(yaml).not.toContain(`\n          ${member}:`);
    }
  });

  it("uses no capitals for emphasis in any description, and the check can see one", () => {
    const emphasisIn = (text: string) =>
      [...proseMask(text).matchAll(WORD_RE)]
        .map((m) => m[0])
        .filter((word) => !/\d/.test(word) && !ACRONYMS.has(word));

    const planted = emphasisIn(
      "A frame is DROPPED, not queued, and `HELD` is code.",
    );
    expect(
      planted,
      "the emphasis check did not see a planted capitalised word, so a clean verdict means nothing",
    ).toEqual(["DROPPED"]);

    const offenders: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((item, i) => {
          walk(item, `${path}/${i}`);
        });
        return;
      }
      if (typeof node !== "object" || node === null) return;
      for (const [key, value] of Object.entries(node)) {
        if (
          (key === "description" || key === "title") &&
          typeof value === "string"
        ) {
          for (const word of emphasisIn(value))
            offenders.push(`${path}/${key}: ${word}`);
        } else {
          walk(value, `${path}/${key}`);
        }
      }
    };
    walk(document, "");
    expect(offenders.slice(0, 20)).toEqual([]);
  });

  it("holds every string in the document to the published voice, and each family can see its own offence", async () => {
    const url = pathToFileURL(
      join(REPO_ROOT, "scripts/asyncapi/document-voice.mjs"),
    ).href;
    const voice = namedExports<{
      assertDocumentVoice: (
        document: unknown,
        options?: { debt: Record<string, number> },
      ) => { strings: number };
      assertVoiceDetectorSees: () => void;
      VOICE_FAMILIES: Record<string, { plant: string }>;
      VOICE_DEBT: Record<string, number>;
    }>(await import(url), url, [
      "assertDocumentVoice",
      "assertVoiceDetectorSees",
    ]);

    expect(() => voice.assertVoiceDetectorSees()).not.toThrow();
    for (const [family, { plant }] of Object.entries(voice.VOICE_FAMILIES)) {
      const planted = { info: { description: plant } };
      expect(
        () => voice.assertDocumentVoice(planted, { debt: {} }),
        `a planted ${family} violation was not refused`,
      ).toThrow(family);
    }

    const checked = voice.assertDocumentVoice(document);
    expect(checked.strings).toBeGreaterThan(1000);
    expect(Object.keys(voice.VOICE_DEBT)).toEqual([]);
  });

  it("lists every frame the mod sends in InboundFrame, from the contract's own frame types", () => {
    type Schema = {
      oneOf?: { $ref?: string }[];
      properties?: { type?: { const?: string } };
      allOf?: Schema[];
    };
    const schemas = document.components.schemas as Record<string, Schema>;
    const constOf = (schema: Schema | undefined): string | undefined =>
      schema?.properties?.type?.const;
    const arms = (schemas.InboundFrame.oneOf ?? []).map((arm) =>
      constOf(schemas[(arm.$ref ?? "").split("/").pop() ?? ""]),
    );
    expect(arms.sort()).toEqual([
      "command-accepted",
      "command-response",
      "error",
      "event",
      "game-state",
      "hello",
      "pong",
      "stream-binary",
      "stream-data",
    ]);

    /*
     * Every other frame the contract declares is one a client sends, so a new
     * server frame has to be placed in InboundFrame or in the client list
     * before the document will generate.
     */
    const clientFrames = [
      "cap-rate",
      "claim",
      "command-group",
      "command-request",
      "ping",
      "set-rate",
      "set-vantage",
      "subscribe",
      "unsubscribe",
    ];
    const declared = Object.values(schemas)
      .map(constOf)
      .filter((value): value is string => value !== undefined);
    expect([...arms, ...clientFrames].sort()).toEqual(
      [...new Set(declared)].sort(),
    );
  });

  it("emits the same bytes twice", () => {
    const again = generator.serialise(generator.generate().document);
    expect(again).toBe(yaml);
  });

  it("matches the committed file", () => {
    // The gate CI runs is `pnpm asyncapi:check`. This is the same question asked
    // where a developer sees it before pushing, and it is what makes a hand edit
    // to a derived file fail rather than survive.
    expect(read(generator.OUTPUT)).toBe(yaml);
  });

  it("holds the two enum kinds apart, and refuses when its instruments disagree", async () => {
    const url = pathToFileURL(
      join(REPO_ROOT, "scripts/asyncapi/json-schema.mjs"),
    ).href;
    const { SchemaBuilder } = namedExports<{
      SchemaBuilder: new (
        contract: unknown,
      ) => {
        ref: (name: string) => unknown;
        components: () => Record<string, Record<string, unknown>>;
      };
    }>(await import(url), url, ["SchemaBuilder"]);

    const enumeration = (
      name: string,
      description: string,
      members: [string, number][],
    ) => [
      name,
      {
        name,
        description,
        members: members.map(([member, value]) => ({ name: member, value })),
      },
    ];

    // No `[Flags]` enum is REACHABLE from a core channel today, so the bitmask
    // branch has no coverage from the real contract at all. It is still the
    // branch that decides whether a legal wire value is rejected, so it is
    // exercised here instead of being taken on trust.
    const contract = {
      interfaces: new Map(),
      enums: new Map([
        enumeration("Ordinal", "Three states of a thing.", [
          ["First", 0],
          ["Second", 1],
          ["Third", 2],
        ]),
        enumeration("Mask", "A `[Flags]` BITMASK of independent bits.", [
          ["None", 0],
          ["A", 1],
          ["B", 2],
          ["C", 4],
        ]),
      ] as [string, unknown][]),
    };

    const builder = new SchemaBuilder(contract);
    builder.ref("Ordinal");
    builder.ref("Mask");
    const schemas = builder.components();

    expect(schemas.Ordinal["x-sitrep-enum-kind"]).toBe("ordinal");
    expect(schemas.Ordinal.oneOf).toHaveLength(3);
    expect(schemas.Mask["x-sitrep-enum-kind"]).toBe("bitmask");
    expect(
      schemas.Mask.oneOf,
      "a bitmask constrained to its member set rejects `A | B`, which is legal traffic",
    ).toBeUndefined();
    expect(schemas.Mask["x-sitrep-enum"]).toEqual({
      None: 0,
      A: 1,
      B: 2,
      C: 4,
    });

    // Values and prose are two instruments and each is blind where the other
    // sees. A disagreement is a refusal, never a coin toss.
    const disagreeing = {
      interfaces: new Map(),
      enums: new Map([
        enumeration("Confused", "A `[Flags]` BITMASK, allegedly.", [
          ["Zero", 0],
          ["One", 1],
          ["Two", 2],
        ]),
      ] as [string, unknown][]),
    };
    expect(() => new SchemaBuilder(disagreeing).ref("Confused")).toThrow(
      /classified ordinal by its values and bitmask by its prose/,
    );
  });

  it("is tracked, beside the README", () => {
    const tracked = execFileSync("git", ["ls-files", generator.OUTPUT], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    }).trim();
    expect(tracked).toBe(generator.OUTPUT);
    expect(generator.OUTPUT).not.toContain("/");
  });
});
