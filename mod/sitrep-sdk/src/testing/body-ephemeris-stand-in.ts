import {
  BODY_EPHEMERIS,
  type BodyEphemeris,
  ephemerisGrid,
} from "../spine/body-ephemeris";
import { elementsOf } from "../spine/catalogue-elements";
import { solve } from "../spine/kepler";

/**
 * Installs a stand-in for the propagation provider as the body ephemeris's
 * source, answering each demand at once with the conic of the body's catalogue
 * elements, as the stock provider would, and returns the call that removes it.
 * Useful for rendering anything that places bodies in a test with no game to
 * ask. A body with no closed elements is refused.
 *
 * @category Stream fixture
 */
export function installBodyEphemerisStandIn(): () => void {
  return standInFor(BODY_EPHEMERIS);
}

/** {@link installBodyEphemerisStandIn} for a table of the caller's own. */
export function standInFor(ephemeris: BodyEphemeris): () => void {
  ephemeris.clear();
  const release = ephemeris.setSource({
    answersInline: true,
    ask(demands) {
      for (const demand of demands) {
        const { body, parent, ut } = demand;
        const uts = ephemerisGrid(body, parent, ut);
        const elements = elementsOf(body, parent);
        if (elements === null || !(elements.ecc >= 0 && elements.ecc < 1)) {
          ephemeris.refuse(
            demand,
            uts,
            "The stand-in has no closed orbit for this body.",
            null,
          );
          continue;
        }
        ephemeris.answer(
          demand,
          uts,
          uts.map((at) => solve(elements, at)),
        );
      }
    },
  });
  return () => {
    release();
    ephemeris.clear();
  };
}
