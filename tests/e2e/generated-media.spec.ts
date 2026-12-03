import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, launch } from "./app.js";
import { answerFolderDialog, FAKE_KEY } from "./live.js";
import { UpForkFake } from "./upfork-fake.js";

const OUT = "artifacts/redesign-phase4";
const IMAGE = "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAIklEQVR4nGNkYPjPQApgIkk1w6gG4gATkergYFQDMYBkDQA+MAEfkNKbXAAAAABJRU5ErkJggg==";
test("renders image and video returned by an explicit image model", async () => {
  test.setTimeout(120_000);
  const fake = new FakeProvider({ script: {} });
  const upfork = new UpForkFake();
  const sandbox = mkdtempSync(join(tmpdir(), "cairn-media-"));
  const project = join(sandbox, "project");
  const profile = join(sandbox, "profile");
  const fixture = join(sandbox, "media-response.json");
  mkdirSync(project); mkdirSync(profile); mkdirSync(OUT, { recursive: true });
  const video = readFileSync("packages/providers/fixtures/openai/model-media.webm").toString("base64");
  const reply = {
    choices: [{
      message: {
        content: null,
        images: [{ type: "image_url", image_url: { url: `data:image/png;base64,${IMAGE}` } }],
        videos: [{ type: "video_url", video_url: { url: `data:video/webm;base64,${video}` } }],
      },
      finish_reason: "stop",
    }],
  };
  writeFileSync(fixture, JSON.stringify({ status: 200, headers: { "content-type": "application/json" }, body: reply }));
  let running: Awaited<ReturnType<typeof launch>> | undefined;
  const previousUpFork = process.env["CAIRN_UPFORK_URL"];
  const previousProbe = process.env["CAIRN_INTERNET_PROBE"];
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  try {
    await fake.start(7313); await upfork.start(7312);
    fake.load({ dialect: "router", acceptKeys: [FAKE_KEY], models: [{ id: "fake-image", listing: { architecture: { input_modalities: ["text"], output_modalities: ["text", "image"] } } }], turns: [{ reply: { kind: "fixture", file: fixture } }] });
    running = await launch([], profile, { verifyProjectChoice: true });
    const { app, page } = running;
    const welcome = page.getByTestId("first-run");
    await welcome.getByTestId("first-run-add-key").click();
    await welcome.getByRole("radio", { name: "Another (OpenAI-compatible)" }).click();
    await welcome.getByTestId("setting-add-base").fill(fake.baseUrl);
    await welcome.getByTestId("setting-add-key-input").fill(FAKE_KEY);
    await welcome.getByTestId("setting-add-key-save").click();
    await expect(welcome.getByTestId("setting-add-key-form")).toBeHidden();
    await answerFolderDialog(app, project);
    await welcome.getByRole("button", { name: "Open a folder…" }).click();
    const privacy = page.getByTestId("project-lessons");
    await privacy.getByRole("button", { name: "No, this project is private" }).click();
    await expect(privacy).toBeHidden();
    await page.getByTestId("model-picker").click();
    await page.getByTestId("model-option-fake-image").click();
    await page.locator("#composer").fill("Create an image and video.");
    await page.locator("#composer").press("Enter");
    await expect(page.locator('[data-row="assistant"] img')).toBeVisible({ timeout: 30_000 });
    const videoPlayer = page.locator('[data-row="assistant"] video');
    await expect(videoPlayer).toBeVisible();
    await expect.poll(() => videoPlayer.evaluate((v: HTMLVideoElement) => v.getBoundingClientRect().width)).toBeGreaterThanOrEqual(200);
    const request = fake.requests.find((item) => item.path.includes("chat/completions") && JSON.parse(item.body).modalities !== undefined);
    expect(JSON.parse(request?.body ?? "{}").modalities).toEqual(["text", "image"]);
    const row = page.locator('[data-row="assistant"]').last();
    await expect(row.getByRole("button", { name: /Copy message/ })).toHaveCount(0);
    await expect.poll(() => page.locator('[data-row="assistant"] video').evaluate((v: HTMLVideoElement) => v.readyState)).toBeGreaterThanOrEqual(1);
    const imageButton = page.getByRole("button", { name: /View full-size image: Generated image/ });
    await imageButton.click();
    const viewer = page.getByRole("dialog");
    await expect(viewer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(viewer).toBeHidden();
    await expect(imageButton).toBeFocused();
    const before = await videoPlayer.evaluate((v: HTMLVideoElement) => v.currentTime);
    await videoPlayer.evaluate(async (v: HTMLVideoElement) => { v.muted = true; await v.play(); });
    await expect.poll(() => videoPlayer.evaluate((v: HTMLVideoElement) => v.currentTime)).toBeGreaterThan(before);
    await page.screenshot({ path: join(OUT, "generated-media.png"), animations: "disabled" });
    await closeApp(app);
    running = undefined;
    running = await launch([], profile);
    const replayPage = running.page;
    const session = replayPage.getByTestId("session-row").first();
    await expect(session).toBeVisible();
    await session.click();
    await expect(replayPage.locator('[data-row="assistant"] img')).toBeVisible();
    await expect(replayPage.locator('[data-row="assistant"] video')).toBeVisible();
  } finally {
    if (running) await closeApp(running.app);
    await Promise.all([fake.stop(), upfork.stop()]);
    if (previousUpFork === undefined) delete process.env["CAIRN_UPFORK_URL"]; else process.env["CAIRN_UPFORK_URL"] = previousUpFork;
    if (previousProbe === undefined) delete process.env["CAIRN_INTERNET_PROBE"]; else process.env["CAIRN_INTERNET_PROBE"] = previousProbe;
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  }
});
