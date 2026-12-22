import type { CommandReply } from "@ksp-gonogo/sitrep-sdk";
import { type CommandButtonHandle, CommandedPaddle } from "@ksp-gonogo/ui-kit";

export type ProcessSwitchHandles = Readonly<{
  start: CommandButtonHandle<CommandReply<"vessel.converter.start">>;
  stop: CommandButtonHandle<CommandReply<"vessel.converter.stop">>;
}>;

/**
 * The switch of one drill or converter, lit on the side it is in. A held
 * channel or an unread state lights neither side, and a unit with no part id
 * has no switch, since nothing could name it in a command. A unit carrying a
 * provider extension bag comes from a modelling mod's own backend, whose units
 * the stock converter command is likely not to resolve, so its switch is
 * advised and the press is still sent.
 */
export function ProcessSwitch({
  handles,
  partId,
  converterName,
  title,
  running,
  held,
  extensions,
}: Readonly<{
  handles: ProcessSwitchHandles;
  partId: string | null | undefined;
  converterName: string | null | undefined;
  title: string;
  running: boolean | null | undefined;
  held: boolean;
  extensions?: Readonly<Record<string, unknown>> | null;
}>) {
  if (!partId) return null;
  const advise =
    extensions != null && Object.keys(extensions).length > 0
      ? "a modelling mod owns this unit, so the stock command is likely not to resolve it"
      : undefined;
  const args = { partId, converterName: converterName || undefined };
  return (
    <CommandedPaddle
      on={handles.start.with(args, { label: `Start ${title}` })}
      off={handles.stop.with(args, { label: `Stop ${title}` })}
      state={held ? null : running}
      name={title}
      onWord="Running"
      offWord="Stopped"
      unavailable={held ? "Its run state is held" : null}
      advise={advise}
      aria-label={`Run ${title}`}
    />
  );
}
