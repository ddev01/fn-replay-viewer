// The statistics page against a stubbed API, set up the same way as smoke.spec.mjs.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import config from "./fixtures/config.mjs";
import demos from "./fixtures/demos.mjs";
import match from "./fixtures/match.mjs";
import matches, { HTML_NAME } from "./fixtures/stats-matches.mjs";

const json = (body, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(body),
});
const fixtures = {
  "/api/config": config,
  "/api/demos": { demos, backfill: false },
  "/api/match": match,
  "/api/scrape": match,
  "/api/stats/matches": matches,
};

/** How often the page asked for the matches. */
let asked;
/** CSP reports and script errors. */
let problems;

test.beforeEach(async ({ page }) => {
  asked = 0;
  problems = [];
  page.on("request", (request) => {
    if (request.url().includes("/api/stats/matches")) asked += 1;
  });
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  page.on("pageerror", (error) => problems.push(error.message));
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname;
    return Object.hasOwn(fixtures, path)
      ? route.fulfill(json(fixtures[path]))
      : route.fulfill({ status: 404, body: "" });
  });
  await page.goto("/");
  await expect(page.locator("#roster .team")).toHaveCount(2);
});

test.afterEach(() => expect(problems).toEqual([]));

const toggle = (page) => page.getByRole("button", { name: "Statistics" });
const tile = (page, label) =>
  page.locator(".stats-tiles > div").filter({ has: page.getByText(label, { exact: true }) });

test("opens in place of the match page and closing puts it back", async ({ page }) => {
  expect(asked).toBe(0);
  await toggle(page).click();
  await expect(tile(page, "Games")).toContainText("100");
  await expect(tile(page, "Win rate")).toContainText("10%");
  await expect(tile(page, "Win rate")).toContainText("10 of 100");
  await expect(
    page.getByRole("table", { name: "By mode" }).getByRole("row", { name: /Reload/ })
  ).toContainText("66");
  expect(asked).toBe(1);
  for (const id of ["roster", "timeline-section", "summary", "sort-kills"]) {
    await expect(page.locator(`#${id}`)).toBeHidden();
  }
  const right = await toggle(page).evaluate((node) => {
    const edge = (el) => el.getBoundingClientRect().right;
    return edge(node.parentElement) - edge(node);
  });
  expect(right).toBeLessThan(1);

  await toggle(page).click();
  await expect(page.locator("#stats")).toBeHidden();
  for (const id of ["roster", "timeline-section", "summary", "sort-kills"]) {
    await expect(page.locator(`#${id}`)).toBeVisible();
  }
  await expect(page.locator("#empty")).toBeHidden();
  expect(asked).toBe(1);
});

test("the filters recompute without asking again", async ({ page }) => {
  await toggle(page).click();
  await expect(tile(page, "Games")).toContainText("100");
  await page.getByRole("button", { name: "All games" }).click();
  await expect(tile(page, "Games")).toContainText("120");
  await page.getByRole("button", { name: "Battle Royale" }).click();
  await expect(tile(page, "Games")).toContainText("40");
  await expect(page.getByRole("button", { name: "Battle Royale" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "All", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false"
  );
  expect(asked).toBe(1);
});

test("a failed load says so and can be tried again", async ({ page }) => {
  await page.route("**/api/stats/matches", (route) => route.fulfill(json({ error: "Cache is busy." }, 500)), {
    times: 1,
  });
  await toggle(page).click();
  await expect(page.locator("#stats-message")).toContainText("Cache is busy.");
  await page.locator("#stats-retry").click();
  await expect(tile(page, "Games")).toContainText("100");
  await expect(page.locator("#stats-retry")).toBeHidden();
  await expect(page.locator("#stats-message")).toBeEmpty();
});

test("a failed or cut-off refresh keeps the numbers and says so", async ({ page }) => {
  await toggle(page).click();
  await expect(tile(page, "Games")).toContainText("100");
  await page.route("**/api/stats/matches", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: '[{"sourceFile":' })
  );
  await page.locator("#toggle-demos").click();
  await page.locator("#close-demos").click();
  await expect(page.locator("#stats-message")).toContainText("The response was incomplete.");
  await expect(page.locator("#stats-retry")).toBeVisible();
  await expect(tile(page, "Games")).toContainText("100");
});

test("a delete that finishes after the sidebar closed still updates the numbers", async ({ page }) => {
  /** @type {() => void} */
  let release = () => {};
  const held = new Promise((resolve) => (release = () => resolve(undefined)));
  await page.route("**/api/demos/delete", async (route) => {
    await held;
    await route.fulfill(json({ deleted: route.request().postDataJSON().names, failed: [] }));
  });
  await toggle(page).click();
  await expect(tile(page, "Games")).toContainText("100");
  await page.locator("#toggle-demos").click();
  await page.locator("#toggle-select").click();
  await page.locator("#select-all").check();
  await page.locator("#delete-selected").click();
  await page.locator("#confirm-yes").click();
  await page.locator("#close-demos").click();
  await expect.poll(() => asked).toBe(2);
  release();
  await expect.poll(() => asked).toBe(3);
});

test("going back closes the page without losing the keyboard focus", async ({ page }) => {
  await page.evaluate("history.pushState(null, '', location.href)");
  await toggle(page).click();
  await page.getByRole("button", { name: "Reload", exact: true }).focus();
  await page.goBack();
  await expect(page.locator("#stats")).toBeHidden();
  await expect(toggle(page)).toBeFocused();
});

test("no games is said rather than shown as zeros", async ({ page }) => {
  await page.route("**/api/stats/matches", (route) => route.fulfill(json([])));
  await toggle(page).click();
  await expect(page.locator("#stats-message")).toHaveText("No games yet.");
  await expect(page.locator("#stats-body")).toBeEmpty();
});

test("a response that arrives after closing is dropped", async ({ page }) => {
  let release = () => {};
  const held = new Promise((resolve) => {
    release = resolve;
  });
  await page.route("**/api/stats/matches", async (route) => {
    await held;
    await route.fulfill(json(matches));
  });
  await toggle(page).click();
  await expect(page.locator("#stats-message")).toHaveText("Loading…");
  await toggle(page).click();
  const response = page.waitForResponse("**/api/stats/matches");
  release();
  await (await response).finished();
  await expect(page.locator("#stats-body")).toBeEmpty();
  await expect(page.locator("#roster")).toBeVisible();
});

test("opening a replay from the sidebar closes the page", async ({ page }) => {
  await toggle(page).click();
  await expect(tile(page, "Games")).toBeVisible();
  await page.getByRole("button", { name: "Demos" }).click();
  await page.locator("#demos li").first().click();
  await expect(page.locator("#stats")).toBeHidden();
  await expect(page.locator("#roster")).toBeVisible();
  expect(asked).toBe(1);
});

test("Escape closes the sidebar first, which reloads the page, and then the page", async ({ page }) => {
  await toggle(page).click();
  await expect(tile(page, "Games")).toBeVisible();
  await page.getByRole("button", { name: "Demos" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("#demos-panel")).toBeHidden();
  await expect(page.locator("#stats")).toBeVisible();
  await expect.poll(() => asked).toBe(2);
  await page.keyboard.press("Escape");
  await expect(page.locator("#stats")).toBeHidden();
  await expect(toggle(page)).toBeFocused();
});

test("an account switched off in the sidebar leaves the numbers", async ({ page }) => {
  const mine = { ...demos[0], accountId: "8a1f2b3c4d5e6f708192a3b4c5d6e7f8", accountName: "Nova" };
  await page.route("**/api/demos", (route) => route.fulfill(json({ demos: [mine], backfill: false })));
  await toggle(page).click();
  await expect(tile(page, "Games")).toBeVisible();
  await expect(page.locator("#stats-hidden")).toBeHidden();
  await page.getByRole("button", { name: "Demos" }).click();
  await page.locator("#toggle-filters").click();
  await page.locator("#toggle-accounts").click();
  await page.locator("#account-list input").uncheck();
  await page.locator("#close-demos").click();
  await expect(page.locator("#stats-hidden")).toBeVisible();
  await expect(page.locator("#stats-message")).toHaveText("No games match these filters.");
});

test("a player name with HTML in it is shown as text", async ({ page }) => {
  await toggle(page).click();
  await expect(
    page.getByRole("table", { name: "Played with" }).getByRole("rowheader", { name: HTML_NAME })
  ).toBeVisible();
  await expect(page.locator("#stats img")).toHaveCount(0);
});

for (const colorScheme of /** @type {const} */ (["dark", "light"])) {
  test(`has no serious accessibility violations and fits a phone (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await toggle(page).click();
    await expect(tile(page, "Games")).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    const blocking = violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .flatMap((v) => v.nodes.map((n) => `${v.id} ${n.target.join(" ")}: ${n.failureSummary}`));
    expect(blocking).toEqual([]);

    await page.setViewportSize({ width: 360, height: 800 });
    const overflow = await page.evaluate(() => {
      const root = globalThis.document.documentElement;
      return root.scrollWidth - root.clientWidth;
    });
    expect(overflow).toBe(0);
  });
}
