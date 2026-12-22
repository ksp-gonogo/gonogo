import { bench, describe } from "vitest";
import { writtenPlaces } from "./writtenPlaces";

/*
 * Times writing a provider's places of the bodies for a prediction's key: 16
 * bodies at 2 048 places each, as the game answers them with each body's turn,
 * by its accurate answer and its analytic one,
 * as text with a digest of the text and as `writtenPlaces` writes them. Run
 * from the package with `pnpm exec vitest bench src/writtenPlaces.bench.ts`.
 */

const places = () =>
  Object.fromEntries(
    Array.from({ length: 16 }, (_, b) => [
      `Body ${b}`,
      Array.from({ length: 2_048 }, (_, i) => ({
        ut: 87_000.5 + i * 337.25,
        pos: [
          Math.sin(i * 0.01 + b) * 1.3599840256e10,
          Math.cos(i * 0.01 + b) * 1.3599840256e10,
          Math.sin(i * 0.003) * 4.2e7,
        ],
        vel: [
          Math.cos(i * 0.01 + b) * 9284.5,
          Math.sin(i * 0.01 + b) * 9284.5,
          0.123456789 * i,
        ],
        orientation: [0, Math.sin(i * 0.02), 0, Math.cos(i * 0.02)],
      })),
    ]),
  );

function asText(value: object) {
  const text = JSON.stringify(value);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b) ^ (b >>> 13);
  }
  return `places:${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`;
}

describe("writing the places of 16 bodies, both answers, for a prediction's key", () => {
  const accurate = places();
  const analytic = places();
  bench("as text", () => {
    asText(accurate);
    asText(analytic);
  });
  bench("writtenPlaces", () => {
    /* A copy of the outer object each time, since an answer is written once. */
    writtenPlaces({ ...accurate });
    writtenPlaces({ ...analytic });
  });
});
