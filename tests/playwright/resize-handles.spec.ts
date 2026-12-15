/**
 * No resize handle of the grid may sit over the centre of a control in the
 * layouts "Add default layouts" creates, since a click there would start a
 * resize and the control would not be pressed.
 */
import { expect, type Page, test } from "@playwright/test";
import { PORTS } from "../../playwright.config";

const CONTROLS = [
  "button",
  "a[href]",
  "input",
  "select",
  "textarea",
  "summary",
  '[role="button"]',
  '[role="switch"]',
  '[role="tab"]',
  '[role="slider"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[tabindex]:not([tabindex="-1"])',
].join(",");

/* Narrow enough that the 3-column tiles are barely wider than their buttons, the widths of a laptop and a Deck, and a desktop */
const WIDTHS = [1024, 1152, 1280, 1920];

/** Every control in a tile whose centre is under a resize handle, and how many controls were looked at. */
function covered(page: Page) {
  return page.evaluate((selector) => {
    const hits: string[] = [];
    let looked = 0;
    for (const tile of document.querySelectorAll(".react-grid-item")) {
      for (const control of tile.querySelectorAll(selector)) {
        const box = control.getBoundingClientRect();
        if (!box.width || !box.height) continue;
        looked++;
        const top = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2,
        );
        if (!top?.classList.contains("react-resizable-handle")) continue;
        const name =
          control.getAttribute("aria-label") || control.textContent || "";
        hits.push(
          `${tile.textContent?.slice(0, 30)}: ${control.tagName.toLowerCase()} "${name.trim()}" under ${top.className}`,
        );
      }
    }
    return { hits, looked };
  }, CONTROLS);
}

async function addDefaultLayouts(page: Page): Promise<string[]> {
  await page.addInitScript((port) => {
    localStorage.setItem("gonogo.datasource.sitrep", JSON.stringify({ port }));
    localStorage.setItem("gonogo.uplinkHubWizard.firstRunSeen", "1");
  }, PORTS.sitrepReplay);
  await page.goto("/");
  await page.getByRole("button", { name: "Add default layouts" }).click();
  await expect(page.locator(".react-grid-item").first()).toBeVisible();
  return page.evaluate(() =>
    JSON.parse(localStorage.getItem("gonogo.missionProfiles.main") ?? "[]").map(
      (profile: { id: string }) => profile.id,
    ),
  );
}

test("no resize handle covers a control in the default layouts", async ({
  page,
}) => {
  test.setTimeout(180_000);
  /* Tall, so that every tile is in the viewport: a point outside it cannot be hit-tested */
  await page.setViewportSize({ width: WIDTHS[0], height: 3200 });
  const layouts = await addDefaultLayouts(page);
  expect(layouts).toHaveLength(3);

  for (const id of layouts) {
    await page.evaluate((current) => {
      localStorage.setItem(
        "gonogo.missionProfiles.current.main",
        JSON.stringify(current),
      );
    }, id);
    await page.reload();
    await expect(page.locator(".react-grid-item").first()).toBeVisible();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 3200 });
      await expect(async () => {
        const { hits, looked } = await covered(page);
        expect(looked).toBeGreaterThan(10);
        expect(hits, `layout ${id} at ${width}px`).toEqual([]);
      }).toPass({ timeout: 15_000 });
    }
  }
});

test("the handle check sees a covered control, and the tile still resizes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 3200 });
  await addDefaultLayouts(page);
  const tile = page.locator(".react-grid-item").first();
  await expect(tile.locator(".react-resizable-handle")).toHaveCount(8);

  /* Planted: a control whose centre is 2px in from the tile's left edge, where the west handle is */
  await tile.evaluate((element) => {
    const planted = document.createElement("button");
    planted.setAttribute("aria-label", "planted");
    planted.style.cssText =
      "position:absolute;left:0;top:calc(50% - 2px);width:4px;height:4px;padding:0;border:0";
    element.prepend(planted);
  });
  expect((await covered(page)).hits.join()).toContain('"planted"');

  const before = await tile.boundingBox();
  const handle = await tile.locator(".react-resizable-handle-se").boundingBox();
  if (!before || !handle) throw new Error("the tile is not drawn");
  await page.mouse.move(
    handle.x + handle.width / 2,
    handle.y + handle.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(before.x + before.width + 80, handle.y + 80, {
    steps: 8,
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await tile.boundingBox())?.width ?? 0)
    .toBeGreaterThan(before.width);
});
