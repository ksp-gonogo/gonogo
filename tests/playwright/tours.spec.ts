/**
 * Both guided tours walked as an operator meets them: each starts by itself on
 * a screen that has never shown it, and every step points at a real control
 * that can be pressed with the card up. Walked on a desktop window and at
 * phone width, where the steps point at other controls.
 */
import { readFile, writeFile } from "node:fs/promises";
import {
  type Browser,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { PORTS } from "../../playwright.config";
import { getHostPeerId, joinAs, seedContext } from "./helpers";
import { dashboardOf, postReplay } from "./mission-control";
import { drawnMarks } from "./resize-marks";

/* The suite's own storage says both tours have been seen. */
test.use({ storageState: { cookies: [], origins: [] } });

const VIEWS = [
  { name: "wide", phone: false, size: { width: 1440, height: 900 } },
  { name: "phone", phone: true, size: { width: 390, height: 844 } },
];

const card = (page: Page) => page.locator("[data-tour-card]");
const press = (page: Page, name: string) =>
  card(page).getByRole("button", { name, exact: true }).click();
const target = (page: Page, id: string) =>
  page.locator(`[data-tour="${id}"]`).filter({ visible: true }).first();

async function open(
  browser: Browser,
  view: (typeof VIEWS)[number],
  storage: Record<string, string> = {},
): Promise<Page> {
  const context = await browser.newContext({
    viewport: view.size,
    hasTouch: view.phone,
    reducedMotion: "no-preference",
  });
  await context.addInitScript(
    (entries) => {
      for (const [key, value] of Object.entries(entries))
        if (localStorage.getItem(key) === null)
          localStorage.setItem(key, value);
    },
    {
      "gonogo.datasource.sitrep": JSON.stringify({ port: PORTS.wireReplay }),
      "gonogo.uplinkHubWizard.firstRunSeen": "1",
      ...storage,
    },
  );
  const page = await context.newPage();
  await page.goto("/?uplinkLoaderIds=");
  return page;
}

/** The card shows this step, on screen, and points at one of `ids`, which is on screen too. */
async function onStep(
  page: Page,
  title: string,
  count: string,
  ...ids: string[]
): Promise<void> {
  const step = card(page);
  await expect(step).toHaveAccessibleName(title, { timeout: 30_000 });
  await expect(step).toHaveRole("region");
  await expect(step).toContainText(count);
  await expect(step).toBeInViewport({ ratio: 1 });
  const pointed = page.locator("[data-tour-now]");
  if (ids.length === 0) {
    await expect(pointed).toHaveCount(0);
    return;
  }
  await expect(pointed).toHaveCount(1);
  await expect(pointed).toHaveAttribute(
    "data-tour",
    new RegExp(`^(${ids.join("|")})$`),
  );
  await expect(pointed).toBeInViewport();
}

/** Nothing about the card or the control it points at moves by itself, whatever the operator's motion setting. */
async function expectStill(shown: Locator): Promise<void> {
  const moving = await shown.evaluate((el) =>
    el
      .getAnimations({ subtree: true })
      .map((a) => (a as CSSAnimation).animationName ?? "transition"),
  );
  expect(moving).toEqual([]);
}

async function openInFlight(
  browser: Browser,
  view: (typeof VIEWS)[number],
): Promise<Page> {
  await postReplay("/replay/load", {
    fixture: "tests/fixtures/wire/pad-craft-loading.jsonl",
  });
  await postReplay("/replay/advance", { toMs: 14_000 });
  return open(browser, view);
}

/** A station joined to this screen, which puts its vote in the poll. */
async function joinedStation(browser: Browser, main: Page): Promise<Page> {
  const code = await getHostPeerId(main);
  const context = await browser.newContext();
  await seedContext(context, "gonogo:dashboard:station", dashboardOf([]));
  const page = await context.newPage();
  await joinAs(page, code, "station");
  await page.goto(`/join?${code}&uplinkLoaderIds=`);
  return page;
}

/** The editor recording was made in Planning; this writes a copy with the game live, so the walk opens Planning itself. */
async function editorBeforePlanning(path: string): Promise<string> {
  const lines = (
    await readFile("tests/fixtures/wire/editor-planning.jsonl", "utf8")
  ).split("\n");
  const live = lines.map((line) => {
    if (!line.includes('"type":"stream-data","topic":"mode.state"'))
      return line;
    const sent = JSON.parse(line);
    Object.assign(sent.f.payload, {
      mode: "live",
      name: "Live",
      answers: "nothing",
      modelled: false,
    });
    return JSON.stringify(sent);
  });
  await writeFile(path, live.join("\n"));
  return path;
}

/** When a recording from `withFires` fires its first alarm; each one after it is a millisecond later. */
const FLIGHT_FIRES_AT = 14_000;
const EDITOR_FIRES_AT = 400;
const FIRES = 8;

/**
 * Writes a copy of a recording in which the game fires alarms another screen
 * set, one for each millisecond past `atMs`, so a spec fires one when it wants.
 */
async function withFires(
  path: string,
  fixture: string,
  atMs: number,
): Promise<string> {
  const lines = (await readFile(fixture, "utf8")).trimEnd().split("\n");
  const from: number = JSON.parse(lines[0]).t + atMs;
  const topic = "alarm.scet.fired";
  const meta = {
    source: "system",
    validAt: 0,
    deliveredAt: 0,
    vantage: "meta",
    quality: 0,
    active: true,
    staleness: 0,
    timelineEpoch: 1,
  };
  for (const line of lines) {
    const { t, f } = JSON.parse(line);
    if (t > from || !f.meta) continue;
    meta.deliveredAt = Math.max(meta.deliveredAt, f.meta.deliveredAt);
    meta.timelineEpoch = f.meta.timelineEpoch;
  }
  meta.validAt = meta.deliveredAt;
  const sent = [
    {
      t: from,
      f: {
        type: "event",
        topic,
        name: "subscribed",
        meta: { ...meta, seq: 1 },
      },
    },
    ...Array.from({ length: FIRES }, (_, n) => ({
      t: from + n + 1,
      f: {
        type: "stream-data",
        topic,
        payload: {
          id: `e2e-alarm-${n + 1}`,
          firedAtUt: meta.deliveredAt,
          vantage: "",
          actionsWithheld: false,
        },
        meta: { ...meta, seq: n + 2 },
      },
    })),
  ];
  await writeFile(
    path,
    [...lines, ...sent.map((row) => JSON.stringify(row))].join("\n"),
  );
  return path;
}

const acknowledge = (page: Page) =>
  page.getByRole("button", { name: "Acknowledge", exact: true });

/** A fired alarm can be answered where it is: the middle of its button is the button, and the tour's card is off the whole banner. */
async function expectAnswerable(page: Page): Promise<void> {
  const button = acknowledge(page);
  await expect(button).toBeVisible();
  await expect
    .poll(() =>
      button.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const top = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        const banner = el.closest('[role="alert"]')?.getBoundingClientRect();
        const shown = document
          .querySelector("[data-tour-card]")
          ?.getBoundingClientRect();
        return {
          pressed: top !== null && el.contains(top),
          covered:
            banner !== undefined &&
            shown !== undefined &&
            shown.left < banner.right &&
            shown.right > banner.left &&
            shown.top < banner.bottom &&
            shown.bottom > banner.top,
        };
      }),
    )
    .toEqual({ pressed: true, covered: false });
}

/*
 * How far a colour of the alarm's button may be from its own with no shade.
 * Rounding moves it by up to 3. With the shade over it, it is off by 77 or more.
 */
const SHADED = 30;

/** The most any one colour of any pixel differs between two pictures. */
const farthestApart = (page: Page, a: Buffer, b: Buffer): Promise<number> =>
  page.evaluate(
    async (pictures) => {
      const [one, two] = await Promise.all(
        pictures.map(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const context = canvas.getContext("2d");
          context?.drawImage(image, 0, 0);
          return context?.getImageData(0, 0, image.width, image.height).data;
        }),
      );
      if (!one || one.length !== two?.length) return 255;
      return one.reduce(
        (most, n, i) => Math.max(most, Math.abs(n - two[i])),
        0,
      );
    },
    [a.toString("base64"), b.toString("base64")],
  );

/** Fires an alarm, answers it with the tour still up, and finds the tour where it was. */
function fireAndAnswer(page: Page, firesAt: number) {
  let fired = 0;
  return async () => {
    const step = await card(page).locator("h2").textContent();
    fired += 1;
    await postReplay("/replay/advance", { toMs: firesAt + fired });
    await expectAnswerable(page);
    await acknowledge(page).click();
    await expect(acknowledge(page)).toHaveCount(0);
    await expect(card(page)).toHaveAccessibleName(step ?? "");
    await expect(card(page)).toBeInViewport({ ratio: 1 });
  };
}

async function requestTour(page: Page, name: string): Promise<void> {
  await page
    .getByRole("button", { name: "Help and keyboard shortcuts" })
    .click();
  await page.getByRole("button", { name }).click();
}

const LANDING = dashboardOf([
  { componentId: "landing-status", size: { w: 14, h: 14 } },
]);
const WITH_LANDING = {
  "gonogo:dashboard:main": LANDING,
  "gonogo:dashboard:main:Editor": LANDING,
  "gonogo:dashboard:main:Flight": LANDING,
};

/** Does what each Planning step says, from the first to the last. `atStep` runs at every step, once it is up. */
async function walkPlanning(
  page: Page,
  phone: boolean,
  atStep: () => Promise<void> = async () => {},
): Promise<void> {
  await onStep(page, "Planning", "1 of 6", "pane");
  await atStep();
  await press(page, "Next");

  if (phone) {
    await onStep(page, "Flight Plan", "2 of 6", "pane-raise");
    await target(page, "pane-raise").click();
  }
  await onStep(page, "Flight Plan", "2 of 6", "new-plan");
  await atStep();
  await target(page, "new-plan").click();

  await onStep(page, "Add a step", "3 of 6", "add-step");
  await atStep();
  const add = target(page, "add-step");
  await add.getByRole("button", { name: /Add step/ }).click();
  await add
    .getByRole("button", { name: /Reach orbit/ })
    .first()
    .click();

  await onStep(page, "Read the prediction", "4 of 6", "plan-step");
  await atStep();
  await press(page, "Next");
  await expect(page.locator('[data-tour="step-dv"]')).toBeVisible({
    timeout: 90_000,
  });
  await onStep(page, "Δv left", "5 of 6", "step-dv");
  await atStep();
  await press(page, "Next");
  await onStep(page, "Timeline", "6 of 6", "timeline");
  await atStep();
}

for (const view of VIEWS) {
  test(`the dashboard tour, ${view.name}`, async ({ browser }) => {
    const page = await openInFlight(browser, view);

    await onStep(page, "Your dashboard", "1 of 8");
    await expect(card(page)).toBeFocused();
    await expectStill(card(page));
    const notice = await target(page, "empty-notice").boundingBox();
    const box = await card(page).boundingBox();
    expect(box?.y).toBeGreaterThan((notice?.y ?? 0) + (notice?.height ?? 0));
    await press(page, "Next");

    await onStep(page, "Sharing logs (optional)", "2 of 8", "empty-analytics");
    const sharing = page.getByRole("checkbox", {
      name: "Send anonymous logs and errors",
    });
    await expect(sharing).not.toBeChecked();
    /* A press on its words, which the operator can reach with the card up. */
    await target(page, "empty-analytics").click();
    await expect(sharing).toBeChecked();
    await onStep(page, "Sharing logs (optional)", "2 of 8", "empty-analytics");
    await target(page, "empty-analytics").click();
    await expect(sharing).not.toBeChecked();
    await press(page, "Next");

    await onStep(page, "Default layouts", "3 of 8", "empty-default-layouts");
    await target(page, "empty-default-layouts").click();

    await onStep(page, "Add a widget", "4 of 8", "menu");
    await target(page, "menu").click();
    await page.getByRole("button", { name: /^Add widget/ }).click();
    await page.getByPlaceholder(/Search widgets/).fill("vessel");
    await page.locator("#component-overlay-option-vessel-schematic").click();

    await onStep(
      page,
      "Move and resize",
      "5 of 8",
      view.phone ? "widget-options" : "widget-bar",
    );
    const added = page
      .locator("[data-i]")
      .filter({ has: page.locator("[data-tour-now]") });
    await expect(added).toContainText(/Vessel Schematic/i);
    /* The marks step 4 tells the operator to drag, with the pointer over no tile; a phone's stacked widgets have none. */
    await page.mouse.move(1, 1);
    const addedId = (await added.getAttribute("data-i")) ?? "";
    await expect
      .poll(() => drawnMarks(page))
      .toEqual(view.phone ? {} : { [addedId]: 8 });
    await press(page, "Next");

    await onStep(page, "Widget settings", "6 of 8", "widget-gear");
    await press(page, "Next");
    await onStep(page, "GO/NO-GO", "7 of 8", "poll-settings");
    if (!view.phone) {
      const station = await joinedStation(browser, page);
      await onStep(page, "GO/NO-GO", "7 of 8", "poll");
      await station.context().close();
    }
    await press(page, "Next");
    await onStep(page, "Add a station", "8 of 8", "menu");
    await press(page, "Done");
    await expect(card(page)).toHaveCount(0);

    await page.reload();
    await expect(page.locator("[data-i]").first()).toBeVisible({
      timeout: 30_000,
    });
    /* Longer than a first tour takes to start. */
    await page.waitForTimeout(1500);
    await expect(card(page)).toHaveCount(0);
    await page.context().close();
  });

  test(`the Planning tour, ${view.name}`, async ({ browser }, testInfo) => {
    test.setTimeout(180_000);
    await postReplay("/replay/load", {
      fixture: await editorBeforePlanning(testInfo.outputPath("editor.jsonl")),
    });
    await postReplay("/replay/advance", { toMs: 400 });
    const page = await open(browser, view, WITH_LANDING);

    const plan = page.getByRole("button", { name: "Plan", exact: true });
    await expect(plan).toBeVisible({ timeout: 30_000 });
    await expect(card(page)).toHaveCount(0);
    await plan.click();
    await walkPlanning(page, view.phone);
    await target(page, "timeline").getByRole("slider").first().press("End");

    await card(page).press("Escape");
    await expect(card(page)).toHaveCount(0);
    await page.context().close();
  });
}

const DASHBOARD_STEPS = [
  "Your dashboard",
  "Sharing logs (optional)",
  "Default layouts",
  "Add a widget",
  "Move and resize",
  "Widget settings",
  "GO/NO-GO",
  "Add a station",
];

for (const view of VIEWS) {
  for (const first of [true, false]) {
    const when = first ? "up before" : "firing during";

    test(`an alarm ${when} the dashboard tour can be answered at every step, ${view.name}`, async ({
      browser,
    }, testInfo) => {
      test.setTimeout(180_000);
      await postReplay("/replay/load", {
        fixture: await withFires(
          testInfo.outputPath("flight.jsonl"),
          "tests/fixtures/wire/pad-craft-loading.jsonl",
          FLIGHT_FIRES_AT,
        ),
      });
      await postReplay("/replay/advance", {
        toMs: FLIGHT_FIRES_AT + (first ? 1 : 0),
      });
      const page = await open(browser, view, WITH_LANDING);
      await expect(target(page, "menu")).toBeVisible({ timeout: 30_000 });
      if (first) await expectAnswerable(page);
      await requestTour(page, "Dashboard tour");
      const answer = fireAndAnswer(page, FLIGHT_FIRES_AT);
      let lit: Buffer | undefined;
      for (const [n, title] of DASHBOARD_STEPS.entries()) {
        await expect(card(page)).toHaveAccessibleName(title);
        await expect(card(page)).toBeInViewport({ ratio: 1 });
        if (first) await expectAnswerable(page);
        else await answer();
        if (first) lit = await acknowledge(page).screenshot();
        await press(page, n === DASHBOARD_STEPS.length - 1 ? "Done" : "Next");
      }
      await expect(card(page)).toHaveCount(0);
      /* With no shade left it looks as it did through the tour, give or take rounding. */
      if (lit) {
        const unshaded = await acknowledge(page).screenshot();
        expect(await farthestApart(page, lit, unshaded)).toBeLessThan(SHADED);
      }
      await page.context().close();
    });

    test(`an alarm ${when} the Planning tour can be answered at every step, ${view.name}`, async ({
      browser,
    }, testInfo) => {
      test.setTimeout(180_000);
      await postReplay("/replay/load", {
        fixture: await withFires(
          testInfo.outputPath("editor-fires.jsonl"),
          await editorBeforePlanning(testInfo.outputPath("editor.jsonl")),
          EDITOR_FIRES_AT,
        ),
      });
      await postReplay("/replay/advance", {
        toMs: EDITOR_FIRES_AT + (first ? 1 : 0),
      });
      const page = await open(browser, view, WITH_LANDING);
      const plan = page.getByRole("button", { name: "Plan", exact: true });
      await expect(plan).toBeVisible({ timeout: 30_000 });
      if (first) await expectAnswerable(page);
      await plan.click();
      if (first) await requestTour(page, "Planning tour");
      await walkPlanning(
        page,
        view.phone,
        first
          ? () => expectAnswerable(page)
          : fireAndAnswer(page, EDITOR_FIRES_AT),
      );
      await page.context().close();
    });
  }
}

test("the tour steps aside for an alarm on a screen too small for both, and comes back", async ({
  browser,
}, testInfo) => {
  await postReplay("/replay/load", {
    fixture: await withFires(
      testInfo.outputPath("flight.jsonl"),
      "tests/fixtures/wire/pad-craft-loading.jsonl",
      FLIGHT_FIRES_AT,
    ),
  });
  await postReplay("/replay/advance", { toMs: FLIGHT_FIRES_AT });
  const [, phone] = VIEWS;
  const page = await open(browser, phone, WITH_LANDING);
  await expect(target(page, "menu")).toBeVisible({ timeout: 30_000 });
  await requestTour(page, "Dashboard tour");
  await press(page, "Next");
  await page.setViewportSize({ width: 390, height: 280 });
  await expect(card(page)).toBeInViewport({ ratio: 1 });

  await postReplay("/replay/advance", { toMs: FLIGHT_FIRES_AT + 1 });
  await expect(acknowledge(page)).toBeVisible();
  await expect(card(page)).toBeHidden();
  await page.keyboard.press("Escape");
  await acknowledge(page).click();
  await expect(card(page)).toHaveAccessibleName("Sharing logs (optional)");
  await expect(card(page)).toBeInViewport({ ratio: 1 });
  await page.context().close();
});

test("the tours for someone who adds a widget first and has not opened Planning", async ({
  browser,
}) => {
  const page = await openInFlight(browser, VIEWS[0]);
  await onStep(page, "Your dashboard", "1 of 8");
  await press(page, "Next");
  await onStep(page, "Sharing logs (optional)", "2 of 8", "empty-analytics");
  await press(page, "Next");
  await onStep(page, "Default layouts", "3 of 8", "empty-default-layouts");
  await press(page, "Next");
  await onStep(page, "Add a widget", "4 of 8", "empty-add-widget");
  await target(page, "empty-add-widget").click();
  await page.getByPlaceholder(/Search widgets/).fill("vessel");
  await page.locator("#component-overlay-option-vessel-schematic").click();
  await onStep(page, "Move and resize", "5 of 8", "widget-bar");
  await press(page, "Leave tour");
  await expect(card(page)).toHaveCount(0);

  await page
    .getByRole("button", { name: "Help and keyboard shortcuts" })
    .click();
  await page.getByRole("button", { name: "Planning tour" }).click();
  await onStep(page, "Planning", "1 of 6", "plan-flight");
  await page.context().close();
});
