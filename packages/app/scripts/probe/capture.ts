/**
 * The editor's Topics, and everything else a game sent, from a recording of
 * its wire: one JSON object a line, each a stream frame either bare
 * (`{"type":"stream-data","topic":"editor.parts","payload":{...}}`) or inside
 * an envelope: the rig recorder's (`{"recvMs":...,"msg":{...}}`, from
 * `scripts/rig/record.mjs`) or a recording's (`{"ms":-4398,"frame":{...}}`).
 * Used by the planning probe to draw a craft a real game sent, in the world
 * that game was in.
 */

/** The Topics that make up the craft open in the vehicle editor. */
export const EDITOR_TOPICS = [
  "editor.craft",
  "editor.parts",
  "editor.physics",
  "editor.launch",
] as const;

export interface CapturedScene {
  /** The four editor Topics, by the short name the probe's fixtures use. */
  editor: { craft: unknown; parts: unknown; physics: unknown; launch: unknown };
  /** Every other Topic the recording holds, newest payload each: the bodies, the launch sites, an Uplink's own. */
  world: Record<string, unknown>;
}

interface Frame {
  type?: string;
  topic?: unknown;
  payload?: unknown;
}

/** A Topic's revision as the wire carries it, to compare two Topics' revisions for equality. */
function revisionOf(payload: unknown): string {
  return JSON.stringify((payload as { revision?: unknown } | null)?.revision);
}

/**
 * The newest payload of each Topic in `text`. A Topic's last frame wins, and a
 * null payload, which is how a mod withdraws a Topic, takes it out. Throws when
 * the editor's four Topics are not all there, when their revisions differ (they
 * would describe different edits of the craft), or when the bodies are missing.
 *
 * A recording that runs on after the editor is left ends with every Topic of
 * the editor, and the Topics beside it that the mod withdraws on leaving,
 * withdrawn. When all four editor Topics are withdrawn at the end, each Topic
 * withdrawn is read as it stood when it was last live, so the recording shows
 * the craft the editor held and what was read about it.
 */
export function sceneFromCapture(text: string): CapturedScene {
  const newest = new Map<string, unknown>();
  const lastLive = new Map<string, unknown>();
  text.split("\n").forEach((line, i) => {
    if (line.trim() === "") return;
    let parsed: { frame?: Frame; msg?: Frame } & Frame;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error(`capture line ${i + 1} is not JSON`);
    }
    const frame = parsed.frame ?? parsed.msg ?? parsed;
    if (frame.type !== undefined && frame.type !== "stream-data") return;
    if (typeof frame.topic !== "string" || !("payload" in frame)) return;
    if (frame.payload === null) newest.delete(frame.topic);
    else {
      newest.set(frame.topic, frame.payload);
      lastLive.set(frame.topic, frame.payload);
    }
  });
  const leftEditor = EDITOR_TOPICS.every(
    (t) => !newest.has(t) && lastLive.has(t),
  );
  if (leftEditor)
    for (const [topic, payload] of lastLive)
      if (!newest.has(topic)) newest.set(topic, payload);
  const missing = EDITOR_TOPICS.filter((t) => !newest.has(t));
  if (missing.length > 0)
    throw new Error(`the capture has no ${missing.join(", ")}`);
  const revisions = new Set(
    (["editor.craft", "editor.parts", "editor.physics"] as const).map((t) =>
      revisionOf(newest.get(t)),
    ),
  );
  if (revisions.size > 1)
    throw new Error(
      "the capture's editor.craft, editor.parts and editor.physics are of different edits",
    );
  if (!newest.has("trackingStation.bodies"))
    throw new Error("the capture has no trackingStation.bodies");
  const world = Object.fromEntries(
    [...newest].filter(
      ([topic]) => !(EDITOR_TOPICS as readonly string[]).includes(topic),
    ),
  );
  return {
    editor: {
      craft: newest.get("editor.craft"),
      parts: newest.get("editor.parts"),
      physics: newest.get("editor.physics"),
      launch: newest.get("editor.launch"),
    },
    world,
  };
}

/** What a world Topic is emitted with: a recording keeps the times its game sent, and only the stock world is stamped with `nowUt`. */
export function worldEmitOptions(
  hasCapture: boolean,
  nowUt: number,
): { validAt: number } | undefined {
  return hasCapture ? undefined : { validAt: nowUt };
}
