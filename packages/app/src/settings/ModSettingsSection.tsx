import {
  NO_TELEMETRY_HOST_MESSAGE,
  useScreen,
  useTelemetryHostDown,
} from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  type ModSettingRow,
  dynamicValue as quantity,
  SettingKind,
  type ValueCommand,
} from "@ksp-gonogo/sitrep-sdk";
import { useModSettings } from "@ksp-gonogo/sitrep-sdk/spine";
import { Switch } from "@ksp-gonogo/ui";
import {
  Notice,
  ReadOnlyField,
  type ReadOnlyFieldValue,
  Stack,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useState } from "react";
import styled from "styled-components";
import { bucketBy } from "./SettingRows";
import {
  Empty,
  GroupTitle,
  RowDesc,
  RowLabel,
  RowText,
  SettingInput,
  SettingLine,
  SettingReadOnlyLine,
} from "./settingsLayout";

type Pending = Record<string, string>;

/**
 * One Uplink's host mod settings, as the Uplink read them off the mod on
 * `settings.<uplink>`.
 *
 * A setting the Uplink offers to write draws a control that writes at once
 * through `settings.mod.write`, since the mod applies it the moment it accepts
 * it; every other one is a value, never a disabled control. What the topic
 * says afterwards is the only authority for whether a write landed, so a
 * control shows the value it asked for only until the topic agrees or the
 * write is refused. A switch an Uplink locks is drawn at its value and cannot
 * be changed, with the Uplink's name and reason under it.
 */
export function ModSettingsSection({
  uplinkId,
  name,
  tag,
  withoutTag,
  withoutUnavailableReasons,
}: {
  uplinkId: string;
  name: string;
  /** Only the settings carrying this tag. */
  tag?: string;
  /** Leave out the settings carrying this tag. */
  withoutTag?: string;
  /** Draw a setting that cannot be read with no reason under it, for a page that already says why none of them can. */
  withoutUnavailableReasons?: boolean;
}) {
  const stationOnly = useScreen() === "station";
  const hostDown = useTelemetryHostDown();
  const reading = useModSettings(uplinkId);
  const model =
    reading.state === "observed" || reading.state === "held"
      ? reading.value
      : undefined;
  // Off the rail: the settings modal has none, and this section states a refused write itself.
  const write = useCommand("settings.mod.write", {
    rail: false,
  });
  const [pending, setPending] = useState<Pending>({});
  const [outcome, setOutcome] = useState<string | null>(null);

  // A write the topic now carries has landed.
  useEffect(() => {
    if (!model) return;
    setPending((current) => {
      const next: Pending = {};
      let changed = false;
      for (const [id, text] of Object.entries(current)) {
        const row = model.settings.find((s) => s.id === id);
        if (row && row.value === text) {
          changed = true;
        } else {
          next[id] = text;
        }
      }
      return changed ? next : current;
    });
  }, [model]);

  if (model === undefined) {
    return (
      <Empty role="status">
        {hostDown
          ? NO_TELEMETRY_HOST_MESSAGE
          : `Waiting for KSP to report ${name}'s settings`}
      </Empty>
    );
  }

  if (model.failure) {
    return (
      <Notice tone="warn" aria-label={`${name} settings`}>
        {name}'s settings could not be read this session ({model.failure}).
      </Notice>
    );
  }

  const settings = model.settings
    .filter(
      (s) =>
        (tag === undefined || (s.tags ?? []).includes(tag)) &&
        (withoutTag === undefined || !(s.tags ?? []).includes(withoutTag)),
    )
    .map((s) => (withoutUnavailableReasons ? { ...s, unavailable: null } : s));

  if (settings.length === 0) {
    return <Empty>{name} lists no settings</Empty>;
  }

  const canWrite = !stationOnly && !hostDown;

  async function onWrite(row: ModSettingRow, text: string) {
    setPending((current) => ({ ...current, [row.id]: text }));
    setOutcome(null);
    try {
      await write.dangerouslySendWithoutInput({
        uplink: uplinkId,
        id: row.id,
        value: text,
      });
    } catch (rejected) {
      setPending(({ [row.id]: _dropped, ...rest }) => rest);
      setOutcome(refusalOf(row, rejected));
    }
  }

  const drawRow = (row: ModSettingRow) => (
    <ModSettingLine
      key={row.id}
      row={row}
      pending={pending[row.id]}
      canWrite={canWrite}
      onWrite={(text) => void onWrite(row, text)}
      writeBool={write.toArgs(
        (next: boolean) => ({
          uplink: uplinkId,
          id: row.id,
          value: next ? "True" : "False",
        }),
        {
          before: (args) => {
            if (args === undefined) return;
            setPending((current) => ({ ...current, [row.id]: args.value }));
            setOutcome(null);
          },
          onRejected: (rejected) => {
            setPending(({ [row.id]: _dropped, ...rest }) => rest);
            setOutcome(refusalOf(row, rejected));
          },
        },
      )}
    />
  );
  const grouped = bucketBy(
    settings.filter((s) => s.group !== ""),
    (s) => s.group,
  );

  return (
    <Stack gap="related-comfortable">
      {settings.filter((s) => s.group === "").map(drawRow)}
      {[...grouped.entries()].map(([group, rows]) => (
        <Stack gap="related-dense" key={group}>
          <GroupTitle>{group}</GroupTitle>
          {rows.map(drawRow)}
        </Stack>
      ))}
      <StatusLine role="status" aria-live="polite">
        {outcome ?? ""}
      </StatusLine>
    </Stack>
  );
}

function ModSettingLine({
  row,
  pending,
  canWrite,
  onWrite,
  writeBool,
}: {
  row: ModSettingRow;
  pending: string | undefined;
  canWrite: boolean;
  onWrite: (text: string) => void;
  /** The command the switch sends, given true to set the setting to "True". */
  writeBool: ValueCommand<boolean, unknown, unknown>;
}) {
  const known = row.value !== null && row.value !== undefined;
  if (row.lockedBy && known && row.kind === SettingKind.Bool) {
    return (
      <SettingLine>
        <RowText>
          <RowLabel>{row.label}</RowLabel>
          <About row={row} />
        </RowText>
        <Switch
          state={row.value === "True"}
          command={writeBool}
          unavailable={`Set by the ${row.lockedBy} Uplink`}
          aria-label={row.label}
        />
      </SettingLine>
    );
  }

  if (!row.writable || !known || row.lockedBy) {
    return (
      <SettingReadOnlyLine>
        <ReadOnlyField
          label={row.label}
          description={hasAbout(row) ? <About row={row} /> : undefined}
          value={shownValueOf(row)}
        />
      </SettingReadOnlyLine>
    );
  }

  const shown = pending ?? row.value ?? "";
  const busy = pending !== undefined;
  return (
    <SettingLine>
      <RowText>
        <RowLabel>{row.label}</RowLabel>
        {hasAbout(row) && <About row={row} />}
      </RowText>
      {row.kind === SettingKind.Bool ? (
        <Switch
          state={shown === "True"}
          command={writeBool}
          unavailable={
            !canWrite
              ? "Settings cannot be changed now"
              : busy
                ? "Writing"
                : null
          }
          aria-label={row.label}
        />
      ) : (
        <ModSettingInput
          row={row}
          text={shown}
          disabled={!canWrite || busy}
          onCommit={onWrite}
        />
      )}
    </SettingLine>
  );
}

/** A number or text setting, written when the operator leaves the field or presses Enter, and only if it changed. */
function ModSettingInput({
  row,
  text,
  disabled,
  onCommit,
}: {
  row: ModSettingRow;
  text: string;
  disabled: boolean;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState(text);
  useEffect(() => setDraft(text), [text]);
  const valid =
    row.kind !== SettingKind.Number ||
    (draft.trim() !== "" && Number.isFinite(Number(draft)));
  const commit = () => {
    if (!valid || draft === text) return;
    onCommit(draft);
  };
  return (
    <SettingInput
      type="text"
      inputMode={row.kind === SettingKind.Number ? "decimal" : undefined}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
      }}
      disabled={disabled}
      aria-label={row.label}
      aria-invalid={!valid}
    />
  );
}

function hasAbout(row: ModSettingRow): boolean {
  return (
    row.description !== "" ||
    row.setIn !== "" ||
    !!row.unavailable ||
    !!row.lockedBy
  );
}

/** What the setting is for, which Uplink locks it and why, where in the game it is set, and why it cannot be read right now. */
function About({ row }: { row: ModSettingRow }) {
  return (
    <AboutLines>
      {row.description && <RowDesc>{row.description}</RowDesc>}
      {row.lockedBy && (
        <RowDesc>
          Set by the {row.lockedBy} Uplink: {row.lockReason}
        </RowDesc>
      )}
      {row.setIn && !row.lockedBy && <RowDesc>Set in {row.setIn}</RowDesc>}
      {row.unavailable && <RowDesc>{row.unavailable}</RowDesc>}
    </AboutLines>
  );
}

/**
 * The value drawn from its row: on or off for a bool, a quantity in the row's
 * unit for a number that has one, the row's own text for a number that has
 * none, and the null placeholder when the mod could not be read.
 */
function shownValueOf(row: ModSettingRow): ReadOnlyFieldValue {
  if (row.value === null || row.value === undefined) return null;
  if (row.kind === SettingKind.Bool) return row.value === "True";
  if (row.kind !== SettingKind.Number || !row.unit) return row.value;
  const magnitude = Number(row.value);
  return Number.isFinite(magnitude) ? quantity(row.unit, magnitude) : row.value;
}

function refusalOf(row: ModSettingRow, rejected: unknown): string {
  if (typeof rejected === "object" && rejected !== null) {
    const detail = (rejected as { detail?: unknown }).detail;
    if (typeof detail === "string" && detail.length > 0) {
      return `${row.label} not changed: ${detail}.`;
    }
  }
  return "KSP did not confirm the change. Values reflect the current in-game settings.";
}

const AboutLines = styled.span`
  display: flex;
  flex-direction: column;
  gap: var(--gap-related);
`;

const StatusLine = styled.p`
  margin: 0;
  min-height: 1lh;
  color: var(--color-text-dim);
  font-size: var(--font-size-compact);
`;
