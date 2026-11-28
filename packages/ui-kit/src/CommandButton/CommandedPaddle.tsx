import { useRef, useState } from "react";
import styled from "styled-components";
import { commandEdgeLook } from "../ButtonBody";
import { LiveRegion } from "../LiveRegion";
import { Paddle__Fill, Paddle__Side, Paddle__Track } from "../Paddle";
import { Button__Held } from "../PlainButton";
import { ReservedText } from "../ReservedText";
import { useSlidingIndicator } from "../slidingIndicator";
import { Tooltip } from "../Tooltip";
import { toggleFaceState } from "./CommandedButton";
import type {
  BoundControlCommand,
  CommandControlState,
} from "./commandControl";

type Side = "on" | "off";

/**
 * Props for {@link CommandedPaddle}: the control that holds the toggle's
 * state, and the command each side sends. Useful for naming what a two-sided
 * switch sends and what it is called. Taken by {@link CommandedPaddle}.
 *
 * @category CommandButton
 */
export interface CommandedPaddleProps {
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
  /** The word on the "ON" side. Defaults to "ON". */
  onWord?: string;
  /** The word on the "OFF" side. Defaults to "OFF". */
  offWord?: string;
  /** The fill while the "ON" side is lit. Defaults to `go`. */
  tone?: "go" | "nogo" | "warn";
  /** What the control says on hover and keyboard focus. An outcome's own sentence replaces it while one stands. */
  tip?: string;
  /** The accessible name of the pair, such as "Toggle Lights". */
  "aria-label": string;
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
 * neither side is lit and neither can be pressed. A press is never stopped by
 * another one still in flight. Useful for a switch such as an action group,
 * where the operator should see both settings and the one not chosen. Used by
 * the Action Group widget.
 *
 * @category CommandButton
 */
export function CommandedPaddle({
  control,
  on,
  off,
  onWord = "ON",
  offWord = "OFF",
  tone = "go",
  tip,
  "aria-label": ariaLabel,
}: CommandedPaddleProps) {
  const { toggleView, pressWith } = control;
  const sides = useRef<(HTMLButtonElement | null)[]>([]);
  const track = useRef<HTMLDivElement | null>(null);
  // Only this control's own press reads "SENT", so the side it asked for is the last one pressed here.
  const [asked, setAsked] = useState<Side | null>(null);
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
  const cannotPress = face.cannotPress || unread;
  const reason = face.cannotPressReason ?? (unread ? STATE_NOT_READ : null);
  const sent = toggleView.confirmation === "sent";
  const sentence = toggleView.sentence;
  const send = (side: Side) => {
    if (cannotPress) return;
    setAsked(side);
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
              <Paddle__Side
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
              </Paddle__Side>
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

/* The track's own edge takes the command states' colours and line styles; its width never changes, so every state is the same box. */
const CommandedPaddle__Track = styled(Paddle__Track)`
  ${commandEdgeLook}
`;
