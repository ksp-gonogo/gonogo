import { describe, expect, it } from "vitest";
import { getWidget } from "../../scripts/widgets";
import { snapshotWidgetMode } from "../test/widgetDomSnapshot";
import highSpeed from "./__fixtures__/descending-too-fast-to-stop.json";
import finalApproach from "./__fixtures__/final-approach-mun.json";
import onWheels from "./__fixtures__/kerbin-landing-on-wheels.json";
import powered from "./__fixtures__/kerbin-powered-descent.json";
import reentry from "./__fixtures__/kerbin-reentry-atmospheric.json";
import landed from "./__fixtures__/landed-mun.json";
import preBurn from "./__fixtures__/pre-burn-cruise.json";
import splashed from "./__fixtures__/splashed-ocean.json";
import suicideBurn from "./__fixtures__/suicide-burn-approaching.json";
import { LandingStatusComponent } from "./index";

/** DOM snapshots off the stream pipeline, driven by each fixture's own `_stream` block, including the `vessel.landing` predicted-site payload. */

const FIXTURES: Record<string, Record<string, unknown>> = {
  "pre-burn-cruise": preBurn,
  "suicide-burn-approaching": suicideBurn,
  "final-approach-mun": finalApproach,
  "landed-mun": landed,
  "splashed-ocean": splashed,
  "kerbin-reentry-atmospheric": reentry,
  "kerbin-powered-descent": powered,
  "kerbin-landing-on-wheels": onWheels,
  "descending-too-fast-to-stop": highSpeed,
};

const config = getWidget("landing-status/descent-gif");
if (!config)
  throw new Error("landing-status/descent-gif missing from widgets.ts");

describe("LandingStatus DOM snapshots", () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    for (const mode of config.modes) {
      it(`${name} @ ${mode.name}`, async () => {
        const html = await snapshotWidgetMode({
          Widget: LandingStatusComponent,
          fixture,
          mode,
        });
        expect(html).toMatchSnapshot();
      });
    }
  }
});
