export const STATES = [
  "on",
  "off",
  "unknown",
  "sent",
  "refused",
  "lost",
  "blocked",
  "stream-down",
  "at-risk",
  "unavailable",
  "held-reading",
  "modelled",
  "held-command",
] as const;
export type PaddleState = (typeof STATES)[number];
export type Control = "button" | "paddle";
