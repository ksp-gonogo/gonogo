import {
  bindCommand,
  bindValue,
  railTagsForCommand,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type CommandButtonHandle,
  CommandedPaddle,
  Stack,
  useCommandControl,
} from "@ksp-gonogo/ui-kit";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useState } from "react";
import { withGonogoFrame } from "../../frame";

function Column({ children }: { children: ReactNode }) {
  return <div style={{ width: 420 }}>{children}</div>;
}

/** A stand-in for `useCommand("vessel.control.setRcs")` that answers after the delay it reports. */
function stubHandle(
  delaySeconds: number,
  onSent: (enabled: boolean) => void,
): CommandButtonHandle {
  const self: CommandButtonHandle = {
    dangerouslySendWithoutInput: (args) => {
      const enabled = (args as { enabled?: boolean } | undefined)?.enabled;
      return new Promise((resolve) =>
        setTimeout(() => {
          if (typeof enabled === "boolean") onSent(enabled);
          resolve({ success: true });
        }, delaySeconds * 1000),
      );
    },
    inFlight: [],
    tags: railTagsForCommand("vessel.control.setRcs"),
    effectiveDelaySeconds: delaySeconds,
    with(args, options) {
      return bindCommand(this, args, options);
    },
    toArgs(toArgs, options) {
      return bindValue(this, toArgs, options);
    },
  };
  return self;
}

function Rcs({
  initial,
  delaySeconds = 2,
  unavailable,
  tone,
}: {
  initial: boolean | null;
  delaySeconds?: number;
  unavailable?: string;
  tone?: "go" | "nogo" | "warn";
}) {
  const [state, setState] = useState<boolean | null>(initial);
  const [h] = useState(() => stubHandle(delaySeconds, setState));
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

/** RCS on a craft 2 s away: pressing OFF holds the press until the craft's state changes. */
export const Interactive: Story = {
  render: () => <Rcs initial={true} />,
};

/** The default ON tone beside the go, nogo and warn tones. */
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
