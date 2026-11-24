import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { biomeIndexAt, decodeBiomeMap } from "./biomeMap";

/*
 * The port against the game's own answers. A rig run captures each body's
 * published map (scripts/rig/biome-capture.mjs) and the real GetAtt result at
 * many points (the dev tool's biome dump); this reads both from the folders
 * named by BIOME_CAPTURE_DIR and BIOME_POINTS_DIR, and demands every point
 * agree. Skipped where the folders are not given.
 */
const captured = process.env.BIOME_CAPTURE_DIR;
const points = process.env.BIOME_POINTS_DIR;

describe.skipIf(!captured || !points)(
  "the port against the real GetAtt",
  () => {
    const bodies = captured
      ? readdirSync(captured)
          .filter((f) => f.endsWith(".header.json"))
          .map((f) => f.replace(".header.json", ""))
      : [];

    it.each(
      bodies,
    )("%s: every recorded point gives the game's biome", (body) => {
      const read = (kind: string) =>
        new Uint8Array(readFileSync(join(captured ?? "", `${body}.${kind}`)));
      const map = decodeBiomeMap([
        read("header.json"),
        read("palette.bin"),
        read("runs.bin"),
      ]);
      expect(map).not.toBeNull();
      const file = join(points ?? "", `biome-points-${body}.tsv`);
      expect(existsSync(file)).toBe(true);
      const rows = readFileSync(file, "utf8").trim().split("\\n").slice(1);
      const bad: string[] = [];
      for (const row of rows) {
        const [lat, lon, index, name] = row.split("\\t");
        if (!map) break;
        const got = biomeIndexAt(map, Number(lat), Number(lon));
        if (got !== Number(index) && bad.length < 10)
          bad.push(
            `${lat},${lon}: game ${index} ${name}, port ${got} ${map.attributes[got]?.name}`,
          );
      }
      expect({ points: rows.length, mismatches: bad }).toEqual({
        points: rows.length,
        mismatches: [],
      });
    });
  },
);
