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
        [`${SAVE}/editor`]: PLAN.id,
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
      timeout: 60_000,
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
const STEADY_LOOKS = 4;

/** Resolves once every screen shows one prediction that has stopped changing, along with the commands the game was asked for it. */
async function settled(mc: MissionControl): Promise<void> {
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
        timeout: 60_000,
      },
    )
    .toBeGreaterThanOrEqual(STEADY_LOOKS);
}

/** Resolves once every screen shows the same prediction, and it is not `before`. */
async function settleOnNew(pages: Page[], before: string): Promise<string> {
  await expect
    .poll(
      async () => {
        const shown = await Promise.all(pages.map(predicted));
        return shown.every((s) => s === shown[0]) && shown[0] !== before
          ? shown[0]
          : "";
      },
      {
        message: "every screen settles on the new prediction",
        timeout: 60_000,
      },
    )
    .not.toBe("");
  return predicted(pages[0]);
}

test("two screens in Planning share one prediction and see each other's edits", async ({
  browser,
}) => {
  const mc = await boot(browser);
  const { main } = mc;
  const [station] = mc.stations;

  const first = await mainPrediction(main);
  await expect
    .poll(() => predicted(station), {
      message: "the station shows the prediction the main screen flies",
      timeout: 60_000,
    })
    .toBe(first);

  await setHeading(station, 120);
  const fromStation = await settleOnNew([main, station], first);

  await setHeading(main, 150);
  await settleOnNew([station, main], fromStation);

  await mc.close();
});

test("a station that joins after the prediction ran shows it without a new run", async ({
  browser,
}) => {
  const mc = await boot(browser);
  await mainPrediction(mc.main);
  await settled(mc);
  const shown = await predicted(mc.main);
  await expect
    .poll(() => predicted(mc.stations[0]), { timeout: 60_000 })
    .toBe(shown);
  const asked = (await mc.replay.state()).answered;

  const late = await mc.addStation();
  await expect
    .poll(() => predicted(late), {
      message: "the late station shows the prediction already flown",
      timeout: 60_000,
    })
    .toBe(shown);
  expect((await mc.replay.state()).answered).toEqual(asked);

  await mc.close();
});
