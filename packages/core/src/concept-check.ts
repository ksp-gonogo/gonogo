import type { Concept } from "./concepts";
import {
  importedNames,
  type SourceFile,
  stripComments,
} from "./one-home-modelling.scan";

/** A core step kind as its source declares it. `represents` is absent when it declares nothing. */
export interface DeclaredStep {
  readonly key: string;
  readonly represents?:
    | { readonly concept: string; readonly widget: string }
    | { readonly widget: null; readonly reason: string };
}

const DEFINITION =
  /(?:function\s*\*?\s+([A-Za-z_$][\w$]*)|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|[A-Za-z_$][\w$]*\s*=>))/g;

/** Each `kind(CORE_STEPS.<key>, { ... })` in the core step list, with what it declares it represents. */
export function declaredSteps(source: string): DeclaredStep[] {
  const code = stripComments(source);
  const starts = [...code.matchAll(/\bkind\(CORE_STEPS\.(\w+),/g)];
  return starts.map((m, i) => {
    const key = m[1] ?? "";
    const block = code.slice(m.index, starts[i + 1]?.index ?? code.length);
    const owned = block.match(
      /represents:\s*\{\s*concept:\s*"([^"]+)",\s*widget:\s*"([^"]+)"/,
    );
    if (owned)
      return {
        key,
        represents: { concept: owned[1] ?? "", widget: owned[2] ?? "" },
      };
    const none = block.match(
      /represents:\s*\{\s*widget:\s*null,\s*reason:\s*"([^"]+)"/,
    );
    return none
      ? { key, represents: { widget: null, reason: none[1] ?? "" } }
      : { key };
  });
}

/** The ids passed to `registerComponent` across `sources`. */
export function registeredWidgets(sources: readonly SourceFile[]): Set<string> {
  const ids = new Set<string>();
  for (const file of sources) {
    for (const m of file.text.matchAll(
      /registerComponent(?:<[^>]*>)?\(\{\s*id:\s*"([^"]+)"/g,
    )) {
      if (m[1]) ids.add(m[1]);
    }
  }
  return ids;
}

/** Every way the concepts, the core steps and the tree disagree, one sentence each. */
export function conceptViolations(
  concepts: readonly Concept[],
  steps: readonly DeclaredStep[],
  sources: readonly SourceFile[],
): string[] {
  const out: string[] = [];
  const byPath = new Map(sources.map((s) => [s.path, s]));
  const widgets = registeredWidgets(sources);
  const byId = new Map(concepts.map((c) => [c.id, c]));

  for (const step of steps) {
    const declared = step.represents;
    if (!declared) {
      out.push(`core step ${step.key} declares no concept or owning widget`);
      continue;
    }
    if (declared.widget === null) {
      if (!declared.reason.trim())
        out.push(`core step ${step.key} gives no reason for having no widget`);
      continue;
    }
    if (!("concept" in declared)) continue;
    const concept = byId.get(declared.concept);
    if (!concept) {
      out.push(
        `core step ${step.key} names unknown concept ${declared.concept}`,
      );
      continue;
    }
    if (concept.widget !== declared.widget)
      out.push(
        `core step ${step.key} says ${declared.widget} owns ${concept.id}, the table says ${concept.widget}`,
      );
  }

  for (const concept of concepts) {
    if (!widgets.has(concept.widget))
      out.push(`${concept.id}: widget ${concept.widget} is not registered`);
    const home = byPath.get(concept.implementation.module);
    if (!home) {
      out.push(`${concept.id}: ${concept.implementation.module} is missing`);
    } else {
      for (const name of concept.implementation.exports) {
        if (
          !new RegExp(
            `export\\s+(?:async\\s+)?(?:const|function)\\s+${name}\\b`,
          ).test(home.text)
        )
          out.push(
            `${concept.id}: its implementation no longer exports ${name}`,
          );
      }
    }
    for (const use of [
      ...concept.usedBy.widget,
      ...concept.usedBy.prediction,
    ]) {
      const file = byPath.get(use.file);
      if (!file || !importedNames(stripComments(file.text)).has(use.symbol))
        out.push(`${concept.id}: ${use.file} no longer imports ${use.symbol}`);
    }
    for (const file of sources) {
      if (file.path === concept.implementation.module) continue;
      for (const m of stripComments(file.text).matchAll(DEFINITION)) {
        const name = m[1] ?? m[2];
        if (name && concept.reimplementedBy.some((re) => re.test(name)))
          out.push(`${concept.id}: ${file.path} defines a second ${name}`);
      }
    }
  }
  return out;
}
