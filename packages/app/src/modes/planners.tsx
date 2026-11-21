import {
  createContext,
  type ReactNode,
  useContext,
  useSyncExternalStore,
} from "react";
import type { PeerClientService } from "../peer/PeerClientService";
import type { PeerHostService } from "../peer/PeerHostService";

/**
 * How a screen tells the others it is planning by itself, and hears which of
 * them are. The hosting screen keeps the list and every station hears it from
 * the host.
 */
export interface PlannerLink {
  /** Says this screen is planning by itself under `name`, or `null` once it is not. */
  report(name: string | null): void;
  /** Every other screen planning by itself, by name. */
  others(): readonly string[];
  onChange(cb: () => void): () => void;
}

const NONE: readonly string[] = [];

/** The hosting screen's link: it keeps the list itself. */
export function hostPlannerLink(host: PeerHostService): PlannerLink {
  let cached: readonly string[] = NONE;
  let said = "";
  return {
    report: (name) => host.setHostPlanning(name),
    others: () => {
      const names = host
        .getPlanners()
        .filter((p) => p.id !== "host")
        .map((p) => p.name);
      const key = JSON.stringify(names);
      if (key !== said) {
        said = key;
        cached = names;
      }
      return cached;
    },
    onChange: (cb) => host.onPlannersChange(cb),
  };
}

/** A station's link: it tells the host, and hears the list from it. */
export function stationPlannerLink(client: PeerClientService): PlannerLink {
  let cached: readonly string[] = NONE;
  let said = "";
  return {
    report: (name) => client.setPlanning(name),
    others: () => {
      const names = client.getOtherPlanners();
      const key = JSON.stringify(names);
      if (key !== said) {
        said = key;
        cached = names;
      }
      return cached;
    },
    onChange: (cb) => client.onPlannersChange(cb),
  };
}

const PlannerLinkContext = createContext<PlannerLink | null>(null);

/** Gives the screen's planner link to everything below it. */
export function PlannerLinkProvider({
  link,
  children,
}: {
  link: PlannerLink | null;
  children: ReactNode;
}) {
  return (
    <PlannerLinkContext.Provider value={link}>
      {children}
    </PlannerLinkContext.Provider>
  );
}

/** The screen's planner link, or `null` on a screen with no peers. */
export function usePlannerLink(): PlannerLink | null {
  return useContext(PlannerLinkContext);
}

const noChange = () => () => {};
const nobody = () => NONE;

/** Every other screen planning by itself, by name. Empty on a screen with no peers. */
export function useOtherPlanners(): readonly string[] {
  const link = usePlannerLink();
  return useSyncExternalStore(
    link ? link.onChange : noChange,
    link ? link.others : nobody,
    link ? link.others : nobody,
  );
}
