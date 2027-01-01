import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FlownEntry } from "./entryScene";

const HERE = path.dirname(fileURLToPath(import.meta.url));

const flight = (name: string): FlownEntry =>
  JSON.parse(readFileSync(path.join(HERE, `${name}.json`), "utf8"));

/** Every made entry, each flown whole by the app's own prediction. */
export const FLIGHTS = {
  kerbin: flight("kerbin"),
  noChutes: flight("no-chutes"),
  burnsUp: flight("burns-up"),
  skip: flight("skip"),
  duna: flight("duna"),
  eve: flight("eve"),
};
