export type KeyboardSystem = "windows-linux" | "macos";

/** macOS when the browser says it runs on a Mac, Windows and Linux for anything else. */
export function browserKeyboardSystem(): KeyboardSystem {
  const nav = globalThis.navigator as
    | (Navigator & { userAgentData?: { platform?: string } })
    | undefined;
  const platform = nav?.userAgentData?.platform || nav?.platform || "";
  return /mac/i.test(platform) ? "macos" : "windows-linux";
}

/** The modifier a chord with this letter takes on this keyboard: Cmd on a Mac, Ctrl elsewhere. */
export const modKeyName = (system: KeyboardSystem = browserKeyboardSystem()) =>
  system === "macos" ? "Cmd" : "Ctrl";
