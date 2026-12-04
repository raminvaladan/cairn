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
        if (button === "skills-button") {
          const firstSkill = page.getByTestId("skill-row").first();
          await expect(firstSkill).toBeVisible();
          const skillName = await firstSkill.getAttribute("data-skill");
          await firstSkill.getByRole("button", { name: `Details for ${skillName}` }).click();
          const skillDetail = page.getByTestId("skill-detail-dialog");
          await expect(skillDetail).toBeVisible();
          await expect(skillDetail.locator(".overflow-y-auto .content")).toBeVisible();
          await expect(skillDetail.locator(".overflow-y-auto:has(> .content)")).toHaveCSS("overflow-y", "auto");
          await page.keyboard.press("Escape");
          await expect(skillDetail).toBeHidden();
        }
        if (button === "mcp-button") {
          await expect(page.getByTestId("knowledge-card").locator('svg[viewBox="0 0 32 32"]')).toBeVisible();
          await expect(page.getByTestId("mcp-server-tab").filter({ hasText: "Built in" }).locator('svg[viewBox="0 0 32 32"]')).toBeVisible();
        }
      }
      await page.getByTestId("settings-button").click();
      await expect(page.getByTestId("settings-nav")).toBeVisible();
      await expect(page.getByTestId("settings-content")).toBeVisible();
      const settingsContent = page.getByTestId("settings-content");
      await expect(settingsContent.locator("[data-section]")).toHaveCount(1);
      await page.getByTestId("settings-nav").getByRole("button", { name: "Models and keys" }).click();
      await expect(settingsContent.locator('[data-section="models"]')).toBeVisible();
      await expect(settingsContent.locator('[data-section="account"]')).toHaveCount(0);
      const settingsSearch = page.getByTestId("settings-search");
      await settingsSearch.fill("Backup model");
      await expect(settingsContent.getByText("Backup model", { exact: true })).toBeVisible();
      await settingsContent.getByRole("button", { name: "Open section" }).click();
      await expect(settingsSearch).toHaveValue("");
      await expect(settingsContent.locator('[data-section="models"]')).toBeVisible();
      await expect(settingsContent.locator("[data-section]")).toHaveCount(1);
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
