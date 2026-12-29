import { useModes } from "@ksp-gonogo/sitrep-sdk";
import { CommandBlock } from "@ksp-gonogo/ui";
import {
  Button,
  Cluster,
  Disclosure,
  Kbd,
  SectionTitle,
  Stack,
  Tabs,
  Text,
} from "@ksp-gonogo/ui-kit";
import { Fragment, useState } from "react";
import styled from "styled-components";
import { DocLink } from "../firstRun/steps/StepParts";
import {
  browserKeyboardSystem,
  type KeyboardSystem,
  modKeyName,
} from "../keyboardSystem";
import { enteredByScreen } from "../modes/screenModes";
import type { TourId } from "../tour/tours";
import {
  HELP_TOPICS,
  type HelpBlock,
  MOD_KEY,
  type Shortcut,
  type ShortcutTable,
} from "./helpTopics";

/**
 * The Help tab: how to install the Gonogo mod and its Uplinks, point this app
 * at the game, tell whether telemetry is arriving, and what an empty widget
 * means. Each topic opens on its own so a long page does not bury the one the
 * operator came for.
 */
export function HelpSettings({
  onStartTour,
}: {
  /** Closes the dialog this is in and starts a guided tour. Without it no tour is offered. */
  onStartTour?: (tour: TourId) => void;
} = {}) {
  return (
    <Stack as="section" gap="related-comfortable">
      <SectionTitle as="h3" $rule>
        Help
      </SectionTitle>
      {onStartTour ? (
        <Cluster justify="start" gap="related">
          <Button onClick={() => onStartTour("dashboard")}>
            Dashboard tour
          </Button>
          <Button onClick={() => onStartTour("planning")}>Planning tour</Button>
        </Cluster>
      ) : null}
      {HELP_TOPICS.map((topic) => (
        <Disclosure
          key={topic.id}
          variant="inline"
          panelHeight="auto"
          label={topic.title}
        >
          <Stack gap="related">
            {topic.blocks.map((block, index) => (
              // Blocks are static data in a fixed order.
              // biome-ignore lint/suspicious/noArrayIndexKey: static, never reordered
              <HelpBlockView key={index} block={block} />
            ))}
          </Stack>
        </Disclosure>
      ))}
    </Stack>
  );
}

function HelpBlockView({ block }: Readonly<{ block: HelpBlock }>) {
  switch (block.kind) {
    case "text":
      return (
        <Text level="muted" size="sm">
          {block.text}
        </Text>
      );
    case "list":
      return (
        <HelpList>
          {block.items.map((item) => (
            <li key={item}>
              <Text level="muted" size="sm">
                {item}
              </Text>
            </li>
          ))}
        </HelpList>
      );
    case "link":
      return <DocLink href={block.href}>{block.label}</DocLink>;
    case "command":
      return <CommandBlock command={block.command} label={block.label} />;
    case "shortcuts":
      return <ShortcutTabs tables={block.tables} />;
  }
}

function keysFor(row: Shortcut, system: KeyboardSystem) {
  const mod = modKeyName(system);
  const combos =
    system === "macos"
      ? row.keys
      : [...row.keys, ...(row.windowsAndLinuxKeys ?? [])];
  return combos.map((combo) =>
    combo.map((key) => (key === MOD_KEY ? mod : key)),
  );
}

/** Each mode's shortcut, as a row of the screen-wide table. */
function useModeShortcutRows(): Shortcut[] {
  return useModes()
    .filter(enteredByScreen)
    .flatMap((m) =>
      m.screenEntry.shortcutKey
        ? [
            {
              keys: [[MOD_KEY, m.screenEntry.shortcutKey.toUpperCase()]],
              action: `Enter or leave ${m.name}`,
            },
          ]
        : [],
    );
}

function ShortcutTabs({
  tables: given,
}: Readonly<{ tables: readonly ShortcutTable[] }>) {
  const modeRows = useModeShortcutRows();
  const tables = given.map((t, i) =>
    i === 0 ? { ...t, rows: [...t.rows, ...modeRows] } : t,
  );
  const [system, setSystem] = useState(browserKeyboardSystem);
  const panel = (forSystem: KeyboardSystem) => (
    <Stack gap="related-comfortable">
      {tables.map((table) => (
        <ShortcutTableView
          key={table.heading ?? ""}
          heading={table.heading}
          rows={table.rows.map((row) => ({
            action: row.action,
            keys: keysFor(row, forSystem),
          }))}
        />
      ))}
    </Stack>
  );
  return (
    <Tabs
      aria-label="Keyboard"
      activeId={system}
      onChange={(id) => setSystem(id as KeyboardSystem)}
      tabs={[
        {
          id: "windows-linux",
          label: "Windows and Linux",
          content: panel("windows-linux"),
        },
        { id: "macos", label: "macOS", content: panel("macos") },
      ]}
    />
  );
}

function ShortcutTableView({
  heading,
  rows,
}: Readonly<{ heading?: string; rows: readonly Shortcut[] }>) {
  return (
    <Stack gap="related">
      {heading && (
        <Text level="muted" size="sm">
          {heading}
        </Text>
      )}
      <ShortcutGrid>
        {rows.map((row) => (
          <Fragment key={row.action}>
            <dt>
              {row.keys.map((combo, index) => (
                <Fragment key={combo.join("+")}>
                  {index > 0 && <Joiner>/</Joiner>}
                  <Combo>
                    {combo.map((key, keyIndex) => (
                      <Fragment key={key}>
                        {keyIndex > 0 && <Joiner>+</Joiner>}
                        <Kbd>{key}</Kbd>
                      </Fragment>
                    ))}
                  </Combo>
                </Fragment>
              ))}
            </dt>
            <dd>
              <Text level="muted" size="sm">
                {row.action}
              </Text>
            </dd>
          </Fragment>
        ))}
      </ShortcutGrid>
    </Stack>
  );
}

const HelpList = styled.ul`
  margin: 0;
  padding-left: 1.2em;
  display: flex;
  flex-direction: column;
  gap: var(--gap-related);
`;

const ShortcutGrid = styled.dl`
  display: grid;
  grid-template-columns: fit-content(50%) 1fr;
  align-items: baseline;
  gap: var(--gap-related) var(--gap-related-comfortable);
  margin: 0;

  dt {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: var(--gap-glyph);
  }

  dd {
    margin: 0;
  }
`;

const Combo = styled.span`
  display: inline-flex;
  align-items: baseline;
  gap: var(--gap-glyph);
  white-space: nowrap;
`;

const Joiner = styled.span`
  color: var(--color-text-dim);
  font-size: var(--font-size-caption);
`;
