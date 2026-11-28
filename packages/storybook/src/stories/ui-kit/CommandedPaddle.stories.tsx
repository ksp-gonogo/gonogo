import { CommandErrorCode, railTagsForCommand } from "@ksp-gonogo/sitrep-sdk";
import { createFakeCommand } from "@ksp-gonogo/sitrep-sdk/testing";
import { CommandedPaddle, Stack, useCommandControl } from "@ksp-gonogo/ui-kit";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useEffect, useState } from "react";
import { withGonogoFrame } from "../../frame";

function Column({ children }: { children: ReactNode }) {
  return <div style={{ width: 420 }}>{children}</div>;
}

/**
 * A stand-in for `useCommand("vessel.control.setRcs")`: each send is held for
 * the delay it reports, then confirmed and handed to `onSent`.
 */
function useRcsCommand(
  delaySeconds: number,
  onSent: (on: boolean) => void,
  refused: boolean,
) {
  const [fake] = useState(() => {
    const f = createFakeCommand<{ enabled: boolean }>({ answer: "hold" });
    f.patch({
      tags: railTagsForCommand("vessel.control.setRcs"),
      effectiveDelaySeconds: delaySeconds,
      ...(refused
        ? {
            gate: {
              blocked: true,
              undetermined: false,
              command: "vessel.control.setRcs",
              errorCode: CommandErrorCode.ModeUnavailable,
            },
          }
        : {}),
    });
    return f;
  });
  useEffect(() => {
    let answered = 0;
    const timer = setInterval(() => {
      const next = fake.sent[answered];
      if (next === undefined) return;
      answered += 1;
      setTimeout(() => {
        fake.confirm();
        if (next.args !== undefined) onSent(next.args.enabled);
      }, delaySeconds * 1000);
    }, 100);
    return () => clearInterval(timer);
  }, [fake, delaySeconds, onSent]);
  return fake.handle;
}

function Rcs({
  initial,
  delaySeconds = 2,
  unavailable,
  tone,
  refused = false,
}: {
  initial: boolean | null;
  delaySeconds?: number;
  unavailable?: string;
  tone?: "go" | "nogo" | "warn";
  refused?: boolean;
}) {
  const [state, setState] = useState<boolean | null>(initial);
  const h = useRcsCommand(delaySeconds, setState, refused);
  const control = useCommandControl({
    command: h.with(undefined, { label: "Toggle RCS" }),
    toggle: {
      state,
      name: "RCS",
      word: (shown) => (shown === true ? "ON" : shown === false ? "OFF" : "-"),
      words: ["ON", "OFF"],
      args: (base) =>
        typeof base === "boolean" ? { enabled: !base } : undefined,
      unavailable,
    },
  });
  return (
    <CommandedPaddle
      control={control}
      on={h.with({ enabled: true }, { label: "Toggle RCS" })}
      off={h.with({ enabled: false }, { label: "Toggle RCS" })}
      tone={tone}
      tip={control.isBlocked ? (control.refusalText ?? undefined) : undefined}
      aria-label="Toggle RCS"
    />
  );
}

const meta = {
  title: "ui-kit/CommandedPaddle",
  component: CommandedPaddle,
  decorators: [
    (Story) => (
      <Column>
        <Story />
      </Column>
    ),
    withGonogoFrame,
  ],
} satisfies Meta<typeof CommandedPaddle>;

export default meta;
type Story = Omit<StoryObj<typeof meta>, "args">;

/** RCS on a craft 2 s away: pressing "OFF" holds the press until the craft's state changes. */
export const Interactive: Story = {
  render: () => <Rcs initial={true} />,
};

/** The default "ON" tone beside the go, nogo and warn tones. */
export const Tones: Story = {
  render: () => (
    <Stack gap="related">
      <Rcs initial={true} />
      <Rcs initial={true} tone="go" />
      <Rcs initial={true} tone="nogo" />
      <Rcs initial={true} tone="warn" />
    </Stack>
  ),
};

/** The craft's state is not known yet: neither side is lit. */
export const NotKnown: Story = {
  render: () => <Rcs initial={null} />,
};

/** The game has said it will refuse the command: the refusal is the paddle's tip, as a widget shows it. */
export const Refused: Story = {
  render: () => <Rcs initial={false} refused />,
};
