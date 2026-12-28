import { cpSync, existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, launch, type Launched } from "./app.js";
import { addFakeAccount } from "./live.js";
import { INSTALLED_EXE, USING_UNPACKED } from "./paths.js";
import { UpForkFake } from "./upfork-fake.js";

async function moveAfterExit(from: string, to: string) {
  await expect(async () => renameSync(from, to)).toPass({ timeout: 20_000, intervals: [250, 500, 1000] });
}

test("upgrade a disposable Windows installation with a saved provider and favourite", async () => {
  const next = process.env["CAIRN_NEXT_BUILD"];
  test.skip(!next || !USING_UNPACKED, "Requires a staged previous build and a local replacement.");
  test.setTimeout(240_000);
  const root = mkdtempSync(join(tmpdir(), "cairn-upgrade-"));
  const profile = join(root, "profile");
  const target = dirname(INSTALLED_EXE);
  let ownsTarget = false;
  const provider = new FakeProvider({ script: {} });
  const upfork = new UpForkFake();
  let current: Launched | undefined;
  try {
    // The harness always launches the same path. Stage the new files beside it and swap only after exit.
    expect(dirname(target)).toBe(resolve(tmpdir()));
    expect(target).toMatch(/cairn-upgrade-[a-f0-9]{32}$/);
    expect(existsSync(join(target, ".upgrade-fixture"))).toBe(true);
    expect(target).not.toBe(resolve(next!));
    ownsTarget = true;
    cpSync(next!, join(root, "next"), { recursive: true });
    await upfork.start(7312);
    await provider.start(7313);
    process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
    process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
    current = await launch([], profile);
    expect(await current.app.evaluate(({ app }) => app.getVersion())).toBe("0.1.10");
    await addFakeAccount(current.page, provider);
    await current.page.getByTestId("model-picker").click();
    const row = current.page.getByTestId("model-option-fake-model");
    await row.getByRole("button", { name: /Add .* to favourites/ }).click();
    await expect(row.getByRole("button", { name: /Remove .* from favourites/ })).toHaveAttribute("aria-pressed", "true");
    await closeApp(current.app);
    current = undefined;
    await moveAfterExit(target, join(root, "previous"));
    renameSync(join(root, "next"), target);
    current = await launch([], profile);
    expect(await current.app.evaluate(({ app }) => app.getVersion())).toBe("0.1.11");
    await current.page.getByTestId("model-picker").click();
    await expect(current.page.getByTestId("model-option-fake-model").getByRole("button", { name: /Remove .* from favourites/ })).toHaveAttribute("aria-pressed", "true");
    await current.page.getByTestId("model-option-fake-model").click();
    await expect(current.page.getByTestId("model-picker")).toContainText("fake-model");
    await closeApp(current.app);
    current = undefined;
    await moveAfterExit(target, join(root, "upgraded"));
    ownsTarget = false;
  } finally {
    if (current) await closeApp(current.app);
    await provider.stop();
    await upfork.stop();
    if (ownsTarget && existsSync(target)) await moveAfterExit(target, join(root, "failed"));
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});
