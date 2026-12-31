import { isIP } from "node:net";

const HOST =
  /^(?:\[([0-9a-f:.]+)\]|([a-z0-9_-]+(?:\.[a-z0-9_-]+)*))(?::\d{1,5})?$/;

/**
 * Home networks give these endings to their computers and nobody can register
 * a public name under any of them, so one leaves this list if it is ever added
 * to the public root zone, which could happen to `.lan`, `.home` and
 * `.localdomain` because only the others are reserved for good.
 */
const PRIVATE_ENDINGS = [
  ".local",
  ".localhost",
  ".home.arpa",
  ".internal",
  ".lan",
  ".home",
  ".localdomain",
];

/** Whether a lower-case name is one only a private network can hand out: a single label, or one with a private ending. */
export function isPrivateName(name: string): boolean {
  return (
    !name.includes(".") ||
    PRIVATE_ENDINGS.some((ending) => name.endsWith(ending))
  );
}

/**
 * Whether a request's `Host` names this relay: an IP address, a name only
 * a private network can hand out (a single label such as `localhost` or a
 * computer's name, or one with a private ending), or the host of one of the operator's
 * `extraOrigins` at any port.
 *
 * Any other name may be a website's own, pointed at this computer after its
 * page loaded (a rebinding attack). The browser takes such a page's requests
 * for same-origin ones and sends no `Origin` with a `GET`, so `Host` is all
 * that tells them apart. No outside site can do that to an IP address or a
 * local name.
 *
 * A request with no `Host` at all did not come from a browser.
 */
export function isRelayHost(
  host: string | undefined,
  extraOrigins: ReadonlySet<string> = new Set(),
): boolean {
  if (host === undefined) return true;
  const match = HOST.exec(host.toLowerCase());
  if (!match) return false;
  const [, ipv6, name] = match;
  if (ipv6 !== undefined) return isIP(ipv6) === 6;
  if (name === undefined) return false;
  if (isIP(name) === 4 || isPrivateName(name)) return true;
  for (const origin of extraOrigins) {
    if (new URL(origin).hostname === name) return true;
  }
  return false;
}

/** How long before a refused address is named again, and how many are named in that time. */
const NAMED_AGAIN_MS = 10 * 60_000;
const MOST_NAMED = 8;
const LONGEST_SHOWN = 120;

/**
 * Says which address was refused and how to allow it, once per address in
 * each window and for the first few addresses only, so a page that keeps
 * asking cannot fill the log.
 */
export function createHostRefusalNotice(
  say: (message: string) => void,
): (host: string | undefined, now?: number) => void {
  const named = new Set<string>();
  let windowStart = 0;
  return (host = "", now = Date.now()) => {
    if (now - windowStart >= NAMED_AGAIN_MS) {
      named.clear();
      windowStart = now;
    }
    const shown = JSON.stringify(host.slice(0, LONGEST_SHOWN));
    if (named.has(shown) || named.size >= MOST_NAMED) return;
    named.add(shown);
    say(
      `refused a request sent to ${shown}, which is not a known address of this relay. If you open Gonogo's relay at that address, add it to RELAY_APP_ORIGINS, for example https://gonogo.example.com, and restart the relay`,
    );
  };
}
