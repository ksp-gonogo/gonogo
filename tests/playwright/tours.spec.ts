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

for (const view of VIEWS) {
  test(`the dashboard tour, ${view.name}`, async ({ browser }) => {
    const page = await openInFlight(browser, view);

    await onStep(page, "Your dashboard", "1 of 7");
    await expect(card(page)).toBeFocused();
    await expectStill(card(page));
    const notice = await target(page, "empty-notice").boundingBox();
    const box = await card(page).boundingBox();
    expect(box?.y).toBeGreaterThan((notice?.y ?? 0) + (notice?.height ?? 0));
    await press(page, "Next");

    await onStep(page, "Default layouts", "2 of 7", "empty-default-layouts");
    await target(page, "empty-default-layouts").click();

    await onStep(page, "Add a widget", "3 of 7", "menu");
    await target(page, "menu").click();
    await page.getByRole("button", { name: /^Add widget/ }).click();
    await page.getByPlaceholder(/Search widgets/).fill("vessel");
    await page.locator("#component-overlay-option-vessel-schematic").click();

    await onStep(
      page,
      "Move and resize",
      "4 of 7",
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

    await onStep(page, "Widget settings", "5 of 7", "widget-gear");
    await press(page, "Next");
    await onStep(page, "GO/NO-GO", "6 of 7", "poll-settings");
    if (!view.phone) {
      const station = await joinedStation(browser, page);
      await onStep(page, "GO/NO-GO", "6 of 7", "poll");
      await station.context().close();
    }
    await press(page, "Next");
    await onStep(page, "Add a station", "7 of 7", "menu");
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
    const dashboard = dashboardOf([
      { componentId: "landing-status", size: { w: 14, h: 14 } },
    ]);
    const page = await open(browser, view, {
      "gonogo:dashboard:main": dashboard,
      "gonogo:dashboard:main:Editor": dashboard,
    });

    const plan = page.getByRole("button", { name: "Plan", exact: true });
    await expect(plan).toBeVisible({ timeout: 30_000 });
    await expect(card(page)).toHaveCount(0);
    await plan.click();
    await onStep(page, "Planning", "1 of 6", "pane");
    await press(page, "Next");

    if (view.phone) {
      await onStep(page, "Flight Plan", "2 of 6", "pane-raise");
      await target(page, "pane-raise").click();
    }
    await onStep(page, "Flight Plan", "2 of 6", "new-plan");
    await target(page, "new-plan").click();

    await onStep(page, "Add a step", "3 of 6", "add-step");
    const add = target(page, "add-step");
    await add.getByRole("button", { name: /Add step/ }).click();
    await add
      .getByRole("button", { name: /Reach orbit/ })
      .first()
      .click();

    await onStep(page, "Read the prediction", "4 of 6", "plan-step");
    await press(page, "Next");
    await expect(page.locator('[data-tour="step-dv"]')).toBeVisible({
      timeout: 90_000,
    });
    await onStep(page, "Δv left", "5 of 6", "step-dv");
    await press(page, "Next");
    await onStep(page, "Timeline", "6 of 6", "timeline");
    await target(page, "timeline").getByRole("slider").first().press("End");

    await card(page).press("Escape");
    await expect(card(page)).toHaveCount(0);
    await page.context().close();
  });
}

test("the tours for someone who adds a widget first and has not opened Planning", async ({
  browser,
}) => {
  const page = await openInFlight(browser, VIEWS[0]);
  await onStep(page, "Your dashboard", "1 of 7");
  await press(page, "Next");
  await onStep(page, "Default layouts", "2 of 7", "empty-default-layouts");
  await press(page, "Next");
  await onStep(page, "Add a widget", "3 of 7", "empty-add-widget");
  await target(page, "empty-add-widget").click();
  await page.getByPlaceholder(/Search widgets/).fill("vessel");
  await page.locator("#component-overlay-option-vessel-schematic").click();
  await onStep(page, "Move and resize", "4 of 7", "widget-bar");
  await press(page, "Leave tour");
  await expect(card(page)).toHaveCount(0);

  await page
    .getByRole("button", { name: "Help and keyboard shortcuts" })
    .click();
  await page.getByRole("button", { name: "Planning tour" }).click();
  await onStep(page, "Planning", "1 of 6", "plan-flight");
  await page.context().close();
});
