import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { closeApp, launch } from "./app.js";
import { seededDataDir } from "./live.js";

test("coordinated workspace pages and Settings render in both themes", async () => {
  test.setTimeout(120_000);
  const out = "artifacts/phase-5/surfaces";
  mkdirSync(out, { recursive: true });
  const seeded = seededDataDir();
  const running = await launch([], seeded.dataDir);
  try {
    const { app, page } = running;
    for (const theme of ["light", "dark"] as const) {
      await app.evaluate(({ nativeTheme }, value) => { nativeTheme.themeSource = value; }, theme);
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      for (const [button, title] of [
        ["decisions-button", "Waiting for you"], ["board-button", "Overnight board"],
        ["environments-button", "Environments"], ["skills-button", "Skills"],
        ["memory-button", "Memory"], ["knowing-button", "Project knowledge"], ["mcp-button", "MCP servers"],
      ] as const) {
        await page.getByTestId(button).click();
        await expect(page.getByTestId("session-title")).toHaveText(title);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
        await page.screenshot({ path: join(out, `${button}-${theme}.png`), animations: "disabled" });
      }
      await page.locator('[data-region="sidebar"] button[title="Settings"]').click();
      await expect(page.getByTestId("settings-nav")).toBeVisible();
      await expect(page.getByTestId("settings-content")).toBeVisible();
      await page.screenshot({ path: join(out, `settings-${theme}.png`), animations: "disabled" });
      await page.keyboard.press("Escape");
      await page.getByTestId("session-row").first().click();
      await page.getByRole("button", { name: "Session details", exact: true }).click();
      const details = page.getByTestId("panel");
      for (const tab of ["Changes", "Browser", "Context", "Tasks", "Output", "Proof"] as const) {
        const control = details.getByRole("tab", { name: tab, exact: true });
        await control.click();
        await expect(control).toHaveAttribute("aria-selected", "true");
        await expect(details.getByRole("tabpanel")).toBeVisible();
      }
      await page.getByRole("button", { name: "Close Session details (Ctrl+J)" }).click();
    }
  } finally {
    await closeApp(running.app);
    rmSync(seeded.dataDir, { recursive: true, force: true });
  }
});
