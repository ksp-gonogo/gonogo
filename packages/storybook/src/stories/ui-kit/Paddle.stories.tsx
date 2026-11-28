import { Paddle, type PaddleOption, Stack } from "@ksp-gonogo/ui-kit";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useState } from "react";
import { withGonogoFrame } from "../../frame";

function Column({ children }: { children: ReactNode }) {
  return <div style={{ width: 420 }}>{children}</div>;
}

type Fire = "advisory" | "armed";

const FIRE: readonly [PaddleOption<Fire>, PaddleOption<Fire>] = [
  { value: "advisory", label: "Advisory" },
  { value: "armed", label: "Armed", tone: "nogo" },
];

function Controlled({
  options,
  initial,
  disabledReason,
}: {
  options: readonly [PaddleOption<string>, PaddleOption<string>];
  initial: string;
  disabledReason?: string;
}) {
  const [value, setValue] = useState(initial);
  return (
    <Paddle
      options={options}
      value={value}
      onChange={setValue}
      aria-label="Fires"
      disabledReason={disabledReason}
    />
  );
}

const meta = {
  title: "ui-kit/Paddle",
  component: Paddle,
  decorators: [
    (Story) => (
      <Column>
        <Story />
      </Column>
    ),
    withGonogoFrame,
  ],
  args: {
    options: FIRE,
    value: "advisory",
    onChange: () => {},
    "aria-label": "Fires",
  },
} satisfies Meta<typeof Paddle<Fire>>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The Action group step's Fires choice: pressing the other side moves the fill to it. */
export const Interactive: Story = {
  render: () => <Controlled options={FIRE} initial="armed" />,
};

/** Every tone as the chosen side, each against the same track. */
export const Tones: Story = {
  render: () => (
    <Stack gap="related">
      {(
        ["neutral", "info", "go", "caution", "warn", "nogo", "offline"] as const
      ).map((tone) => (
        <Controlled
          key={tone}
          options={[
            { value: "on", label: tone.toUpperCase(), tone },
            { value: "off", label: "OFF" },
          ]}
          initial="on"
        />
      ))}
    </Stack>
  ),
};

/** A paddle that cannot be moved now: dimmed, with the reason as its tip. */
export const Disabled: Story = {
  render: () => (
    <Controlled
      options={FIRE}
      initial="advisory"
      disabledReason="Step 3 ends when Done is pressed, which the craft cannot see"
    />
  ),
};
