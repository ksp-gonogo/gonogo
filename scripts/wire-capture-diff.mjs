#!/usr/bin/env node
/**
 * Compares what two recorded game sessions told the app, Topic by Topic and
 * field by field, and names the first field that differs.
 *
 *   node scripts/wire-capture-diff.mjs <a.jsonl> <b.jsonl> [options]
 *
 * Each file is a wire capture (one `{"t":..,"f":{..}}` frame a line) or, with
 * a `.json` name, one JSON document such as a prediction's input written out.
 * For a capture, the payload compared is the last one each Topic carried.
 *
 *   --topics a,b     compare only these Topics (a trailing * matches a prefix)
 *   --first          take each Topic's first payload, where the default is its last
 *   --tolerance n    pass two numbers no further apart than n
 *   --limit n        print at most n differing fields a Topic (default 20)
 *
 * Exits 0 when nothing differs, 1 when something does, 2 on a usage error.
 */
import { readFileSync } from "node:fs";

/* The Topics a prediction in the editor is built from come first, so the first difference named is the earliest one that can reach it. */
const PREDICTION_TOPICS = [
  "editor.craft",
  "editor.parts",
  "editor.physics",
  "editor.launch",
  "trackingStation.bodies",
];

function usage(message) {
  if (message) console.error(message);
  console.error(
    "usage: node scripts/wire-capture-diff.mjs <a.jsonl|a.json> <b.jsonl|b.json> [--topics a,b] [--first] [--tolerance n] [--limit n]",
  );
  process.exit(2);
}

function options(argv) {
  const files = [];
  const read = { topics: undefined, first: false, tolerance: 0, limit: 20 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      files.push(arg);
      continue;
    }
    switch (arg) {
      case "--first":
        read.first = true;
        break;
      case "--topics":
        read.topics = argv[++i]?.split(",");
        break;
      case "--tolerance":
        read.tolerance = Number(argv[++i]);
        break;
      case "--limit":
        read.limit = Number(argv[++i]);
        break;
      default:
        usage(`unknown option ${arg}`);
    }
  }
  if (files.length !== 2) usage();
  if (Number.isNaN(read.tolerance) || Number.isNaN(read.limit)) {
    usage("--tolerance and --limit take a number");
  }
  return { files, ...read };
}

/** Each Topic's payload and the game time it was valid at, keyed by Topic. */
function topicsOf(path, first) {
  const text = readFileSync(path, "utf8");
  if (path.endsWith(".json")) {
    return new Map([["(document)", { payload: JSON.parse(text) }]]);
  }
  const topics = new Map();
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const frame = JSON.parse(line).f;
    if (frame?.type !== "stream-data" || frame.payload === undefined) continue;
    if (first && topics.has(frame.topic)) continue;
    topics.set(frame.topic, {
      payload: frame.payload,
      validAt: frame.meta?.validAt,
    });
  }
  return topics;
}

const isObject = (value) => value !== null && typeof value === "object";

/** Every field at which two values differ, in the order the first value holds them. */
function differences(a, b, tolerance, path = "", found = []) {
  if (Object.is(a, b)) return found;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > tolerance) found.push({ path, a, b, delta: b - a });
    return found;
  }
  if (!isObject(a) || !isObject(b) || Array.isArray(a) !== Array.isArray(b)) {
    found.push({ path, a, b });
    return found;
  }
  if (Array.isArray(a) && a.length !== b.length) {
    found.push({ path: `${path}.length`, a: a.length, b: b.length });
  }
  const keys = Array.isArray(a)
    ? Array.from({ length: Math.min(a.length, b.length) }, (_, i) => i)
    : [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const key of keys) {
    const at = Array.isArray(a) ? `${path}[${key}]` : `${path}.${key}`;
    if (!(key in a) || !(key in b)) {
      found.push({ path: at, a: a[key], b: b[key] });
      continue;
    }
    differences(a[key], b[key], tolerance, at, found);
  }
  return found;
}

/* An object's keys in a different order are the same value to a reader and a different text to anything that hashes it, so the order is reported apart from the fields. */
function reordered(a, b, path = "", found = []) {
  if (!isObject(a) || !isObject(b)) return found;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (Array.isArray(a) && Array.isArray(b)) {
      for (let i = 0; i < Math.min(a.length, b.length); i++) {
        reordered(a[i], b[i], `${path}[${i}]`, found);
      }
    }
    return found;
  }
  const shared = Object.keys(a).filter((key) => key in b);
  const other = Object.keys(b).filter((key) => key in a);
  if (shared.join("\n") !== other.join("\n")) found.push(path || "(top)");
  for (const key of shared) reordered(a[key], b[key], `${path}.${key}`, found);
  return found;
}

const shown = (value) => {
  const text = JSON.stringify(value);
  if (text === undefined) return "absent";
  return text.length > 80 ? `${text.slice(0, 77)}...` : text;
};

function wanted(topic, patterns) {
  if (!patterns) return true;
  return patterns.some((pattern) =>
    pattern.endsWith("*")
      ? topic.startsWith(pattern.slice(0, -1))
      : topic === pattern,
  );
}

const read = options(process.argv.slice(2));
const [a, b] = read.files.map((file) => topicsOf(file, read.first));
const rank = (topic) => {
  const at = PREDICTION_TOPICS.indexOf(topic);
  return at < 0 ? PREDICTION_TOPICS.length : at;
};
const topics = [...new Set([...a.keys(), ...b.keys()])]
  .filter((topic) => wanted(topic, read.topics))
  .sort((x, y) => rank(x) - rank(y) || x.localeCompare(y));

let first;
let differing = 0;
for (const topic of topics) {
  const one = a.get(topic);
  const other = b.get(topic);
  if (!one || !other) {
    differing++;
    first ??= `${topic} (only in ${one ? "the first" : "the second"})`;
    console.log(`${topic}: only in ${one ? "the first" : "the second"}`);
    continue;
  }
  const fields = differences(one.payload, other.payload, read.tolerance);
  const orders = reordered(one.payload, other.payload);
  if (fields.length === 0 && orders.length === 0) continue;
  differing++;
  first ??= `${topic}${fields[0]?.path ?? ` key order at ${orders[0]}`}`;
  const times =
    one.validAt === undefined
      ? ""
      : ` (valid at ${one.validAt} and ${other.validAt})`;
  console.log(
    `${topic}: ${fields.length} field(s) differ, ${orders.length} object(s) reordered${times}`,
  );
  for (const field of fields.slice(0, read.limit)) {
    const delta =
      field.delta === undefined ? "" : `  (${field.delta.toExponential(3)})`;
    console.log(
      `  ${field.path}: ${shown(field.a)} -> ${shown(field.b)}${delta}`,
    );
  }
  if (fields.length > read.limit) {
    console.log(`  ... ${fields.length - read.limit} more`);
  }
  for (const path of orders.slice(0, read.limit)) {
    console.log(`  key order differs at ${path}`);
  }
}

if (differing === 0) {
  console.log(`VERDICT: identical across ${topics.length} Topic(s)`);
  process.exit(0);
}
console.log(
  `VERDICT: ${differing} of ${topics.length} Topic(s) differ; first difference ${first}`,
);
process.exit(1);
