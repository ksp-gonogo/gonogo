import type { ContactRelay } from "./commsContacts";
import type { TerrainSource } from "./planningRun";

/*
 * The catalog places a craft on the ground by latitude and longitude alone,
 * so its height is the ground's beneath it. The ground does not move, so each
 * place is asked once and kept for every prediction after.
 */
const placeKey = (body: string, latitude: number, longitude: number) =>
  JSON.stringify([body, latitude, longitude]);

/** A resting craft's place whose height is still to find: a latitude and longitude and no altitude. */
const unheight = (r: ContactRelay) =>
  r.surface?.latitude !== undefined &&
  r.surface.longitude !== undefined &&
  r.surface.altitude === undefined
    ? { latitude: r.surface.latitude, longitude: r.surface.longitude }
    : undefined;

/**
 * The height of the ground under each craft resting on a body, from `source`:
 * `ask` asks the places not yet asked, in one ask for each body, answering
 * true once heights it had not found before are in, and `placed`
 * gives the relays with each height found as its altitude. A place the source
 * gives no height for, or every place where there is no source, keeps no
 * altitude, so a link through that craft is not known.
 */
export function relayGround(source: TerrainSource | undefined): {
  ask: (relays: readonly ContactRelay[]) => Promise<boolean>;
  placed: (relays: readonly ContactRelay[]) => ContactRelay[];
} {
  const heights = new Map<string, number | null>();
  const asking = new Map<string, Promise<void>>();
  return {
    ask: async (relays) => {
      if (!source) return false;
      const wanted = new Map<
        string,
        { key: string; latitude: number; longitude: number }[]
      >();
      for (const r of relays) {
        const at = unheight(r);
        if (!at) continue;
        const key = placeKey(r.about, at.latitude, at.longitude);
        if (heights.has(key) || asking.has(key)) continue;
        const list = wanted.get(r.about) ?? [];
        if (!list.some((p) => p.key === key)) list.push({ key, ...at });
        wanted.set(r.about, list);
      }
      const sent = [...wanted].map(([body, places]) => {
        const answered = source
          .heights(
            body,
            places.map(({ latitude, longitude }) => ({ latitude, longitude })),
          )
          .catch(() => undefined)
          .then((answer) => {
            for (const [i, p] of places.entries()) {
              heights.set(p.key, answer?.[i] ?? null);
              asking.delete(p.key);
            }
          });
        for (const p of places) asking.set(p.key, answered);
        return answered;
      });
      if (sent.length === 0) return false;
      await Promise.all([
        ...sent,
        ...relays.flatMap((r) => {
          const at = unheight(r);
          const had = at
            ? asking.get(placeKey(r.about, at.latitude, at.longitude))
            : undefined;
          return had ? [had] : [];
        }),
      ]);
      return true;
    },
    placed: (relays) =>
      relays.map((r) => {
        const at = unheight(r);
        if (!at || !r.surface) return r;
        const height = heights.get(
          placeKey(r.about, at.latitude, at.longitude),
        );
        return height == null
          ? r
          : { ...r, surface: { ...r.surface, altitude: height } };
      }),
  };
}
