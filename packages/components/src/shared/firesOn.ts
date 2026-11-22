/** The two places an alarm, or an Action group step, is judged. */
export type FiresOn = "command" | "scet";

/** The words under the "Fires on" choice, for whichever of the two is chosen. One source for the alarms editor and the Flight Plan's Action group dialog. */
export const FIRES_ON_HINT: Readonly<Record<FiresOn, string>> = {
  command: "Received locally, or as the active vessel receives telemetry.",
  scet: "At the craft, the moment its own state meets the condition.",
};
