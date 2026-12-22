import { argsOf, type ValueCommand } from "@ksp-gonogo/sitrep-sdk";
import { useRef, useState } from "react";
import styled from "styled-components";
import { commandEdgeLook } from "../ButtonBody";
import { LiveRegion } from "../LiveRegion";
import { Paddle__Fill, Paddle__Side, Paddle__Track } from "../Paddle";
import { Button__Held } from "../PlainButton";
import { ReservedText } from "../ReservedText";
import type { ReckoningMarking } from "../readingCurrency";
import { useSlidingIndicator } from "../slidingIndicator";
import { Tooltip } from "../Tooltip";
import { toggleFaceState } from "./CommandedButton";
import {
  type BoundControlCommand,
  type CommandControlState,
  useCommandControl,
} from "./commandControl";
import type { CommandToggle, ToggleState } from "./toggle";

type Side = "on" | "off";

/**
 * Props for {@link CommandedPaddle}: the command each side sends, either as a
 * control and its two commands, as one command given `true` for on and `false`
 * for off, or as a command for each side, and what the switch is called. Useful for naming what a
 * two-sided switch sends and what it is called. Taken by {@link CommandedPaddle}.
 *
 * @category CommandButton
 */
export type CommandedPaddleProps =
  | ControlCommandedPaddleProps
  | ValueCommandedPaddleProps
  | PairCommandedPaddleProps;

/**
 * The look and name of a {@link CommandedPaddle}, whichever way its commands
 * are given. Part of {@link CommandedPaddleProps}.
 *
 * @category CommandButton
 */
export interface CommandedPaddleFaceProps {
  /** The word on the "ON" side. Defaults to "ON". */
  onWord?: string;
  /** The word on the "OFF" side. Defaults to "OFF". */
  offWord?: string;
  /** The fill while the "ON" side is lit. Defaults to `go`. */
  tone?: "go" | "nogo" | "warn";
  /**
   * Keeps both sides pressable while neither is lit. For a state that can be
   * neither side, such as a script that does not set a device, or a switch
   * whose "OFF" side must always be reachable. Defaults to false: while the
   * state is unread, neither side can be pressed.
   */
  pressableUnlit?: boolean;
  /** What the control says on hover and keyboard focus. An outcome's own sentence replaces it while one stands. */
  tip?: string;
  /** The accessible name of the pair, such as "Toggle Lights". */
  "aria-label": string;
}

/**
 * Props for a {@link CommandedPaddle} given a control that holds the toggle's
 * state, and the command each side sends. Part of {@link CommandedPaddleProps}.
 *
 * @category CommandButton
 */
export interface ControlCommandedPaddleProps extends CommandedPaddleFaceProps {
  /**
   * The control of a {@link useCommandControl} that was given a `toggle`. It
   * holds the state the paddle lights, the press that is outstanding and the
   * outcome of the last one.
   */
  // biome-ignore lint/suspicious/noExplicitAny: a control of any command's argument type
  control: CommandControlState<any>;
  /** The command the "ON" side sends, made with `with` on the toggle's handle. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  on: BoundControlCommand<any, any>;
  /** The command the "OFF" side sends, made with `with` on the toggle's handle. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  off: BoundControlCommand<any, any>;
  /** Not taken: this form is given a `control`, never a `command`. */
  command?: undefined;
}

/**
 * Props for a {@link CommandedPaddle} given one command and the state it sets:
 * the "ON" side sends the command given `true` and the "OFF" side sends it
 * given `false`. Part of {@link CommandedPaddleProps}.
 *
 * @category CommandButton
 */
export interface ValueCommandedPaddleProps extends CommandedPaddleFaceProps {
  /** The command a side sends, made with `toArgs` on a `useCommand` handle and given `true` for on and `false` for off. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  command: ValueCommand<boolean, any, any>;
  /** The state as the vessel last reported it, uncoerced: nothing yet lights neither side, not off. */
  state: ToggleState;
  /** What the switch is called in the sentences it speaks ("Motor sent, not yet received"). */
  name: string;
  /** Why neither side can be pressed now, as its tip. Null or absent when they can be. */
  unavailable?: string | null;
  /** Why the game is likely to refuse the command. Both sides stay pressable; the reason is the tip and the edge shows the command may be refused. */
  advise?: string | null;
  /** The mark the state's own reading wears, when it is held or late. */
  marking?: ReckoningMarking | null;
  /** Which of the handle's in-flight rows are this switch's, where one command serves several controls. */
  rows?: CommandToggle["rows"];
  /** Not taken: this form is given a `command`, never a `control`. */
  control?: undefined;
}

/**
 * Props for a {@link CommandedPaddle} given a command for each side and the
 * state they set between them, for a pair the game takes as two commands, such
 * as starting and stopping a converter. Part of {@link CommandedPaddleProps}.
 *
 * @category CommandButton
 */
export interface PairCommandedPaddleProps
  extends CommandedPaddleFaceProps,
    Pick<
      ValueCommandedPaddleProps,
      "state" | "name" | "unavailable" | "advise" | "marking"
    > {
  /** The command the "ON" side sends, made with `with` on its own `useCommand` handle. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  on: BoundControlCommand<any, any>;
  /** The command the "OFF" side sends, made with `with` on its own `useCommand` handle. */
  // biome-ignore lint/suspicious/noExplicitAny: a command of any argument and reply types
  off: BoundControlCommand<any, any>;
  /** Which in-flight rows are this switch's. Defaults to those carrying either side's arguments, so one pair of handles can serve many switches. */
  rows?: CommandToggle["rows"];
  /** Not taken: this form is given `on` and `off`, never a `command`. */
  command?: undefined;
  /** Not taken: this form is given `on` and `off`, never a `control`. */
  control?: undefined;
}

/** Why neither side can be pressed while the state has not been read. */
const STATE_NOT_READ = "Its state has not been read yet";

/**
 * A two-sided switch for a state the operator turns on or off under signal
 * delay, with "ON" and "OFF" both written on it and the side the vessel is
 * predicted to be in lit. Each side sends its own value, so pressing "ON"
 * twice sends the on value twice. The side being turned to reads "SENT" until the mod answers,
 * the lit side carries the held or modelled mark, and the edge shows a refusal,
 * a missing reply, the game's refusal in advance, a risk, or a stream that is
 * down, as {@link ToggleButton} draws them. When the state has not been read,
 * neither side is lit and neither can be pressed, unless `pressableUnlit` is
 * set. A press is never stopped by
 * another one still in flight. Useful for a switch such as an action group,
 * where the operator should see both settings and the one not chosen. Used by
 * the Action Group widget, the Navball's SAS, RCS and precision switches, and
 * the on and off switches of a part's game window.
 *
 * @category CommandButton
 */
export function CommandedPaddle(props: CommandedPaddleProps) {
  if (props.command !== undefined) return <ValueCommandedPaddle {...props} />;
  if (props.control === undefined) return <PairCommandedPaddle {...props} />;
  return <CommandedPaddleFace {...props} />;
}

/** A paddle given one command: the "ON" and "OFF" commands are that command given `true` and `false`. */
function ValueCommandedPaddle({ command, ...rest }: ValueCommandedPaddleProps) {
  const bound = (value: boolean): BoundControlCommand => ({
    kind: "bound",
    handle: command.handle,
    args: command.toArgs(value),
    options: command.options,
  });
  return (
    <PairCommandedPaddle
      {...rest}
      command={undefined}
      rows={rest.rows ?? (() => true)}
      on={bound(true)}
      off={bound(false)}
    />
  );
}

const sameArgs = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/** A paddle given a command for each side: it makes the control the face reads. */
function PairCommandedPaddle({
  on,
  off,
  state,
  name,
  unavailable,
  advise,
  marking,
  rows,
  ...face
}: PairCommandedPaddleProps) {
  const onWord = face.onWord ?? "ON";
  const offWord = face.offWord ?? "OFF";
  const isOn = (shown: ToggleState) =>
    typeof shown === "number" ? shown > 0 : shown === true;
  const isRead = state !== null && state !== undefined;
  /*
   * The control follows the command that would change the state: its gate is the
   * one that can stop the switch, and a press in flight stays followed until
   * the reading shows it landed. An unread state follows "OFF", so what gates
   * turning on never stops turning off.
   */
  const next = isRead && !isOn(state) ? on : off;
  const onArgs = argsOf(on);
  const offArgs = argsOf(off);
  const control = useCommandControl({
    command: next,
    toggle: {
      state,
      name,
      word: (shown) =>
        shown === null || shown === undefined
          ? ""
          : isOn(shown)
            ? onWord
            : offWord,
      words: [onWord, offWord],
      rows:
        rows ??
        ((row) =>
          row.args !== undefined &&
          (sameArgs(row.args, onArgs) || sameArgs(row.args, offArgs))),
      marking,
      unavailable,
      // Two commands may carry the same arguments, and then only the handle says which side a row on it is for.
      modelled: (_shown, args) =>
        sameArgs(onArgs, offArgs)
          ? next === on
          : sameArgs(args, onArgs)
            ? true
            : sameArgs(args, offArgs)
              ? false
              : undefined,
      // Undefined says there is nothing to send, which is what dims an unread switch.
      args: (base) =>
        base === null || base === undefined
          ? face.pressableUnlit
            ? offArgs
            : undefined
          : isOn(base)
            ? offArgs
            : onArgs,
    },
    advise,
  });
  return <CommandedPaddleFace {...face} control={control} on={on} off={off} />;
}

function CommandedPaddleFace({
  control,
  on,
  off,
  onWord = "ON",
  offWord = "OFF",
  tone = "go",
  tip,
  pressableUnlit = false,
  "aria-label": ariaLabel,
}: ControlCommandedPaddleProps) {
  const { toggleView, pressWith } = control;
  const sides = useRef<(HTMLButtonElement | null)[]>([]);
  const track = useRef<HTMLDivElement | null>(null);
  // Only this control's own press reads "SENT"; the side pressed here stands in when the control cannot read the state from the command's arguments.
  const [pressedHere, setPressedHere] = useState<Side | null>(null);
  const known =
    toggleView !== null &&
    toggleView.shown !== null &&
    toggleView.shown !== undefined;
  const lit: Side | null = !known ? null : toggleView.on ? "on" : "off";
  const litIndex = lit === null ? -1 : lit === "on" ? 0 : 1;
  const fill = useSlidingIndicator(
    () => track.current,
    () => sides.current[litIndex],
    String(litIndex),
    true,
  );
  if (!toggleView) return null;
  const face = toggleFaceState(control, tip);
  const unread = !known;
  const cannotPress = face.cannotPress || (unread && !pressableUnlit);
  const reason = face.cannotPressReason ?? (unread ? STATE_NOT_READ : null);
  const sent = toggleView.confirmation === "sent";
  const asked: Side | null =
    control.toggleAsked === true
      ? "on"
      : control.toggleAsked === false
        ? "off"
        : pressedHere;
  const sentence = toggleView.sentence;
  const send = (side: Side) => {
    if (cannotPress) return;
    setPressedHere(side);
    pressWith(side === "on" ? on : off);
  };
  const words: Record<Side, string> = { on: onWord, off: offWord };
  return (
    <>
      <Tooltip
        text={
          face.toggleTip ?? (cannotPress ? (reason ?? undefined) : undefined)
        }
      >
        <CommandedPaddle__Track
          ref={track}
          role="group"
          aria-label={ariaLabel}
          aria-disabled={cannotPress || undefined}
          $disabled={false}
          data-command-phase={control.phase}
          data-command-edge={face.edge}
          data-stream={face.stream}
          data-predicted={face.predicted}
        >
          {fill && lit !== null && (
            <Paddle__Fill
              aria-hidden="true"
              $tone={lit === "on" ? tone : "neutral"}
              style={{ left: fill.left, width: fill.width }}
            />
          )}
          {(["on", "off"] as const).map((side, index) => {
            const isLit = lit === side;
            const shown =
              sent && asked === side ? toggleView.word : words[side];
            const reserve = [
              words[side],
              ...toggleView.reserve.filter(
                (w) => w !== onWord && w !== offWord,
              ),
            ];
            const word = <ReservedText shown={shown} reserve={reserve} />;
            return (
              <CommandedPaddle__Side
                key={side}
                ref={(el) => {
                  sides.current[index] = el;
                }}
                type="button"
                aria-label={
                  isLit && toggleView.marking?.caption
                    ? `${words[side]}, ${toggleView.marking.caption}`
                    : words[side]
                }
                aria-pressed={known ? isLit : undefined}
                aria-disabled={cannotPress || undefined}
                data-held-button={isLit && toggleView.marking ? "" : undefined}
                $chosen={isLit}
                $tone={side === "on" ? tone : "neutral"}
                onClick={() => send(side)}
              >
                {isLit && toggleView.marking ? (
                  <Button__Held
                    kind={toggleView.marking.kind}
                    caption={toggleView.marking.caption}
                  >
                    {word}
                  </Button__Held>
                ) : (
                  word
                )}
              </CommandedPaddle__Side>
            );
          })}
        </CommandedPaddle__Track>
      </Tooltip>
      {/* A held or modelled mark is spoken with the lit side's name, so only a press the mod has not answered is announced. */}
      <LiveRegion visuallyHidden>
        {face.markCarriesIt ? "" : (sentence ?? "")}
      </LiveRegion>
    </>
  );
}

/*
 * The track's own edge takes the command states' colours and line styles; its
 * width never changes, so every state is the same box. It stands as tall as a
 * button: a hairline inset round two 24px sides that touch, so the fill inside
 * it moves with the inset.
 */
const CommandedPaddle__Track = styled(Paddle__Track)`
  --inset-segment-track: var(--inset-paddle-track);
  gap: 0;
  ${commandEdgeLook}
`;

/* Each side is a 24px target, with no more padding than keeps its word off the fill's edge. */
const CommandedPaddle__Side = styled(Paddle__Side)`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 24px;
  padding: 0 var(--inset-paddle-side-inline);
  line-height: var(--line-height-flush);

  @media (pointer: coarse) {
    min-height: var(--touch-target);
  }
`;
