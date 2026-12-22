/**
 * Two screens in Planning show the one prediction the main screen flies, and
 * an edit to the plan made on either screen reaches the other. The recording
 * is the vehicle editor, and the replay server answers the path, body and
 * terrain commands the prediction asks the game with the same stand-in the
 * unit tests fly with.
 */
import { expect, type Page, test } from "@playwright/test";
import {
  bootMissionControl,
  type MissionControl,
  readWidget,
} from "./mission-control";

const FIXTURE = "tests/fixtures/wire/editor-planning.jsonl";
const SAVE = "e2e-save";
/** The craft the editor recording has open, which keys the plan applied to it. */
const CRAFT = "craft:VAB/Splashdown Splash";
const LANDING = "landing-status";
const PLAN = {
  id: "plan-1",
  name: "Ascent",
  reserve: 0,
  save: SAVE,
  steps: [
    {
      id: "launch-1",
      kind: "launch",
      inputs: {
        heading: { magnitude: 180, unit: "°" },
        clearAltitude: { magnitude: 5000, unit: "m" },
      },
    },
  ],
};

const boot = (browser: Parameters<typeof bootMissionControl>[0]) =>
  bootMissionControl(browser, {
    fixture: FIXTURE,
    widgets: [{ componentId: LANDING, size: { w: 14, h: 14 } }],
    stations: 1,
    startMs: 200,
    mainStorage: {
      "gonogo.flightPlans": JSON.stringify([PLAN]),
      "gonogo.flightPlans.applied": JSON.stringify({
        [`${SAVE}/${CRAFT}`]: PLAN.id,
      }),
    },
  });

/** The figures the Landing Status widget draws, as one line, or nothing while it has none. */
async function predicted(page: Page): Promise<string> {
  const { figures } = await readWidget(page, LANDING);
  return figures.map((f) => f.text).join(" | ");
}

/** Resolves with the prediction once the main screen shows one. */
async function mainPrediction(main: Page): Promise<string> {
  await expect
    .poll(() => predicted(main), {
      message: "the main screen shows a predicted landing",
      timeout: 90_000,
    })
    .toContain("°");
  return predicted(main);
}

async function setHeading(page: Page, degrees: number): Promise<void> {
  await page
    .getByRole("button", { name: "Edit Launch" })
    .click({ force: true });
  const dialog = page.getByRole("dialog", { name: "Launch" });
  await dialog
    .getByRole("spinbutton", { name: "Heading" })
    .fill(String(degrees));
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
}

/** Looks in a row at which a prediction and the commands the game was asked for it must be unchanged. */
const STEADY_LOOKS = 10;

/**
 * How many predictions the main screen has flown whole. Its log gains one
 * line as a prediction's passes end, naming each pass flown. The runs of this
 * recording come down on ground above sea level, so a whole prediction ends
 * with a ground pass, flown after the ground has been asked for, and a
 * prediction given up for a newer one names none.
 */
const whole = (mc: MissionControl): number =>
  mc.mainSaid.filter((line) => /prediction passes .* ground=/.test(line))
    .length;

/**
 * Resolves once the main screen has flown more than `past` predictions whole
 * and every screen shows one prediction that has stopped changing, along with
 * the commands the game was asked for it. The first figures show when the
 * main run has flown, with the other runs still to fly and the ground still
 * to ask for, so figures that hold still do not say a prediction is whole.
 */
async function settled(mc: MissionControl, past = 0): Promise<void> {
  await expect
    .poll(() => whole(mc), {
      message: "the main screen has flown the prediction whole",
      timeout: 180_000,
    })
    .toBeGreaterThan(past);
  let previous = "";
  let steady = 0;
  await expect
    .poll(
      async () => {
        const shown = await Promise.all(
          mc.screens.map((s) => predicted(s.page)),
        );
        const now = JSON.stringify([(await mc.replay.state()).answered, shown]);
        steady =
          now === previous && shown.every((p) => p === shown[0])
            ? steady + 1
            : 0;
        previous = now;
        return steady;
      },
      {
        message: "the prediction has stopped changing",
        intervals: [1_000],
        timeout: 90_000,
      },
    )
    .toBeGreaterThanOrEqual(STEADY_LOOKS);
}

/**
 * Resolves with the prediction every screen shows once they agree on one that
 * is not `before`. A screen reads the host's latest run, so a screen that
 * agrees later than another is caught up, not wrong.
 */
async function agree(pages: Page[], before?: string): Promise<string> {
  let agreed = "";
  await expect
    .poll(
      async () => {
        const shown = await Promise.all(pages.map(predicted));
        agreed =
          shown[0] !== "" &&
          shown.every((p) => p === shown[0]) &&
          shown[0] !== before
            ? shown[0]
            : "";
        return agreed;
      },
      { message: "every screen shows one prediction", timeout: 90_000 },
    )
    .not.toBe("");
  return agreed;
}

test("two screens in Planning share one prediction and see each other's edits", async ({
  browser,
}) => {
  test.setTimeout(480_000);
  const mc = await boot(browser);
  const { main } = mc;
  const [station] = mc.stations;

  await mainPrediction(main);
  await settled(mc);
  const first = await agree([main, station]);

  const flown = whole(mc);
  await setHeading(station, 120);
  const fromStation = await agree([main, station], first);
  await settled(mc, flown);

  await setHeading(main, 150);
  await agree([station, main], fromStation);

  await mc.close();
});

test("a station that joins after the prediction ran shows it without a new run", async ({
  browser,
}) => {
  test.setTimeout(300_000);
  const mc = await boot(browser);
  await mainPrediction(mc.main);
  await settled(mc);
  await agree([mc.main, mc.stations[0]]);
  const asked = (await mc.replay.state()).answered;

  const late = await mc.addStation();
  await agree([mc.main, late]);
  expect((await mc.replay.state()).answered).toEqual(asked);

  await mc.close();
});
