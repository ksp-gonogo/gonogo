import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { styleguideScanRoots } from "./styleguideScanRoots";

/**
 * A game command that sets something on or off is drawn as a paddle, with both
 * settings written on it and each side sending its own value, never as a
 * single toggle button that sends the opposite of the state shown.
 *
 * Two shapes are refused:
 *
 * - full: a `<ToggleButton>` given a `command`. That prop is the toggle's
 *   commanded form, a press sending the opposite of the state the vessel
 *   reported, so every such element is an on and off command drawn as one
 *   button. `CommandedPaddle` takes the same `command`, `state` and `name`
 * - tiny: a tiny essential's control (a literal with `label` and `title`) that
 *   carries an `active` state and no `paddle`. The kit draws it as a toggle
 *   button, whether a press calls `onPress` or sends a command made with
 *   `toArgs`. A control that sends a bound command with `active` only filling
 *   it is a plain command button and passes
 *
 * `CEILING` holds the uses still drawn the old way, each with its reason. A
 * count may fall without an edit here; it may not rise, and a file not listed
 * may have none.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..");

const CEILING: Record<string, { full?: number; tiny?: number; why: string }> = {
  "packages/components/src/CrewStatus/EvaKerbalRow.tsx": {
    full: 1,
    why: "the lamp is an icon toggle in the kerbal's title line; a paddle there is not yet agreed",
  },
  "packages/components/src/WarpControl/WarpControlView.tsx": {
    full: 1,
    why: "pause is a play and pause icon toggle beside the warp rate; a paddle there is not yet agreed",
  },
  "packages/components/src/PartPanels/GameWindowPanel.tsx": {
    full: 2,
    why: "a radio and a grid of radios send only the side chosen, so they have no off command",
  },
  "packages/ui-kit/src/TinyEssentials.tsx": {
    full: 1,
    why: "draws a tiny control given a command made with toArgs, which is the tiny rule's to refuse at the caller",
  },
  "packages/components/src/ActionGroup/ActionGroupView.tsx": {
    full: 1,
    why: "a group with no command that sets it on or off, such as Stage, can only be toggled",
  },
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === "__generated__")
      continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
      continue;
    }
    if (/\.(test|stories)\.tsx?$/.test(name)) continue;
    if (/\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

/** Comments stripped, so a paragraph or an example about a toggle is not one. */
function stripComments(code: string): string {
  return code
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** The text from an opening bracket to its match, or to the end when there is none. */
function balanced(code: string, open: number): string {
  const pairs: Record<string, string> = { "{": "}", "<": ">" };
  const close = pairs[code[open]];
  let depth = 0;
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (c === code[open]) {
      depth++;
      continue;
    }
    if (c === close) {
      depth--;
      if (depth === 0) return code.slice(open, i + 1);
      continue;
    }
    if (c === "{" && code[open] === "<") i += balanced(code, i).length - 1;
  }
  return code.slice(open);
}

/** How many `<ToggleButton>` elements in a source are given a `command`. */
function commandedToggleButtonsIn(source: string): number {
  const code = stripComments(source);
  let count = 0;
  for (const m of code.matchAll(/<ToggleButton\b/g)) {
    const tag = balanced(code, m.index);
    if (/[\s{]command\s*=/.test(tag)) count++;
  }
  return count;
}

/** The top-level keys of an object literal's text, braces included. */
function keysOf(literal: string): Set<string> {
  let depth = 0;
  let top = "";
  for (const c of literal) {
    if ("{[(".includes(c)) depth++;
    top += depth <= 1 ? c : " ";
    if ("}])".includes(c)) depth--;
  }
  return new Set(
    [...top.matchAll(/[{,]\s*(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?=[:,}])/g)].map(
      (k) => k[1],
    ),
  );
}

/** How many tiny essential controls in a source carry an `active` state and no `paddle`. */
function tinyTogglesIn(source: string): number {
  const code = stripComments(source);
  let count = 0;
  for (const m of code.matchAll(/\bcontrol\s*:\s*\{/g)) {
    const literal = balanced(code, m.index + m[0].length - 1);
    const keys = keysOf(literal);
    if (!keys.has("label") || !keys.has("title")) continue;
    if (!keys.has("active") || keys.has("paddle")) continue;
    if (keys.has("onPress") || /\bcommand\s*:[^,}]*\.toArgs\s*\(/.test(literal))
      count++;
  }
  return count;
}

describe("a game command with an on and an off side is drawn as a paddle", () => {
  it("draws no on and off command as a toggle button beyond the ceiling", () => {
    const over: string[] = [];
    let files = 0;
    for (const root of styleguideScanRoots(REPO_ROOT)) {
      for (const file of walk(join(REPO_ROOT, root))) {
        files++;
        const rel = relative(REPO_ROOT, file);
        const source = readFileSync(file, "utf8");
        const full = commandedToggleButtonsIn(source);
        const tiny = tinyTogglesIn(source);
        const cap = CEILING[rel];
        if (full > (cap?.full ?? 0))
          over.push(`${rel}: ${full} <ToggleButton command=...>`);
        if (tiny > (cap?.tiny ?? 0))
          over.push(`${rel}: ${tiny} tiny control drawn as a toggle button`);
      }
    }
    /* A walk that reaches only a handful of files has stopped reaching the tree. */
    expect(files).toBeGreaterThan(500);
    expect(
      over,
      "Draw a command that sets something on or off as <CommandedPaddle> " +
        "from @ksp-gonogo/ui-kit, with the same command, state and name, and " +
        "a tiny one with the tiny control's paddle.",
    ).toEqual([]);
  });

  it("sees the toggle buttons its ceiling names", () => {
    for (const [rel, cap] of Object.entries(CEILING)) {
      const source = readFileSync(join(REPO_ROOT, rel), "utf8");
      expect(
        commandedToggleButtonsIn(source) + tinyTogglesIn(source),
        rel,
      ).toBeGreaterThan(0);
      expect(cap.why).not.toBe("");
    }
  });

  it.each([
    ["<ToggleButton command={sas} size='sm' />", "a self-closing element"],
    [
      '<ToggleButton\n  size="sm"\n  state={on}\n  command={press.toArgs((b) => ({ b }))}\n>\n  {(s) => (s ? "on" : "off")}\n</ToggleButton>',
      "a multi-line element given a toArgs command",
    ],
    [
      "<ToggleButton {...rest} command={lamp} tip={x > 1 ? 'a' : 'b'} />",
      "a command after a spread and before a comparison",
    ],
  ])("refuses %s (%s)", (source) => {
    expect(commandedToggleButtonsIn(source)).toBe(1);
  });

  it.each([
    [
      "<ToggleButton pressed={on} onClick={() => set(!on)}>A</ToggleButton>",
      "a local choice",
    ],
    ["<Button command={stage}>Stage</Button>", "a command button"],
    [
      "<CommandedPaddle command={motor} state={on} name='Motor' aria-label='Toggle Motor' />",
      "a paddle",
    ],
    ["// <ToggleButton command={sas} />", "a comment"],
  ])("accepts %s (%s)", (source) => {
    expect(commandedToggleButtonsIn(source)).toBe(0);
  });

  it.each([
    [
      "control: { label: 'ON', active: on, title: 'Toggle Gear', onPress: toggle.press }",
      "a toggle pressed through onPress",
    ],
    [
      "control: { label: 'ON', active: on, title: 'Lights', command: lights.toArgs((v) => ({ v })) }",
      "a toggle sent through toArgs",
    ],
  ])("refuses the tiny %s (%s)", (source) => {
    expect(tinyTogglesIn(source)).toBe(1);
  });

  it.each([
    [
      "control: { label: 'ON', active: on, title: 'Toggle Gear', onPress: toggle.press, paddle: { on: a, off: b, state: on } }",
      "a control given a paddle",
    ],
    [
      "control: { label: '1x', active: realtime, title: 'Reset', command: warp.with({ rate: 0 }) }",
      "a one-shot command",
    ],
    ["control: { type: 'boolean' }", "an unrelated control object"],
  ])("accepts the tiny %s (%s)", (source) => {
    expect(tinyTogglesIn(source)).toBe(0);
  });
});
