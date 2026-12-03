import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { FakeProvider } from "@cairn/providers/fake";
import { closeApp, launch } from "./app.js";
import { answerFolderDialog, FAKE_KEY, revealInTranscript } from "./live.js";
import { UpForkFake } from "./upfork-fake.js";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+WVp0AAAAASUVORK5CYII=";
const PROMPT = "Read the image and notes.";
const REPLY = "I received both files.\n\n```cairn-copy\nReusable: keep the exact words.\n```";
const OUT = "artifacts/p19/manual-review";

test("attaches actual bytes, shows turn activity, copies both messages, and keeps an active window in the Windows tray", async () => {
  test.setTimeout(120_000);
  const fake = new FakeProvider({ script: {} });
  const upfork = new UpForkFake();
  const sandbox = mkdtempSync(join(tmpdir(), "cairn-e2e-manual-review-"));
  const project = join(sandbox, "project");
  const profile = join(sandbox, "profile");
  mkdirSync(project);
  mkdirSync(profile);
  mkdirSync(OUT, { recursive: true });
  const previousProbe = process.env["CAIRN_INTERNET_PROBE"];
  const previousUpFork = process.env["CAIRN_UPFORK_URL"];
  process.env["CAIRN_UPFORK_URL"] = "http://127.0.0.1:7312";
  process.env["CAIRN_INTERNET_PROBE"] = "http://127.0.0.1:7312/api/cairn/v1/config";
  let running: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    await fake.start(7313);
    await upfork.start(7312);
    fake.load({
      dialect: "router",
      acceptKeys: [FAKE_KEY],
      models: [
        { id: "fake-text", listing: { architecture: { input_modalities: ["text"] } } },
        { id: "fake-vision", listing: { architecture: { input_modalities: ["text", "image"] } } },
      ],
      turns: [{ reply: { kind: "text", text: REPLY }, delivery: { headersDelayMs: 8_000 } }],
    });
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
    const pick = async (model: string) => {
      await page.getByTestId("model-picker").click();
      await page.getByTestId(`model-option-${model}`).click();
    };
    await pick("fake-text");
    const composer = page.locator("#composer");
    const measure = () => composer.evaluate((area: HTMLTextAreaElement) => ({
      height: area.clientHeight, content: area.scrollHeight,
    }));
    const baseline = (await measure()).height;
    await composer.fill("echo hello\nسلام دنیا\n".repeat(80));
    await expect.poll(async () => (await measure()).height).toBeGreaterThan(baseline);
    const cap = await measure();
    expect(cap.height).toBeLessThanOrEqual(240);
    expect(cap.content).toBeGreaterThan(cap.height);
    await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", isComposing: true });
    await expect(composer).toHaveValue(/سلام دنیا/);
    const windowSize = await app.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      const size = window.getContentSize();
      window.setContentSize(800, size[1]!);
      return size;
    });
    await expect.poll(async () => (await measure()).height).toBe(cap.height);
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size[0]!, size[1]!), windowSize);
    await composer.fill(PROMPT);
    await expect.poll(async () => (await measure()).height).toBe(baseline);
    await composer.evaluate((textarea, png) => {
      const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "paste-proof.png", { type: "image/png" }));
      textarea.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
    }, PNG);
    const pending = page.getByRole("list", { name: "Attachments", exact: true });
    await expect(pending.getByRole("button", { name: "View full-size image: paste-proof.png" })).toBeVisible();
    await pending.getByRole("button", { name: "Remove paste-proof.png" }).click();
    await expect(pending.getByRole("button", { name: "View full-size image: paste-proof.png" })).toHaveCount(0);
    await page.getByTestId("composer-box").evaluate((box, png) => {
      const bytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], "drop-proof.png", { type: "image/png" }));
      box.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    }, PNG);
    await expect(pending.getByRole("button", { name: "View full-size image: drop-proof.png" })).toBeVisible();
    await pending.getByRole("button", { name: "Remove drop-proof.png" }).click();
    await expect(pending.getByRole("button", { name: "View full-size image: drop-proof.png" })).toHaveCount(0);
    await page.getByLabel("Choose attachments").setInputFiles([
      { name: "screen.png", mimeType: "image/png", buffer: Buffer.from(PNG, "base64") },
      { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("Notes from the picker.") },
    ]);
    await expect(pending.getByRole("button", { name: "View full-size image: screen.png" })).toBeVisible();
    await pending.getByRole("button", { name: "View full-size image: screen.png" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(pending.getByRole("button", { name: "View full-size image: screen.png" })).toBeFocused();
    await expect(page.getByRole("alert")).toContainText("This model cannot read images");
    await expect(page.getByTestId("send-button")).toBeDisabled();
    await pick("fake-vision");
    await expect(page.getByRole("list", { name: "Attachments", exact: true })).toContainText("notes.txt");
    await page.screenshot({ path: join(OUT, "composer-attachments.png"), animations: "disabled" });
    await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = "dark"; });
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.documentElement).colorScheme)).toBe("dark");
    await page.screenshot({ path: join(OUT, "composer-attachments-dark.png"), animations: "disabled" });
    await page.getByTestId("send-button").click();
    const activity = page.getByTestId("turn-activity");
    await expect(activity).toContainText("Waiting for the model’s first response");
    await expect(activity.getByRole("status")).toBeVisible();
    await expect(activity.getByRole("button", { name: "Activity details" })).toBeVisible();
    await expect(page.getByTestId("transcript").getByTestId("turn-activity")).toHaveCount(0);
    await page.screenshot({ path: join(OUT, "waiting-above-composer.png"), animations: "disabled" });

    const isMinimized = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isMinimized());
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.minimize());
    await expect.poll(isMinimized).toBe(true);
    const reopen = () => app.evaluate(({ app: electronApp }) => { electronApp.emit("second-instance", {}, []); });
    await reopen();
    await expect.poll(isMinimized).toBe(false);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.close());
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(false);
    await reopen();
    await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.isVisible())).toBe(true);
    const logs = join(profile, "logs");
    expect(readdirSync(logs).some((name) => name.startsWith("main") && readFileSync(join(logs, name), "utf8").includes("Windows tray ready"))).toBe(true);

    await expect(activity.getByRole("status")).toBeEmpty();
    const user = page.locator("[data-row=user]").filter({ hasText: PROMPT });
    await revealInTranscript(page, user);
    await user.evaluate((root) => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      while ((node = walker.nextNode())) {
        const start = node.textContent?.indexOf("Read the image") ?? -1;
        if (start < 0) continue;
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + "Read the image".length);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
        return;
      }
      throw new Error("Could not find selectable user message text");
    });
    const clipboardBeforeSelection = await app.evaluate(({ clipboard }) => clipboard.readText());
    await page.keyboard.press("Control+C");
    try {
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("Read the image");
    } finally {
      await app.evaluate(({ clipboard }, prior) => clipboard.writeText(prior), clipboardBeforeSelection);
    }
    await app.evaluate((electron) => {
      type NativeItem = { label: string; role?: string };
      type NativeMenu = { items: NativeItem[]; popup: (...args: unknown[]) => void };
      type Globals = typeof globalThis & { __cairnMenuPopup?: (...args: unknown[]) => void; __cairnMenuLabels?: string[] };
      const { Menu } = electron as unknown as { Menu: { prototype: NativeMenu } };
      const proto = Menu.prototype;
      const globals = globalThis as Globals;
      globals.__cairnMenuPopup = proto.popup;
      proto.popup = function (this: NativeMenu) {
        globals.__cairnMenuLabels = this.items.map((item) => item.label || item.role || "");
        return;
      };
    });
    try {
      const point = await user.evaluate((root) => {
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node: Node | null;
        while ((node = walker.nextNode())) {
          const start = node.textContent?.indexOf("Read the image") ?? -1;
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start + 2);
          range.setEnd(node, start + 7);
          const rect = range.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        }
        throw new Error("Could not locate selected sentence for context menu");
      });
      await page.mouse.click(point.x, point.y, { button: "right" });
      await expect.poll(() => app.evaluate(() => (globalThis as typeof globalThis & { __cairnMenuLabels?: string[] }).__cairnMenuLabels ?? [])).toContain("Copy");
    } finally {
      await app.evaluate((electron) => {
        type Globals = typeof globalThis & { __cairnMenuPopup?: (...args: unknown[]) => void; __cairnMenuLabels?: string[] };
        const { Menu } = electron as unknown as { Menu: { prototype: { popup: (...args: unknown[]) => void } } };
        const globals = globalThis as Globals;
        if (globals.__cairnMenuPopup) Menu.prototype.popup = globals.__cairnMenuPopup;
        delete globals.__cairnMenuPopup;
        delete globals.__cairnMenuLabels;
      });
    }
    await app.evaluate(({ clipboard }) => {
      let copied = "";
      clipboard.writeText = (text) => { copied = text; };
      clipboard.readText = () => copied;
    });
    const assistant = page.locator("[data-row=assistant]").filter({ hasText: "I received both files." });
    await revealInTranscript(page, user);
    await expect(user).toContainText("screen.png");
    const sentImage = user.getByRole("button", { name: "View full-size image: screen.png" });
    await expect(sentImage).toBeVisible();
    await sentImage.click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(sentImage).toBeFocused();
    await user.getByRole("button", { name: "Copy message" }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(PROMPT);
    await revealInTranscript(page, assistant);
    await assistant.getByRole("button", { name: "Copy message" }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe(REPLY);
    await expect(assistant.getByRole("button", { name: "Copy plain text" })).toBeVisible();
    await assistant.getByRole("button", { name: "Copy plain text" }).click();
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe("Reusable: keep the exact words.");
    const request = fake.requests.find(({ path }) => path.endsWith("/chat/completions"));
    expect(JSON.stringify(JSON.parse(request!.body))).toContain(`data:image/png;base64,${PNG}`);
    expect(request!.body).toContain("Notes from the picker.");

    const draft = "echo hello\nسلام دنیا\n".repeat(12);
    await composer.fill(draft);
    const draftHeight = (await measure()).height;
    await page.getByRole("button", { name: "New session", exact: true }).click();
    await expect(composer).toHaveValue("");
    await page.getByTestId("session-row").first().click();
    await expect(composer).toHaveValue(draft);
    await expect.poll(async () => (await measure()).height).toBe(draftHeight);
    await revealInTranscript(page, user);
    const replayImage = user.getByRole("button", { name: "View full-size image: screen.png" });
    await expect(replayImage).toBeVisible();
    await expect(replayImage.locator("img")).toHaveJSProperty("naturalWidth", 1);
  } finally {
    if (running) await closeApp(running.app);
    await Promise.all([fake.stop(), upfork.stop()]);
    if (previousProbe === undefined) delete process.env["CAIRN_INTERNET_PROBE"];
    else process.env["CAIRN_INTERNET_PROBE"] = previousProbe;
    if (previousUpFork === undefined) delete process.env["CAIRN_UPFORK_URL"];
    else process.env["CAIRN_UPFORK_URL"] = previousUpFork;
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 });
  }
});
