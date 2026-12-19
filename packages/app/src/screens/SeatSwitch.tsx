import {
  Button,
  GroundStationIcon,
  IconButton,
  RocketIcon,
  useModal,
} from "@ksp-gonogo/ui-kit";
import { createContext, type ReactNode, useContext } from "react";
import styled from "styled-components";
import { peerHostService } from "../peer/PeerHostService";
import type { StartSeat } from "./seatChoice";

interface SeatSwitchValue {
  /** Where this screen sits now: a hosting screen's seat, or a joined station. */
  seat: StartSeat | "station";
  switchTo: (seat: StartSeat) => void;
}

const SeatSwitchContext = createContext<SeatSwitchValue | null>(null);

/** Gives a screen's seat switch to the `SeatSwitch` link below it. */
export function SeatSwitchProvider({
  seat,
  switchTo,
  children,
}: SeatSwitchValue & { children: ReactNode }) {
  return (
    <SeatSwitchContext.Provider value={{ seat, switchTo }}>
      {children}
    </SeatSwitchContext.Provider>
  );
}

function stationsLine(count: number): string {
  if (count === 0) return "No stations are connected.";
  return count === 1
    ? "1 station is connected."
    : `${count} stations are connected.`;
}

/**
 * A screen's link to its other seat. On the host it moves between mission
 * control and pilot, changing nothing about who hosts, so every joined screen
 * stays connected; leaving mission control leaves the game with no main
 * screen, so that way asks first and says how many stations are connected. A
 * joined station moves to the pilot seat at once. Renders nothing on a screen
 * with no seat to switch to.
 */
export function SeatSwitch() {
  const value = useContext(SeatSwitchContext);
  const { open, close } = useModal();
  if (!value) return null;
  const { seat, switchTo } = value;

  if (seat === "pilot") {
    return (
      <IconButton
        aria-label="Switch to mission control"
        onClick={() => switchTo("main")}
      >
        <GroundStationIcon />
      </IconButton>
    );
  }

  if (seat === "station") {
    return (
      <IconButton
        aria-label="Switch to pilot"
        onClick={() => switchTo("pilot")}
      >
        <RocketIcon />
      </IconButton>
    );
  }

  const confirm = () => {
    const stations = peerHostService.seatCounts().stations;
    const id = open(
      <Confirm>
        <p>This game will have no main screen. {stationsLine(stations)}</p>
        <Confirm__Actions>
          <Button variant="ghost" onClick={() => close(id)}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              close(id);
              switchTo("pilot");
            }}
          >
            Switch to pilot
          </Button>
        </Confirm__Actions>
      </Confirm>,
      { title: "Switch to pilot" },
    );
  };

  return (
    <IconButton aria-label="Switch to pilot" onClick={confirm}>
      <RocketIcon />
    </IconButton>
  );
}

const Confirm = styled.div`
  display: flex;
  flex-direction: column;
  gap: var(--gap-section);
  color: var(--color-text-primary);

  p {
    margin: 0;
    font-size: var(--font-size-prose);
    line-height: var(--line-height-prose);
  }
`;

const Confirm__Actions = styled.div`
  display: flex;
  justify-content: flex-end;
  gap: var(--gap-related);
`;
