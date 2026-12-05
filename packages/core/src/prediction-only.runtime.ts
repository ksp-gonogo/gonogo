import { TOPIC_IDS } from "@ksp-gonogo/sitrep-sdk";
import {
  CORE_RECKONER_OWNER,
  clearReckoners,
  getReckonedTopics,
  getReckoner,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { registerLiveRunReckoners } from "../../../mod/sitrep-sdk/src/spine/live-run-reckoners";
import { getSpanModel } from "../../../mod/sitrep-sdk/src/spine/span-models";
import type { Finding } from "../../uplink-tools/src/check/rules/reckoning/detectors";

/**
 * R2: the registries as the app fills them. Every model registered for a
 * Topic, and every model answering the span between two recorded samples,
 * must be the adapter's. A model built by a factory, or registered from a
 * name the static detectors cannot follow, is still in the registry.
 *
 * Destructive: it leaves the reckoner registry holding the adapter's models
 * alone, so it runs once per process.
 */

export const RECKONER_REGISTRY = "<reckoner registry>";
export const SPAN_REGISTRY = "<span registry>";

/** What R2 read, so a walk over an empty registry cannot pass as clean. */
export interface RuntimeScan {
  readonly reckonedTopics: number;
  readonly adapterTopics: number;
  readonly findings: Finding[];
}

/** Each Topic's model as the adapter registers it, by the source of its `reckon`. */
function adapterModels(): Map<string, string> {
  clearReckoners();
  registerLiveRunReckoners();
  const out = new Map<string, string>();
  for (const { topic } of getReckonedTopics()) {
    const elected = getReckoner(topic);
    if (elected) out.set(topic, elected.definition.reckon.toString());
  }
  return out;
}

/**
 * Walk the registries after `load` has registered whatever the app registers
 * (core's models, every bundled client), then grade each model against the
 * adapter's own.
 */
export async function scanRegistries(
  load: () => Promise<void>,
): Promise<RuntimeScan> {
  await load();
  const findings: Finding[] = [];
  const reckoned = getReckonedTopics();
  const coreModels = new Map<string, string>();
  for (const { topic, owners } of reckoned) {
    for (const owner of owners) {
      if (owner === CORE_RECKONER_OWNER) continue;
      findings.push({
        detector: "R2",
        file: RECKONER_REGISTRY,
        symbol: `${topic} by ${owner}`,
        line: 0,
        what: `${owner} registers its own model of ${topic}`,
      });
    }
    const elected = getReckoner(topic);
    if (elected?.owner === CORE_RECKONER_OWNER) {
      coreModels.set(topic, elected.definition.reckon.toString());
    }
  }
  const topics = new Set<string>([
    ...TOPIC_IDS,
    ...reckoned.map((r) => r.topic),
  ]);
  for (const topic of topics) {
    const span = getSpanModel(topic);
    if (span && span.definition !== getReckoner(topic)?.definition) {
      findings.push({
        detector: "R2",
        file: SPAN_REGISTRY,
        symbol: topic,
        line: 0,
        what: `a span model of ${topic} that is not the adapter's`,
      });
    }
  }
  const adapter = adapterModels();
  for (const [topic, source] of coreModels) {
    if (adapter.get(topic) === source) continue;
    findings.push({
      detector: "R2",
      file: RECKONER_REGISTRY,
      symbol: `${topic} by ${CORE_RECKONER_OWNER}`,
      line: 0,
      what: `core's model of ${topic} is not the adapter's`,
    });
  }
  return {
    reckonedTopics: reckoned.length,
    adapterTopics: adapter.size,
    findings,
  };
}
