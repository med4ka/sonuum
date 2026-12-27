import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const directory = fileURLToPath(new URL("../../backend/", import.meta.url));
const workspace = fileURLToPath(new URL("../out/", import.meta.url));
const artifacts = fileURLToPath(new URL("../test-artifacts/", import.meta.url));
let data, server, browser, origin;

before(async () => {
  data = await mkdtemp(join(tmpdir(), "sonuum-workspace-"));
  await mkdir(artifacts, { recursive: true });
  const binary = process.env.SONUUM_BACKEND_BIN ??
    join(directory, "target", "debug", process.platform === "win32" ? "jelas-audio.exe" : "jelas-audio");
  server = spawn(binary, [], {
    cwd: directory,
    env: { ...process.env, SONUUM_PORT: "0", SONUUM_DATA_DIR: data, SONUUM_FRONTEND_DIR: workspace },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  origin = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Sonuum did not start: ${output}`)), 10_000);
    const fail = (error) => { clearTimeout(timeout); reject(error); };
    server.stderr.on("data", (chunk) => { output += chunk; });
    server.on("error", fail);
    server.on("exit", (code) => fail(new Error(`Sonuum exited with code ${code}: ${output}`)));
    server.stdout.on("data", (chunk) => {
      output += chunk;
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address) {
        clearTimeout(timeout);
        resolve(address);
      }
    });
  });
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  if (server?.pid && server.exitCode === null) {
    const exit = once(server, "exit");
    server.kill();
    await Promise.race([exit, sleep(5_000, undefined, { ref: false })]);
  }
  if (data) await rm(data, { recursive: true, force: true });
});

async function closeWorkspace(page) {
  // The shared server has four session slots. Closing a browser context can
  // cancel pagehide requests, so wait for the normal release before teardown.
  try {
    if (await page.locator("audio").count()) {
      if (await page.getByRole("heading", { name: "Analysis history" }).isVisible()) {
        await page.getByRole("button", { name: "Studio" }).click();
      }
      await page.getByRole("button", { name: "Close recording" }).click({ timeout: 5000 });
      await page.getByRole("heading", { name: "Drop audio here" }).waitFor({ timeout: 5000 });
    }
  } finally {
    await page.close();
  }
}

async function demo(page) {
  await page.getByRole("button", { name: "Try demo" }).click();
  await page.getByRole("heading", { name: "Sonuum demo.wav" }).waitFor();
}

test("serves the workspace and keeps API fallback responses in JSON", async () => {
  const root = await fetch(origin);
  assert.equal(root.status, 200);
  const html = await root.text();
  assert.match(html, /Inspect a recording/);
  assert.match(html, /<link[^>]*rel="icon"[^>]*href="\/sound\.svg"/);
  const icon = await fetch(new URL("/sound.svg", origin));
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get("content-type"), /image\/svg\+xml/);
  assert.match(await icon.text(), /data:image\/png;base64,iVBOR/);
  const missing = await fetch(`${origin}/api/not-a-route`);
  assert.equal(missing.status, 404);
  assert.match(missing.headers.get("content-type"), /application\/json/);
  assert.equal((await missing.json()).error.code, "not_found");
});

test("inspects a real demo WAV, draws both waveform channels, and seeks by keyboard", async () => {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  try {
    const issues = [];
    page.on("pageerror", (error) => issues.push(error.message));
    await page.goto(origin);
    await page.getByRole("heading", { name: "Drop audio here" }).waitFor();
    assert.equal(await page.getByText("Runs locally", { exact: true }).count(), 0);
    await page.screenshot({ path: join(artifacts, "desktop-empty.png") });
    let continueUpload;
    const gate = new Promise((resolve) => { continueUpload = resolve; });
    await page.route("**/api/analyses", async (route) => {
      await gate;
      await route.continue();
    });
    const apiResult = page.waitForResponse((response) => response.url().endsWith("/api/analyses") && response.request().method() === "POST");
    await page.getByRole("button", { name: "Try demo" }).click();
    await page.getByRole("status").filter({ hasText: "Analyzing recording" }).waitFor();
    continueUpload();
    const apiResponse = await apiResult;
    assert.equal(apiResponse.status(), 201);
    const analysis = await apiResponse.json();
    assert.equal(analysis.channels, 2);
    assert.equal(analysis.duration_seconds, 16);
    assert.equal(analysis.waveform.length, 2);
    assert.equal(analysis.waveform[0].length, 1024);
    await page.getByRole("heading", { name: "Sonuum demo.wav" }).waitFor();
    await page.getByText(`${analysis.sample_peak_dbfs.toFixed(2)} dBFS`, { exact: true }).waitFor();
    await page.getByText("Quiet edges detected", { exact: true }).waitFor();
    await page.getByText("PCM WAV \u00b7 Stereo \u00b7 48 kHz", { exact: true }).waitFor();
    const before = (analysis.suggested_frames.start / analysis.sample_rate).toFixed(2);
    const after = (analysis.suggested_frames.end / analysis.sample_rate).toFixed(2);
    await page.getByText('Suggested keep range: ' + before + ' to ' + after + ' s.', { exact: true }).waitFor();

    const seek = page.getByRole("slider", { name: "Playback position" });
    await seek.press("End");
    assert.equal(await seek.getAttribute("aria-valuetext"), "0:16 of 0:16");
    await seek.press("Home");
    await page.getByRole("button", { name: "Play recording" }).click();
    await page.getByRole("button", { name: "Pause recording" }).click();
    await page.locator("canvas").click({ position: { x: 185, y: 80 } });
    assert.ok(Number(await seek.inputValue()) > 0);
    await page.screenshot({ path: join(artifacts, "desktop-ready.png") });
    await page.getByRole("button", { name: "Close recording" }).click();
    await page.getByRole("heading", { name: "Drop audio here" }).waitFor();
    await page.locator("button:focus").filter({ hasText: "Open WAV" }).waitFor();
    assert.deepEqual(issues, []);
  } finally {
    await closeWorkspace(page);
  }
});

test("recovers from a rejected WAV and fits the ready workspace at 390 px", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(origin);
    await page.getByLabel("WAV file").setInputFiles({
      name: "broken.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from("RIFF0000WAVE"),
    });
    await page.getByRole("alert").filter({ hasText: "WAV header or sample data is invalid" }).waitFor();
    await page.screenshot({ path: join(artifacts, "mobile-error.png"), fullPage: true });
    await demo(page);
    await page.locator("main").getByRole("alert").waitFor({ state: "hidden" });
    await page.getByRole("heading", { name: "Findings" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    const playback = await page.getByRole("button", { name: "Play recording" }).boundingBox();
    const findings = await page.getByRole("heading", { name: "Findings" }).boundingBox();
    assert.ok(findings.y > playback.y);
    await page.screenshot({ path: join(artifacts, "mobile-ready.png"), fullPage: true });
    const handle = page.getByRole("slider", { name: "Start handle" });
    await handle.scrollIntoViewIfNeeded();
    const grip = await handle.boundingBox();
    const plot = await page.locator("canvas").boundingBox();
    const client = await page.context().newCDPSession(page);
    const point = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
    await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await client.send("Input.dispatchTouchEvent", {
      type: "touchMove", touchPoints: [{ ...point, x: point.x + plot.width / 4 }],
    });
    await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await client.detach();
    const trimmed = Number(await page.getByLabel("Trim start (s)", { exact: true }).inputValue());
    assert.ok(Math.abs(trimmed - 4) < .1);
  } finally {
    await closeWorkspace(page);
  }
});

test("compares a trimmed preview, downloads identical WAV bytes, and saves a preset", async () => {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  try {
    await page.goto(origin);
    await demo(page);
    const trimStart = page.getByLabel("Trim start (s)", { exact: true });
    await trimStart.fill("20");
    await page.getByRole("button", { name: "Reset trim" }).click();
    assert.equal(await trimStart.inputValue(), "0");
    assert.equal(await trimStart.evaluate((input) => input === document.activeElement), true);
    await trimStart.fill("1");
    await page.getByLabel("Trim end (s)", { exact: true }).fill("7");
    await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
    const summary = page.getByLabel("Export summary");
    await summary.getByText("6.000 s", { exact: true }).waitFor();
    await summary.getByText("10.000 s", { exact: true }).waitFor();
    const position = page.getByRole("slider", { name: "Playback position" });
    await page.getByRole("slider", { name: "Playback volume" }).fill("35");
    await position.fill("4");
    let continuePreview;
    const previewGate = new Promise((resolve) => { continuePreview = resolve; });
    await page.route("**/api/analyses/*/preview", async (route) => {
      await previewGate;
      await route.continue();
    });
    const requested = page.waitForRequest((value) => value.url().endsWith("/preview"));
    const response = page.waitForResponse((value) => value.url().endsWith("/preview"));
    await page.getByRole("button", { name: "Prepare preview" }).click();
    await requested;
    try {
      assert.ok(await page.getByRole("slider", { name: "Start handle" }).isDisabled());
      await position.fill("5");
    } finally {
      continuePreview();
    }
    const rendered = await response;
    assert.equal(rendered.status(), 200);
    await page.getByRole("button", { name: "Preview", exact: true, pressed: true }).waitFor();
    assert.equal(await position.inputValue(), "5");
    assert.equal(await position.getAttribute("min"), "1");
    assert.equal(await position.getAttribute("max"), "7");
    assert.equal(await page.locator("audio").evaluate((el) => el.volume), .35);
    assert.equal(await position.getAttribute("aria-valuetext"), "0:04 of 0:06");
    await page.getByText("0:04 / 0:06", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Original", exact: true }).click();
    assert.equal(await position.inputValue(), "5");
    assert.equal(await position.getAttribute("min"), "0");
    await page.screenshot({ path: join(artifacts, "desktop-adjustments.png"), fullPage: true });

    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export WAV" }).click();
    const file = await download;
    assert.equal(file.suggestedFilename(), "sonuum-edit.wav");
    const { readFile } = await import("node:fs/promises");
    assert.deepEqual(await readFile(await file.path()), await rendered.body());

    await page.getByText("Presets", { exact: true }).click();
    await page.getByLabel("Preset name").fill("Interview check");
    await page.getByRole("button", { name: "Save preset" }).click();
    await page.getByRole("status").filter({ hasText: "Saved Interview check." }).waitFor();
    await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-2");
    await page.getByLabel("Saved preset", { exact: true }).selectOption({ label: "Interview check" });
    await page.getByRole("button", { name: "Apply preset" }).click();
    assert.equal(await page.getByLabel("Target peak (dBFS)", { exact: true }).inputValue(), "-3");
    assert.equal(await page.getByLabel("Trim start (s)", { exact: true }).inputValue(), "0");
  } finally {
    await closeWorkspace(page);
  }
});

test("shows offline transcription setup and displays returned text when enabled", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
    await page.goto(origin);
    await demo(page);
    await page.getByText("Transcript", { exact: true }).click();
    await page.getByText(/Set SONUUM_WHISPER_BIN/).waitFor();
    await page.route("**/api/transcription", (route) => route.fulfill({ json: { enabled: true } }));
    let transcriptionRequests = 0;
    await page.route("**/api/analyses/*/transcript", (route) => {
      assert.deepEqual(route.request().postDataJSON(), { language: "id" });
      if (transcriptionRequests++ > 0) {
        return route.fulfill({ status: 503, json: { error: { message: "Engine unavailable." } } });
      }
      return route.fulfill({ json: { text: "Contoh transkrip lokal." } });
    });
    await page.getByRole("button", { name: "Close recording" }).click();
    await demo(page);
    await page.getByText("Transcript", { exact: true }).click();
    await page.getByLabel("Spoken language").selectOption("id");
    await page.getByRole("button", { name: "Transcribe", exact: true }).click();
    const transcript = page.getByLabel("Transcribed text");
    await transcript.waitFor();
    assert.equal(await transcript.inputValue(), "Contoh transkrip lokal.");
    await page.screenshot({ path: join(artifacts, "mobile-transcript.png"), fullPage: true });
    await page.getByRole("button", { name: "Copy transcript" }).click();
    await page.getByRole("status").filter({ hasText: "Select and copy the text" }).waitFor();
    await page.getByRole("button", { name: "Transcribe", exact: true }).click();
    await page.getByRole("alert").filter({ hasText: "Engine unavailable." }).waitFor();
    assert.equal(await transcript.inputValue(), "Contoh transkrip lokal.");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  } finally {
    await closeWorkspace(page);
  }
});

test("clears saved analysis measurements without closing the current recording", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await demo(page);
    await page.getByRole("button", { name: "History", exact: true }).click();
    const history = page.getByRole("table", { name: "Saved analysis measurements" });
    await history.getByText("16.000 s", { exact: true }).first().waitFor();
    assert.doesNotMatch(await history.innerText(), /Sonuum demo\.wav/);
    const clear = page.getByRole("button", { name: "Clear history" });
    page.once("dialog", (dialog) => dialog.dismiss());
    await clear.click();
    await history.waitFor();
    page.once("dialog", (dialog) => dialog.accept());
    await clear.click();
    await page.getByText("No saved analyses.", { exact: true }).waitFor();
    assert.deepEqual(await (await fetch(new URL("/api/history", origin))).json(), []);
    await page.getByRole("button", { name: "Studio" }).click();
    assert.ok(await page.getByRole("heading", { name: "Sonuum demo.wav" }).isVisible());
  } finally {
    await closeWorkspace(page);
  }
});

test("keeps the theme and pauses the studio while browsing history", async () => {
  const page = await browser.newPage({ colorScheme: "light", reducedMotion: "reduce", viewport: { width: 320, height: 740 } });
  try {
    await page.goto(origin);
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Switch to light mode" }).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    await demo(page);
    const start = page.getByLabel("Trim start (s)", { exact: true });
    await start.fill("2");
    await page.getByRole("button", { name: "Play recording" }).click();
    await page.getByRole("button", { name: "Pause recording" }).waitFor();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await page.getByRole("heading", { name: "Analysis history" }).waitFor();
    assert.ok(await page.locator("audio").evaluate((audio) => audio.paused));
    await page.getByRole("button", { name: "Studio" }).click();
    assert.equal(await start.inputValue(), "2");
    assert.equal(await page.locator("canvas").evaluate((canvas) => getComputedStyle(canvas).animationName), "none");
  } finally {
    await closeWorkspace(page);
  }
});

async function checkAudioTools(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  const start = page.getByLabel("Trim start (s)", { exact: true });
  const end = page.getByLabel("Trim end (s)", { exact: true });
  const position = slider("Playback position");
  const volume = slider("Playback volume");
  const player = page.locator("audio");
  const plot = page.locator("canvas");
  const first = slider("Start handle");
  const last = slider("End handle");
  assert.equal(await first.count(), 1, "The waveform should have a draggable start handle");
  const width = (await plot.boundingBox()).width;
  async function drag(handle, pixels) {
    await handle.scrollIntoViewIfNeeded();
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + pixels, y, { steps: 6 });
    await page.mouse.up();
  }
  await drag(first, width / 4);
  assert.ok(Math.abs(Number(await start.inputValue()) - 4) < .1);
  await drag(last, -width / 4);
  assert.ok(Math.abs(Number(await end.inputValue()) - 12) < .1);
  assert.equal(await position.inputValue(), "0");
  await first.press("End");
  assert.equal(Math.round((Number(await end.inputValue()) - Number(await start.inputValue())) * 48000), 1);
  await first.press("Home");
  await last.press("End");
  assert.equal(await start.inputValue(), "0");
  assert.equal(await end.inputValue(), "16");
  await button("Zoom in").click();
  await page.waitForFunction((width) => document.querySelector("canvas").clientWidth >= width * 1.99, width);
  await plot.click({ position: { x: width / 2, y: 90 } });
  assert.ok(Math.abs(Number(await position.inputValue()) - 4) < .1);
  await drag(first, width / 4);
  assert.ok(Math.abs(Number(await start.inputValue()) - 2) < .1);
  await button("Zoom in").click();
  assert.ok(await button("Zoom in").isDisabled());
  await first.press("End");
  const viewport = page.locator(".timeline-content");
  await page.waitForFunction(() => {
    const view = document.querySelector(".timeline-content");
    return view.scrollLeft + view.clientWidth >= view.scrollWidth - 1;
  }, undefined, { timeout: 1000 });
  const tip = await page.locator(".trim-edge.start span").boundingBox();
  const bounds = await viewport.boundingBox();
  assert.ok(tip.x + tip.width <= bounds.x + bounds.width + 1);
  await first.press("Shift+ArrowLeft");
  assert.equal(Number(await first.getAttribute("aria-valuenow")), 16 * 48000 - 2);
  await button("Zoom out").click();
  await button("Zoom out").click();
  await button("Reset trim").click();
  await volume.fill("35");
  assert.equal(await player.evaluate((el) => el.volume), .35);
  await start.press("m");
  assert.equal(await player.evaluate((el) => el.muted), false);
  await page.getByRole("heading", { name: "Sonuum demo.wav" }).click();
  await page.keyboard.press("m");
  assert.equal(await player.evaluate((el) => el.muted), true);
  await page.keyboard.press("m");
  assert.equal(await player.evaluate((el) => el.volume), .35);
  await page.keyboard.press("ArrowRight");
  assert.ok(Math.abs(Number(await position.inputValue()) - 9) < .1);
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Space");
  await button("Pause recording").waitFor();
  await page.keyboard.press("Space");
  await button("Play recording").waitFor();
  await button("History").click();
  await page.getByRole("heading", { name: "Analysis history" }).click();
  await page.keyboard.press("Space");
  assert.ok(await player.evaluate((el) => el.paused));
  await button("Studio").click();
}

test("edits waveform bounds at different zoom levels and isolates listening controls", async () => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
  try {
    await page.goto(origin);
    await demo(page);
    await checkAudioTools(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkPanelAccess(page) {
  const requests = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && ["/api/presets", "/api/transcription"].includes(path)) requests.push(path);
  });
  await page.getByRole("button", { name: "Try demo" }).press("Enter");
  const title = page.getByRole("heading", { name: "Sonuum demo.wav" });
  await title.waitFor();
  assert.equal(await title.evaluate((heading) => heading === document.activeElement), true, "Focus the opened recording");
  assert.deepEqual(requests, [], "Opening a WAV should not query closed panels");
  const presets = page.getByText("Presets", { exact: true });
  await presets.click();
  const name = "X".repeat(80);
  await page.getByLabel("Preset name").fill(name);
  await page.getByRole("button", { name: "Save preset" }).click();
  await page.getByText("Saved " + name + ".", { exact: true }).waitFor();
  await page.getByLabel("Saved preset", { exact: true }).selectOption({ label: name });
  await presets.click();
  await presets.click();
  assert.equal(await page.getByLabel("Saved preset", { exact: true }).evaluate((el) => el.selectedOptions[0].label), name);
  const transcript = page.getByText("Transcript", { exact: true });
  await transcript.click();
  await page.getByText(/Set SONUUM_WHISPER_BIN/).waitFor();
  await transcript.click();
  await transcript.click();
  assert.deepEqual(requests, ["/api/presets", "/api/transcription"]);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
}

test("keeps keyboard focus, loads panels once and wraps long preset names", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 }, reducedMotion: "reduce" });
  try {
    await page.route("**/api/transcription", (route) => route.fulfill({ json: { enabled: false } }));
    await page.goto(origin);
    await checkPanelAccess(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkExportRecovery(page) {
  const trim = page.getByLabel("Trim start (s)", { exact: true });
  await trim.fill("1");
  await page.getByLabel("Trim end (s)", { exact: true }).fill("7");
  await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
  const exportButton = page.getByRole("button", { name: "Export WAV" });
  await page.route("**/api/analyses/*/export", (route) => route.fulfill({
    status: 503,
    json: { error: { message: "Rendering unavailable. Try again." } },
  }), { times: 1 });
  await exportButton.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await exportButton.click();
  const error = page.getByRole("alert").filter({ hasText: "Rendering unavailable" });
  await error.waitFor();
  const bounds = await error.boundingBox();
  assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= page.viewportSize().height, "Export errors must be in view");
  assert.equal(await trim.inputValue(), "1");
  assert.ok(await exportButton.isEnabled());
  const download = page.waitForEvent("download");
  await exportButton.click();
  assert.equal((await download).suggestedFilename(), "sonuum-edit.wav");
  await error.waitFor({ state: "hidden" });
}

test("shows failed exports on mobile and preserves the adjustment for retry", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
  try {
    await page.goto(origin);
    await demo(page);
    await checkExportRecovery(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkAccessibility(page) {
  await page.addScriptTag({ path: fileURLToPath(import.meta.resolve("axe-core/axe.min.js")) });
  async function audit(state) {
    const violations = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
      });
      return result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }));
    });
    assert.deepEqual(violations, [], state);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  }

  assert.ok(await page.locator(".brand-mark").isVisible());
  assert.equal(await page.locator('link[rel="icon"]').getAttribute("href"), "/sound.svg");
  await audit("Empty studio");
  await demo(page);
  await audit("Loaded recording");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await audit("Dark studio at maximum zoom");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("table", { name: "Saved analysis measurements" }).waitFor();
  await audit("Analysis history");
  const measurements = page.getByRole("region", { name: "Analysis measurements" });
  await measurements.focus();
  assert.ok(await measurements.evaluate((region) => document.activeElement === region));
}

test("checks accessible controls and page width on desktop and mobile", async () => {
  for (const width of [320, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, reducedMotion: "reduce", colorScheme: "light" });
    try {
      await page.goto(origin);
      await checkAccessibility(page);
    } finally {
      await closeWorkspace(page);
    }
  }
});

function monoFixture(rate = 16000, seconds = 1) {
  const pcm = Buffer.alloc(44 + rate * seconds * 2);
  pcm.write("RIFF", 0);
  pcm.writeUInt32LE(pcm.length - 8, 4);
  pcm.write("WAVEfmt ", 8);
  pcm.writeUInt32LE(16, 16);
  pcm.writeUInt16LE(1, 20);
  pcm.writeUInt16LE(1, 22);
  pcm.writeUInt32LE(rate, 24);
  pcm.writeUInt32LE(rate * 2, 28);
  pcm.writeUInt16LE(2, 32);
  pcm.writeUInt16LE(16, 34);
  pcm.write("data", 36);
  pcm.writeUInt32LE(pcm.length - 44, 40);
  for (let i = 0; i < rate * seconds; i++) pcm.writeInt16LE(Math.round(Math.sin(i / 8) * 12000), 44 + 2 * i);
  return pcm;
}

async function checkConverter(page) {
  let uploads = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/api/analyses")) uploads++;
  });
  const convert = page.getByRole("button", { name: "Convert to WAV" });
  assert.equal(await convert.count(), 1, "Offer conversion on the import screen");
  const chooser = page.waitForEvent("filechooser");
  await convert.click();
  await (await chooser).setFiles({ name: "voice.wav", mimeType: "audio/wav", buffer: monoFixture() });
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download WAV" }).click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "voice-converted.wav");
  const { readFile } = await import("node:fs/promises");
  const wav = await readFile(await file.path());
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
  assert.equal(wav.readUInt32LE(4), wav.length - 8);
  assert.equal(wav.readUInt16LE(20), 1);
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), 48000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 96000);
  assert.ok(wav.subarray(44).some((sample) => sample !== 0));
  assert.equal(uploads, 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await page.getByRole("button", { name: "Open in Studio" }).click();
  await page.getByRole("region", { name: "voice-converted.wav" }).locator("audio").waitFor({ state: "attached" });
  assert.equal(uploads, 1);
}

test("converts audio locally and opens the downloaded format in Studio", async () => {
  const page = await browser.newPage({ viewport: { width: 320, height: 740 } });
  try {
    await page.goto(origin);
    await checkConverter(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkEqualizer(page) {
  const rate = 48000;
  const tone = monoFixture(rate, 6);
  for (let i = 0; i < rate * 6; i++) {
    const phase = 2 * Math.PI * i / rate;
    tone.writeInt16LE(Math.round(7500 * (Math.sin(80 * phase) + Math.sin(2000 * phase))), 44 + i * 2);
  }
  await page.getByLabel("WAV file", { exact: true }).setInputFiles({ name: "two-tones.wav", mimeType: "audio/wav", buffer: tone });
  await page.getByRole("heading", { name: "two-tones.wav" }).waitFor();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  const panel = page.getByText("Equalizer", { exact: true });
  assert.equal(await panel.count(), 1, "Expose equalizer controls next to playback");
  await panel.click();
  await button("Play recording").click();
  await button("Bass Boost").click();
  assert.equal(await slider("Bass").inputValue(), "6");
  assert.ok(await page.locator("audio").evaluate((audio) => !audio.paused));
  await button("Bypass").click();
  assert.equal(await button("Bypass").getAttribute("aria-pressed"), "true");
  await button("Bypass").click();
  await slider("Treble").fill("2");
  assert.equal(await slider("Bass").inputValue(), "6");
  await button("Pause recording").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await slider("Playback volume").fill("15");
  await page.getByLabel("Trim start (s)", { exact: true }).fill("1");
  await page.getByLabel("Trim end (s)", { exact: true }).fill("3");
  await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
  await button("Prepare preview").click();
  await page.getByRole("button", { name: "Preview", exact: true, pressed: true }).waitFor();
  const preview = await page.locator("audio").evaluate(async (audio) => {
    const data = await (await fetch(audio.src)).arrayBuffer();
    return Array.from(new Uint8Array(data));
  });
  const download = page.waitForEvent("download");
  await button("Export WAV").click();
  const { readFile } = await import("node:fs/promises");
  const wav = await readFile(await (await download).path());
  assert.deepEqual(wav, Buffer.from(preview));
  assert.equal(wav.length, 44 + rate * 2 * 2);
  let bass = 0, bassCos = 0, mid = 0, midCos = 0, peak = 0;
  for (let i = 0; i < 2 * rate; i++) {
    const value = wav.readInt16LE(44 + i * 2);
    peak = Math.max(peak, Math.abs(value));
    const phase = 2 * Math.PI * i / rate;
    bass += value * Math.sin(80 * phase);
    bassCos += value * Math.cos(80 * phase);
    mid += value * Math.sin(2000 * phase);
    midCos += value * Math.cos(2000 * phase);
  }
  // Measure both components so filter phase shifts do not bias the amplitude ratio.
  assert.ok(Math.hypot(bass, bassCos) > Math.hypot(mid, midCos) * 1.4, "Boost lows relative to the midrange");
  assert.ok(Math.abs(20 * Math.log10(peak / 32768) + 3) < 0.1);
  await button("Flat").click();
  assert.equal(await slider("Bass").inputValue(), "0");
  assert.ok(await button("Preview").isDisabled());
}

test("applies live EQ and keeps preview and export aligned at the target peak", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  try {
    await page.goto(origin);
    await checkEqualizer(page);
    await page.getByText("Room & stereo", { exact: true }).click();
    assert.ok(await page.getByRole("slider", { name: "Stereo width" }).isDisabled());
    assert.ok(await page.getByRole("slider", { name: "Reverb" }).isEnabled());
  } finally {
    await closeWorkspace(page);
  }
});

async function checkEffects(page) {
  const rate = 44100;
  // Leave the right channel silent and a half-second gap for the room decay.
  const stereo = monoFixture(rate, 12);
  stereo.writeUInt16LE(2, 22);
  stereo.writeUInt32LE(rate * 4, 28);
  stereo.writeUInt16LE(4, 32);
  for (let i = 0; i < rate * 6; i++) stereo.writeInt16LE(0, 46 + i * 4);
  stereo.fill(0, 44 + rate * 2 * 4, 44 + rate * 2.5 * 4);
  await page.getByLabel("WAV file", { exact: true }).setInputFiles({ name: "left.wav", mimeType: "audio/wav", buffer: stereo });
  await page.getByRole("heading", { name: "left.wav" }).waitFor();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  const speedButton = page.getByRole("button", { name: /Playback speed/ });
  const speed = slider("Playback speed");
  assert.equal(await speedButton.count(), 1, "Expose playback speed in the player");
  await speedButton.click();
  await speed.press("Home");
  assert.equal(await speed.inputValue(), "0.5");
  await speed.press("ArrowRight");
  assert.equal(await speed.inputValue(), "0.55");
  assert.equal(await slider("Playback position").inputValue(), "0");
  await speed.fill("0.75");
  await speed.press("Escape");
  await speed.waitFor({ state: "hidden" });
  assert.ok(await speedButton.evaluate((button) => button === document.activeElement));
  await button("Spectrum").click();
  await page.getByText("Room & stereo", { exact: true }).click();
  await button("Play recording").click();
  await page.waitForFunction(() => {
    const canvas = document.querySelector(".spectrum canvas");
    return canvas?.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean);
  });
  await slider("Stereo width").fill("0");
  await slider("Reverb").fill("35");
  assert.equal(await page.locator("audio").evaluate((audio) => audio.playbackRate), 0.75);
  await button("Pause recording").click();
  await page.getByLabel("Trim start (s)", { exact: true }).fill("1");
  await page.getByLabel("Trim end (s)", { exact: true }).fill("3");
  await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
  await button("Prepare preview").click();
  await page.getByRole("button", { name: "Preview", exact: true, pressed: true }).waitFor();
  assert.equal(await page.locator("audio").evaluate((audio) => audio.playbackRate), 0.75);
  await speedButton.click();
  await button("1.5×").click();
  assert.equal(await page.locator("audio").evaluate((audio) => audio.playbackRate), 1.5);
  await speedButton.click();
  const preview = await page.locator("audio").evaluate(async (audio) =>
    Array.from(new Uint8Array(await (await fetch(audio.src)).arrayBuffer())));
  const download = page.waitForEvent("download");
  await button("Export WAV").click();
  const { readFile } = await import("node:fs/promises");
  const wav = await readFile(await (await download).path());
  assert.deepEqual(wav, Buffer.from(preview));
  assert.equal(wav.length, 44 + rate * 2 * 4);
  assert.equal(wav.readUInt16LE(22), 2);
  assert.equal(wav.readUInt32LE(24), rate);
  let peak = 0, tail = 0;
  for (let i = 0; i < rate * 2; i++) {
    const left = wav.readInt16LE(44 + i * 4);
    assert.equal(left, wav.readInt16LE(46 + i * 4), "Zero width centers both channels");
    peak = Math.max(peak, Math.abs(left));
    if (i > rate * 1.03 && i < rate * 1.2) tail = Math.max(tail, Math.abs(left));
  }
  assert.ok(tail > 100, "Reverb decays into the gap");
  assert.ok(Math.abs(20 * Math.log10(peak / 32768) + 3) < 0.1);
  await button("Reset effects").click();
  assert.ok(await button("Preview").isDisabled());
  assert.equal(await slider("Stereo width").inputValue(), "100");
  assert.equal(await slider("Reverb").inputValue(), "0");
  await slider("Stereo width").fill("150");
  const widened = page.waitForEvent("download");
  await button("Export WAV").click();
  const direct = await readFile(await (await widened).path());
  assert.equal(direct.length, wav.length);
  // A left-only source at 150% width has L = 1.25x and R = -0.25x.
  assert.ok(Math.abs(direct.readInt16LE(44)) > 100);
  assert.ok(Math.abs(direct.readInt16LE(44) + 5 * direct.readInt16LE(46)) <= 3);
  assert.equal(direct.readInt16LE(44 + rate * 4 + 4000), 0, "Reset clears the reverb tail");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
}

test("monitors the spectrum and exports room and stereo effects independently of speed", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 } });
  try {
    await page.goto(origin);
    await checkEffects(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkStudioPlayback(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const focus = page.getByRole("button", { name: /focus mode/i });
  const position = page.getByRole("slider", { name: "Playback position", exact: true });
  const mini = page.getByRole("region", { name: "Mini player" });
  const plot = page.locator(".plot");
  assert.equal(await focus.count(), 1, "Expose Focus mode next to the recording");
  await position.fill("6");
  await page.waitForFunction(() => parseFloat(getComputedStyle(document.querySelector(".plot")).getPropertyValue("--played")) === 37.5);
  assert.equal(await mini.count(), 0);
  const size = await plot.boundingBox();
  await focus.click();
  assert.equal(await focus.getAttribute("aria-pressed"), "true");
  assert.ok(await page.getByRole("heading", { name: "Findings" }).isHidden());
  assert.ok(await button("Export WAV").isVisible());
  assert.ok((await plot.boundingBox()).height > size.height);
  assert.equal(await position.inputValue(), "6");
  await button("Zoom in").click();
  await page.keyboard.press("Escape");
  assert.equal(await focus.getAttribute("aria-pressed"), "false");
  assert.ok(await page.getByRole("heading", { name: "Findings" }).isVisible());
  await button("Zoom out").click();
  await page.getByText("Equalizer", { exact: true }).click();
  await page.getByText("Room & stereo", { exact: true }).click();
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await mini.waitFor();
  await mini.getByRole("button", { name: "Play" }).click();
  await page.waitForFunction(() => document.querySelector("audio").currentTime > 6.1);
  await mini.getByRole("button", { name: "Pause" }).click();
  assert.equal(await page.locator("audio").count(), 1);
  const miniSeek = mini.getByRole("slider");
  await miniSeek.fill("9");
  assert.equal(await position.inputValue(), "9");
  await button("Back to waveform").click();
  await mini.waitFor({ state: "hidden" });
  assert.equal(await position.inputValue(), "9");
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await mini.waitFor();
  await button("History").click();
  assert.ok(await mini.isHidden());
  await button("Studio").click();
  assert.equal(await position.inputValue(), "9");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
}

test("keeps focus, waveform progress and the mini player on one timeline", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 760 }, reducedMotion: "reduce" });
  try {
    await page.goto(origin);
    await demo(page);
    await checkStudioPlayback(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkProjects(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const bass = page.getByRole("slider", { name: "Bass", exact: true });
  const trim = page.getByLabel("Trim start (s)", { exact: true });
  const source = () => page.locator("audio").evaluate(async (player) =>
    Array.from(new Uint8Array(await (await fetch(player.src)).arrayBuffer()).slice(0, 64)));
  assert.equal(await button("Projects").count(), 1, "Projects belongs in workspace navigation");
  await button("Projects").click();
  await page.getByText("No recent projects").waitFor();
  await button("Studio").click();
  await button("Try demo").click();
  await page.getByRole("heading", { name: "Sonuum demo.wav" }).waitFor();
  const original = await source();
  await trim.click();
  await trim.press("Control+a");
  await trim.pressSequentially("12");
  await button("Undo").click();
  assert.equal(await trim.inputValue(), "0", "Undo the entire numeric edit");
  await trim.fill("2");
  assert.ok(await button("Redo").isDisabled());
  await page.getByText("Equalizer", { exact: true }).click();
  await button("Bass Boost").click();
  await button("Undo").click();
  assert.equal(await bass.inputValue(), "0");
  await page.keyboard.press("Control+Shift+z");
  assert.equal(await bass.inputValue(), "6");
  await button("Save project").click();
  await page.getByLabel("Project name").fill("Night drive");
  const download = page.waitForEvent("download");
  await button("Download project").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "Night drive.sonuum");
  await bass.fill("3");
  await page.getByText("Autosaved", { exact: true }).waitFor();
  await page.reload();
  await button("Projects").click();
  await button("Recover draft").click();
  await page.getByRole("heading", { name: "Night drive" }).waitFor();
  assert.equal(await trim.inputValue(), "2");
  await page.getByText("Equalizer", { exact: true }).click();
  assert.equal(await bass.inputValue(), "3");
  assert.deepEqual(await source(), original);
  const picker = page.getByLabel("Sonuum project file");
  await button("Projects").click();
  await picker.setInputFiles({ name: "broken.sonuum", mimeType: "application/octet-stream", buffer: Buffer.from("broken") });
  await page.getByRole("alert").filter({ hasText: "project" }).waitFor();
  await button("Studio").click();
  assert.equal(await bass.inputValue(), "3");
  await button("Close recording").click();
  await button("Projects").click();
  page.once("dialog", (dialog) => dialog.accept());
  await button("Remove").click();
  await page.getByText("No recent projects").waitFor();
  const { readFile } = await import("node:fs/promises");
  await picker.setInputFiles({ name: file.suggestedFilename(), mimeType: "application/octet-stream", buffer: await readFile(await file.path()) });
  await page.getByRole("heading", { name: "Night drive" }).waitFor();
  assert.equal(await trim.inputValue(), "2");
  await page.getByText("Equalizer", { exact: true }).click();
  assert.equal(await bass.inputValue(), "6");
  assert.deepEqual(await source(), original);
  assert.ok(await button("Undo").isDisabled());
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
}

test("recovers edits after reload and opens an independent portable project", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkProjects(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkSampler(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  assert.equal(await button("Create").count(), 1, "Create appears in workspace navigation");
  await button("Create").click();
  const pads = page.getByRole("group", { name: "Sample pads" }).getByRole("button");
  assert.equal(await pads.count(), 16);
  const sample = { name: "take.wav", mimeType: "audio/wav", buffer: monoFixture(16000, 2) };
  await page.getByLabel("Sample file", { exact: true }).setInputFiles(sample);
  await button("Loop").click();
  await button("Reverse").click();
  await slider("Pitch").fill("-5");
  await slider("Pad volume").fill("45");
  await page.getByLabel("Sample start (s)").fill("0.25");
  await page.getByLabel("Sample end (s)").fill("1.5");
  await page.getByLabel("Kit name").fill("Field notes");
  await page.keyboard.press("1");
  assert.equal(await pads.nth(0).getAttribute("data-playing"), null);
  assert.equal(await page.getByLabel("Kit name").inputValue(), "Field notes1");
  await page.getByLabel("Kit name").fill("Field notes");
  await page.getByRole("heading", { name: "Sampler" }).click();
  await page.keyboard.press("1");
  await page.locator('[data-playing="true"]').waitFor();
  await button("Stop all").click();
  await page.locator('[data-playing="true"]').waitFor({ state: "hidden" });
  await pads.nth(5).click();
  await page.getByLabel("Sample file", { exact: true }).setInputFiles(sample);
  await slider("Pitch").waitFor();
  assert.equal(await slider("Pitch").inputValue(), "0");
  const download = page.waitForEvent("download");
  await button("Save kit").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "Field notes.sonuum");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await page.reload();
  await button("Projects").click();
  await button("Open").click();
  await slider("Pitch").waitFor();
  assert.equal(await slider("Pitch").inputValue(), "-5");
  assert.equal(await button("Loop").getAttribute("aria-pressed"), "true");
  assert.equal(await page.getByLabel("Sample end (s)").inputValue(), "1.5");
  await page.keyboard.press("1");
  await page.locator('[data-playing="true"]').waitFor();
  await button("Studio").click();
  await button("Create").click();
  assert.equal(await page.locator('[data-playing="true"]').count(), 0);
  await button("Projects").click();
  const { readFile } = await import("node:fs/promises");
  await page.getByLabel("Sonuum project file").setInputFiles({
    name: file.suggestedFilename(), mimeType: "application/octet-stream", buffer: await readFile(await file.path()),
  });
  await slider("Pitch").waitFor();
  assert.equal(await slider("Pad volume").inputValue(), "45");
  assert.equal(await page.getByLabel("Sample start (s)").inputValue(), "0.25");
  assert.equal(await button("Reverse").getAttribute("aria-pressed"), "true");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await button("Play pad").click();
  await button("Stop pad").click();
  await button("Play pad").click();
  await page.keyboard.press("w");
  assert.equal(await page.locator('[data-playing="true"]').count(), 2);
  await page.keyboard.press("Escape");
  assert.equal(await page.locator('[data-playing="true"]').count(), 0);
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  const damaged = (await readFile(await file.path())).subarray(0, 512);
  await page.getByLabel("Sonuum project file").setInputFiles({
    name: "broken.sonuum", mimeType: "application/octet-stream", buffer: damaged,
  });
  await page.getByRole("alert").filter({ hasText: "Could not read this sampler kit" }).waitFor();
  await button("Return to Create").click();
  assert.equal(await slider("Pitch").inputValue(), "-5");
  await button("Close kit").click();
  assert.equal(await page.locator('[data-loaded="true"]').count(), 0);
}

test("plays a user sample and restores kit pads from local and portable projects", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkSampler(page);
  } finally {
    await page.close();
  }
});

async function checkCapture(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const sampleEnd = page.getByLabel("Sample end (s)");
  const picker = page.getByLabel("Sample file", { exact: true });
  await page.getByLabel("WAV file", { exact: true }).setInputFiles({
    name: "source.wav", mimeType: "audio/wav", buffer: monoFixture(48000, 3),
  });
  const trim = page.getByLabel("Trim start (s)", { exact: true });
  await trim.fill("1");
  await page.evaluate((base64) => {
    const audio = Uint8Array.from(atob(base64), (value) => value.charCodeAt(0));
    window.capture = { calls: 0, released: 0, mode: "deny" };
    const state = window.capture;
    const stream = () => ({ getTracks: () => [track] });
    let track;
    Object.defineProperty(navigator, "mediaDevices", { value: {
      async getUserMedia() {
        state.calls++;
        if (state.mode === "deny") throw new DOMException("Denied", "NotAllowedError");
        let live = true;
        track = { stop() { if (live) state.released++; live = false; } };
        if (state.mode === "pending") await new Promise((resolve) => { state.allow = resolve; });
        return stream();
      },
    } });
    window.MediaRecorder = class {
      mimeType = "audio/wav";
      start() { this.state = "recording"; }
      stop() {
        this.state = "inactive";
        queueMicrotask(() => {
          this.ondataavailable({ data: new Blob([audio]) });
          this.onstop();
        });
      }
    };
  }, monoFixture().toString("base64"));
  await button("Create").click();
  await button("Use Studio trim").click();
  await sampleEnd.waitFor();
  assert.equal(await sampleEnd.inputValue(), "2");
  await picker.setInputFiles({ name: "long.wav", mimeType: "audio/wav", buffer: monoFixture(16000, 31) });
  await page.getByRole("alert").filter({ hasText: "30 seconds" }).waitFor();
  assert.equal(await sampleEnd.inputValue(), "2");
  assert.equal(await page.evaluate(() => window.capture.calls), 0);
  await button("Record").click();
  await page.getByRole("alert").filter({ hasText: "Microphone unavailable" }).waitFor();
  await page.evaluate(() => { window.capture.mode = "allow"; });
  await button("Record").click();
  await button("Cancel").click();
  assert.equal(await sampleEnd.inputValue(), "2");
  await button("Record").click();
  await button("Stop recording").click();
  await sampleEnd.waitFor();
  assert.equal(await sampleEnd.inputValue(), "1");
  await button("Record").click();
  await button("Stop recording").waitFor();
  await button("Projects").click();
  await page.waitForFunction(() => window.capture.released === 3);
  await button("Create").click();
  await page.evaluate(() => { window.capture.mode = "pending"; });
  await button("Record").click();
  await button("Cancel").click();
  await page.evaluate(() => window.capture.allow());
  await page.waitForFunction(() => window.capture.released === 4);
  await page.evaluate(() => {
    window.capture.mode = "allow";
    const original = window.setTimeout.bind(window);
    window.setTimeout = (callback, delay, ...args) => {
      if (delay === 30000) {
        window.capture.finish = callback;
        return 0;
      }
      return original(callback, delay, ...args);
    };
  });
  await button("Record").click();
  await button("Stop recording").waitFor();
  await page.evaluate(() => window.capture.finish());
  await page.waitForFunction(() => window.capture.released === 5);
  await sampleEnd.waitFor();
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Studio").click();
  assert.equal(await trim.inputValue(), "1");
}

test("uses Studio audio and releases microphone tracks on stop, cancellation and navigation", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await checkCapture(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkSequencer(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const step = (key, n) => button("Pad " + key + ", step " + n);
  const tempo = page.getByLabel("Tempo (BPM)", { exact: true });
  const silent = monoFixture(16000, 1);
  silent.fill(0, 44);
  const load = () => page.getByLabel("Sample file", { exact: true }).setInputFiles({
    name: "silence.wav", mimeType: "audio/wav", buffer: silent,
  });
  await button("Create").click();
  assert.equal(await button("Sequencer").count(), 1, "Create includes a sequencer");
  await load();
  await button("Loop").click();
  await page.getByRole("group", { name: "Sample pads" }).getByRole("button").nth(4).click();
  await load();
  await page.getByText("2 / 16 pads", { exact: true }).waitFor();
  await button("Sequencer").click();
  assert.equal(await page.locator(".sequence-step").count(), 32);
  assert.equal(await button("Play pattern").isDisabled(), true);
  await tempo.fill("999");
  assert.equal(await tempo.getAttribute("aria-invalid"), "true");
  await tempo.fill("120");
  await step("1", 1).click();
  await step("1", 1).press("ArrowRight");
  assert.equal(await step("1", 2).evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("Space");
  await step("Q", 16).click();
  await button("Mute pad Q").click();
  await page.evaluate(() => {
    const start = AudioBufferSourceNode.prototype.start;
    window.scheduled = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.scheduled.push({ at: args[0], loop: this.loop });
      return start.apply(this, args);
    };
  });
  await button("Play pattern").click();
  await page.waitForFunction(() => window.scheduled.length >= 3);
  const events = await page.evaluate(() => window.scheduled);
  assert.ok(Math.abs(events[1].at - events[0].at - 0.125) < 0.0001);
  assert.ok(Math.abs(events[2].at - events[0].at - 2) < 0.0001);
  assert.equal(events[0].loop, false);
  await tempo.fill("240");
  await page.waitForFunction(() => window.scheduled.some((item, index, list) =>
    index && Math.abs(item.at - list[index - 1].at - 0.0625) < 0.0001));
  await button("Mute pad 1").click();
  await button("Play pattern").waitFor();
  await button("Mute pad 1").click();
  await button("Play pattern").click();
  await page.keyboard.press("Escape");
  await button("Play pattern").waitFor();
  await tempo.fill("105");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  const download = page.waitForEvent("download");
  await button("Save kit").click();
  const file = await download;
  await page.reload();
  await button("Projects").click();
  await button("Open").click();
  await button("Sequencer").click();
  assert.equal(await tempo.inputValue(), "105");
  assert.equal(await step("1", 2).getAttribute("aria-pressed"), "true");
  assert.equal(await button("Mute pad Q").getAttribute("aria-pressed"), "true");
  await button("Play pattern").click();
  await button("Pads").click();
  await button("Sequencer").click();
  assert.equal(await button("Play pattern").isVisible(), true);
  page.once("dialog", (dialog) => dialog.accept());
  await button("Clear pattern").click();
  assert.equal(await step("1", 2).getAttribute("aria-pressed"), "false");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(await file.path());
  await page.getByLabel("Sonuum project file").setInputFiles({
    name: "kit.sonuum", mimeType: "application/octet-stream", buffer: bytes,
  });
  await button("Sequencer").click();
  assert.equal(await tempo.inputValue(), "105");
  assert.equal(await step("Q", 16).getAttribute("aria-pressed"), "true");
  const copy = page.waitForEvent("download");
  await button("Save kit").click();
  assert.ok((await readFile(await (await copy).path())).equals(bytes), "Reopening a kit preserves every byte");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  const metadataLength = bytes.readUInt32LE(8);
  const metadata = JSON.parse(bytes.subarray(12, 12 + metadataLength).toString("utf8"));
  const importWith = async (manifest) => {
    const data = Buffer.from(JSON.stringify(manifest));
    const prefix = Buffer.from(bytes.subarray(0, 12));
    prefix.writeUInt32LE(data.length, 8);
    await page.getByLabel("Sonuum project file").setInputFiles({
      name: "test.sonuum", mimeType: "application/octet-stream",
      buffer: Buffer.concat([prefix, data, bytes.subarray(12 + metadataLength)]),
    });
  };
  await importWith({ ...metadata, pattern: { ...metadata.pattern, bpm: 0 } });
  await page.getByRole("alert").filter({ hasText: "Could not read this sampler kit" }).waitFor();
  delete metadata.pattern;
  await importWith(metadata);
  await button("Sequencer").click();
  assert.equal(await tempo.inputValue(), "120");
  assert.equal(await button("Play pattern").isDisabled(), true);
  await step("1", 4).click();
  await button("Pads").click();
  await button("Clear pad").click();
  await button("Sequencer").click();
  assert.equal(await page.locator(".sequence-step").count(), 16);
  assert.equal(await button("Play pattern").isDisabled(), true);
}

test("schedules silent pads on the audio clock and restores sequencer settings", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkSequencer(page);
  } finally {
    await page.close();
  }
});

async function checkMixer(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  // An isolated calibration impulse makes channel levels and timing observable in the PCM.
  const input = monoFixture(48000, 1);
  input.fill(0, 44);
  input.writeInt16LE(24000, 44 + 480 * 2);
  const load = () => page.getByLabel("Sample file", { exact: true }).setInputFiles({
    name: "test.wav", mimeType: "audio/wav", buffer: input,
  });
  const exportMix = async (frames = 96000) => {
    const ready = page.waitForEvent("download");
    await button("Export WAV").click();
    const file = await ready;
    assert.equal(file.suggestedFilename(), "Balance-mix.wav");
    const { readFile } = await import("node:fs/promises");
    const wav = await readFile(await file.path());
    assert.equal(wav.toString("ascii", 0, 4), "RIFF");
    assert.equal(wav.readUInt16LE(22), 2);
    assert.equal(wav.readUInt32LE(24), 48000);
    assert.equal(wav.readUInt16LE(34), 16);
    assert.equal(wav.length, 44 + frames * 4);
    return (frame) => [wav.readInt16LE(44 + 4 * frame), wav.readInt16LE(46 + 4 * frame)];
  };
  await button("Create").click();
  assert.equal(await button("Mixer").count(), 1, "Create has a Mixer view");
  assert.equal(await button("Mixer").isDisabled(), true);
  await page.getByLabel("Kit name").fill("Balance");
  await load();
  await button("Loop").click();
  await page.getByRole("group", { name: "Sample pads" }).getByRole("button").nth(1).click();
  await load();
  await page.getByText("2 / 16 pads", { exact: true }).waitFor();
  await button("Mixer").click();
  assert.equal(await button("Export WAV").isDisabled(), true);
  await button("Sequencer").click();
  await button("Pad 1, step 1").click();
  await button("Pad 2, step 1").click();
  await button("Play pattern").click();
  await button("Mixer").click();
  await button("Stop pattern").waitFor();
  await slider("Pad 1 volume").fill("50");
  await slider("Pad 1 pan").fill("-100");
  await slider("Pad 2 pan").fill("100");
  await slider("Master volume").fill("50");
  await button("Stop pattern").click();
  const stereo = await exportMix();
  assert.deepEqual(stereo(480), [6000, 9600]);
  assert.deepEqual(stereo(48480), [0, 0]);
  await button("Solo pad 1").click();
  const left = await exportMix();
  assert.deepEqual(left(480), [6000, 0]);
  await button("Mute pad 1").click();
  assert.equal(await button("Export WAV").isDisabled(), true);
  await button("Mute pad 1").click();
  await page.getByText("Saved locally", { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await page.reload();
  await button("Projects").click();
  await button("Open").click();
  await button("Mixer").click();
  assert.equal(await slider("Master volume").inputValue(), "50");
  assert.equal(await slider("Pad 1 pan").inputValue(), "-100");
  assert.equal(await button("Solo pad 1").getAttribute("aria-pressed"), "true");
  const backup = page.waitForEvent("download");
  await button("Save kit").click();
  const { readFile } = await import("node:fs/promises");
  const bytes = await readFile(await (await backup).path());
  const size = bytes.readUInt32LE(8);
  const metadata = JSON.parse(bytes.subarray(12, 12 + size).toString());
  const importKit = async () => {
    const data = Buffer.from(JSON.stringify(metadata));
    const prefix = Buffer.from(bytes.subarray(0, 12));
    prefix.writeUInt32LE(data.length, 8);
    await page.getByLabel("Sonuum project file").setInputFiles({
      name: "balance.sonuum", mimeType: "application/octet-stream",
      buffer: Buffer.concat([prefix, data, bytes.subarray(12 + size)]),
    });
  };
  await button("Projects").click();
  await importKit();
  await button("Create").click();
  await button("Mixer").click();
  assert.equal(await slider("Master volume").inputValue(), "50");
  assert.equal(await slider("Pad 2 pan").inputValue(), "100");
  assert.equal(await button("Solo pad 1").getAttribute("aria-pressed"), "true");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  metadata.pattern.lanes[0].pan = 101;
  await importKit();
  await page.getByRole("alert").filter({ hasText: "Could not read this sampler kit" }).waitFor();
  delete metadata.pattern.master;
  for (const lane of metadata.pattern.lanes) {
    delete lane.solo;
    delete lane.pan;
  }
  await importKit();
  await button("Create").click();
  await button("Mixer").click();
  assert.equal(await slider("Master volume").inputValue(), "100");
  assert.equal(await slider("Pad 1 pan").inputValue(), "0");
  assert.equal(await button("Solo pad 1").getAttribute("aria-pressed"), "false");
  await slider("Pad 1 pan").fill("-100");
  await button("Solo pad 1").click();
  await slider("Master volume").fill("50");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Solo pad 1").click();
  await slider("Master volume").fill("100");
  await slider("Pad 1 volume").fill("100");
  await slider("Pad 2 pan").fill("-100");
  const protectedMix = await exportMix();
  assert.deepEqual(protectedMix(480), [32767, 0]);
  await page.getByText(/Peak protection/).waitFor();
  await button("Pads").click();
  assert.equal(await slider("Pad volume").inputValue(), "100");
  await button("Reverse").click();
  await page.getByLabel("Sample end (s)").fill("0.03");
  await slider("Pitch").fill("-12");
  await button("Mixer").click();
  await button("Solo pad 1").click();
  await page.getByLabel("Tempo (BPM)", { exact: true }).fill("137");
  const altered = await exportMix(Math.round(48000 * 240 / 137));
  assert.deepEqual(altered(480), [0, 0]);
  // Allow one code of 16-bit rounding after decoder conversion and a portable PCM round trip.
  const [signal, silent] = altered(1918);
  assert.ok(Math.abs(signal - 24000) <= 1);
  assert.equal(silent, 0);
  await slider("Master volume").fill("0");
  assert.equal(await button("Export WAV").isDisabled(), true);
}

test("exports one stereo bar with the saved mixer levels, pan, mute, solo and peak protection", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkMixer(page);
  } finally {
    await page.close();
  }
});

async function checkTimeline(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const wav = monoFixture(48000, 1);
  wav.fill(0, 44);
  wav.writeInt16LE(12000, 44 + 480 * 2);
  await button("Create").click();
  assert.equal(await button("Timeline").count(), 1, "Create includes a timeline");
  await field("Kit name").fill("Session");
  await field("Sample file").setInputFiles({ name: "calibration.wav", mimeType: "audio/wav", buffer: wav });
  await button("Sequencer").click();
  await button("Pad 1, step 1").click();
  await button("Duplicate pattern").click();
  assert.equal(await button("Pattern B").getAttribute("aria-pressed"), "true");
  await button("Pad 1, step 1").click();
  await button("Pad 1, step 2").click();
  await button("Pattern A").click();
  assert.equal(await button("Pad 1, step 1").getAttribute("aria-pressed"), "true");
  assert.equal(await button("Pad 1, step 2").getAttribute("aria-pressed"), "false");
  await button("Timeline").click();
  assert.equal(await button("Export arrangement").isDisabled(), true);
  await button("Add section").click();
  await field("Section 1 name").fill("Intro");
  await field("Section 1 bars").selectOption("2");
  await button("Add section").click();
  await field("Section 2 pattern").selectOption("1");
  await field("Section 2 name").fill("Verse");
  await button("Move section 2 up").click();
  assert.equal(await field("Section 1 name").inputValue(), "Verse");
  await button("Play arrangement").click();
  await page.locator('[data-bar="2"][aria-current="step"]').waitFor();
  await page.keyboard.press("Escape");
  await button("Play arrangement").waitFor();
  const ready = page.waitForEvent("download");
  await button("Export arrangement").click();
  const file = await ready;
  const { readFile } = await import("node:fs/promises");
  assert.equal(file.suggestedFilename(), "Session-arrangement.wav");
  const output = await readFile(await file.path());
  assert.equal(output.length, 44 + 3 * 96000 * 4);
  const sample = (frame) => output.readInt16LE(44 + frame * 4);
  assert.equal(sample(480), 0);
  assert.ok(sample(6480) > 6000);
  assert.equal(sample(96000 + 480), sample(6480));
  assert.equal(sample(192000 + 480), sample(6480));
  assert.equal(sample(96000 + 6480), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  const backup = page.waitForEvent("download");
  await button("Save kit").click();
  const bytes = await readFile(await (await backup).path());
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await page.reload();
  await button("Projects").click();
  await button("Open").click();
  await button("Timeline").click();
  assert.equal(await field("Section 2 bars").inputValue(), "2");
  assert.equal(await field("Section 1 name").inputValue(), "Verse");
  await button("Remove section 1").click();
  assert.equal(await field("Section 1 name").inputValue(), "Intro");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  await field("Sonuum project file").setInputFiles({ name: "session.sonuum", mimeType: "application/octet-stream", buffer: bytes });
  await button("Timeline").click();
  assert.equal(await field("Section 1 pattern").inputValue(), "1");
  await button("Sequencer").click();
  await button("Pattern B").click();
  assert.equal(await button("Pad 1, step 2").getAttribute("aria-pressed"), "true");
  await button("Timeline").click();
  await button("Remove section 1").click();
  await button("Undo removal").click();
  assert.equal(await field("Section 1 name").inputValue(), "Verse");
  await button("Remove section 2").click();
  await button("Play arrangement").click();
  await button("Stop arrangement").waitFor();
  await button("Play arrangement").waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-bar][aria-current="step"]').count(), 0);
  await field("Section 1 bars").selectOption("8");
  for (let n = 2; n <= 4; n++) {
    await button("Add section").click();
    await field("Section " + n + " bars").selectOption("8");
  }
  assert.equal(await page.locator("[data-bar]").count(), 32);
  assert.equal(await button("Add section").isDisabled(), true);
  await button("Sequencer").click();
  await field("Tempo (BPM)").fill("137");
  await button("Timeline").click();
  const fullDownload = page.waitForEvent("download");
  await button("Export arrangement").click();
  const full = await readFile(await (await fullDownload).path());
  const expected = Math.round(48000 * 240 * 32 / 137);
  assert.equal(full.length, 44 + expected * 4);
  const last = Math.round(48000 * 15 * (31 * 16 + 1) / 137) + 480;
  assert.ok(Math.max(...[-1, 0, 1].map((offset) => full.readInt16LE(44 + (last + offset) * 4))) > 2000);
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  const metadataLength = bytes.readUInt32LE(8);
  const data = JSON.parse(bytes.subarray(12, 12 + metadataLength).toString());
  const open = async () => {
    const header = Buffer.from(JSON.stringify(data));
    const prefix = Buffer.from(bytes.subarray(0, 12));
    prefix.writeUInt32LE(header.length, 8);
    await field("Sonuum project file").setInputFiles({ name: "test.sonuum", mimeType: "application/octet-stream",
      buffer: Buffer.concat([prefix, header, bytes.subarray(12 + metadataLength)]) });
  };
  data.arrangement.sections[0].bars = 999;
  await open();
  await page.getByRole("alert").filter({ hasText: "Could not read this sampler kit" }).waitFor();
  delete data.arrangement;
  await open();
  await button("Timeline").click();
  assert.equal(await page.locator("[data-bar]").count(), 0);
  await button("Sequencer").click();
  assert.equal(await button("Pattern A").getAttribute("aria-pressed"), "true");
  assert.equal(await button("Pad 1, step 1").getAttribute("aria-pressed"), "true");
  await button("Duplicate pattern").click();
  await button("Pads").click();
  await button("Clear pad").click();
  await field("Sample file").setInputFiles({ name: "test.wav", mimeType: "audio/wav", buffer: wav });
  await button("Sequencer").click();
  await button("Pattern A").click();
  assert.equal(await button("Pad 1, step 1").getAttribute("aria-pressed"), "false");
}

test("plays, exports and restores ordered sections with independent patterns", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkTimeline(page);
  } finally {
    await page.close();
  }
});

async function checkPadEffects(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const { readFile } = await import("node:fs/promises");
  const download = async (name) => {
    const ready = page.waitForEvent("download");
    await button(name).click();
    return readFile(await (await ready).path());
  };
  const sample = monoFixture(48000, 1);
  sample.fill(0, 44);
  sample.writeInt16LE(20000, 44 + 480 * 2);
  const load = () => field("Sample file").setInputFiles({ name: "test.wav", mimeType: "audio/wav", buffer: sample });
  const pcm = (wav, frame) => wav.readInt16LE(44 + frame * 4);
  await button("Create").click();
  await load();
  await button("Loop").waitFor();
  assert.equal(await button("Effects").count(), 1, "The pad editor exposes the effects rack");
  await button("Effects").click();
  await button("Delay").click();
  await slider("Delay time").fill("250");
  await slider("Delay mix").fill("40");
  await slider("Repeats").fill("2");
  await page.evaluate(() => {
    const original = AudioContext.prototype.createDelay;
    window.padDelays = [];
    AudioContext.prototype.createDelay = function (...args) {
      const node = original.apply(this, args);
      window.padDelays.push(node);
      return node;
    };
  });
  await button("Loop").click();
  await button("Play pad").click();
  assert.deepEqual(await page.evaluate(() => window.padDelays.map((node) => node.delayTime.value)), [0.25, 0.5]);
  await button("Bypass effects").click();
  await button("Stop pad").waitFor();
  await button("Bypass effects").click();
  await button("Stop pad").click();
  await page.getByRole("group", { name: "Sample pads" }).getByRole("button").nth(1).click();
  await load();
  await button("Effects").click();
  assert.equal(await button("Delay").getAttribute("aria-pressed"), "false");
  await button("Sequencer").click();
  await button("Pad 1, step 1").click();
  await button("Mixer").click();
  await button("Effects for pad 1").click();
  assert.equal(await slider("Delay time").inputValue(), "250");
  const echoed = await download("Export WAV");
  assert.ok(pcm(echoed, 480) > pcm(echoed, 12480));
  assert.ok(pcm(echoed, 12480) > pcm(echoed, 24480));
  assert.ok(pcm(echoed, 24480) > 100);
  assert.equal(pcm(echoed, 36480), 0);
  await button("Bypass effects").click();
  const dry = await download("Export WAV");
  assert.equal(pcm(dry, 12480), 0);
  assert.ok(pcm(dry, 480) > pcm(echoed, 480));
  await button("Bypass effects").click();
  await button("Timeline").click();
  await button("Add section").click();
  assert.ok((await download("Export arrangement")).equals(echoed));
  await button("Mixer").click();
  await button("Effects for pad 1").click();
  await button("Delay").click();
  await button("Filter").click();
  await slider("Cutoff").fill("600");
  const filtered = await download("Export WAV");
  assert.ok(Math.abs(pcm(filtered, 480)) < 100);
  assert.ok(Math.abs(pcm(filtered, 490)) > 10);
  await page.getByRole("combobox", { name: "Filter mode" }).selectOption("highpass");
  await button("Play pattern").click();
  await button("Compressor").click();
  await slider("Threshold").fill("-30");
  await slider("Ratio").fill("6");
  await button("Delay").click();
  assert.ok(await page.evaluate(() => window.padDelays.length >= 6));
  await button("Stop pattern").click();
  const processed = await download("Export WAV");
  assert.ok(!processed.equals(filtered));
  await page.getByText("Saved locally", { exact: true }).waitFor();
  const saved = await download("Save kit");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), page.viewportSize().width);
  await page.reload();
  await button("Projects").click();
  await button("Open").click();
  await button("Effects").click();
  assert.equal(await page.getByRole("combobox", { name: "Filter mode" }).inputValue(), "highpass");
  assert.equal(await slider("Threshold").inputValue(), "-30");
  await button("Reset effects").click();
  assert.equal(await button("Compressor").getAttribute("aria-pressed"), "false");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  await field("Sonuum project file").setInputFiles({ name: "fx.sonuum", mimeType: "application/octet-stream", buffer: saved });
  await button("Effects").click();
  assert.equal(await slider("Repeats").inputValue(), "2");
  assert.equal(await slider("Ratio").inputValue(), "6");
  await page.getByText("Saved locally", { exact: true }).waitFor();
  await button("Projects").click();
  const size = saved.readUInt32LE(8);
  const metadata = JSON.parse(saved.subarray(12, 12 + size).toString());
  const importKit = async () => {
    const header = Buffer.from(JSON.stringify(metadata));
    const prefix = Buffer.from(saved.subarray(0, 12));
    prefix.writeUInt32LE(header.length, 8);
    await field("Sonuum project file").setInputFiles({ name: "import.sonuum", mimeType: "application/octet-stream",
      buffer: Buffer.concat([prefix, header, saved.subarray(12 + size)]) });
  };
  metadata.pads[0].effects.time = 20000;
  await importKit();
  await page.getByRole("alert").filter({ hasText: "Could not read this sampler kit" }).waitFor();
  metadata.pads.forEach((pad) => { if (pad) delete pad.effects; });
  await importKit();
  await button("Effects").click();
  for (const name of ["Filter", "Compressor", "Delay"]) {
    assert.equal(await button(name).getAttribute("aria-pressed"), "false");
  }
  await button("Mixer").click();
  const legacy = await download("Export WAV");
  assert.ok(Math.abs(pcm(legacy, 480) - pcm(dry, 480)) <= 1);
  assert.equal(pcm(legacy, 12480), 0);
  await button("Effects for pad 1").click();
  await button("Compressor").click();
  await slider("Threshold").fill("-36");
  const compressed = await download("Export WAV");
  assert.ok(!compressed.equals(legacy));
  assert.equal(compressed.length, legacy.length);
  assert.ok(pcm(compressed, 480) > 0, "The compressor preserves the first hit position");
  assert.equal(pcm(compressed, 768), 0);
  await button("Bypass effects").click();
  assert.ok((await download("Export WAV")).equals(legacy));
  await button("Bypass effects").click();
  await slider("Pad 1 pan").fill("-100");
  await slider("Pad 2 pan").fill("100");
  await button("Sequencer").click();
  await button("Pad 2, step 1").click();
  await page.evaluate(() => {
    const original = AudioBufferSourceNode.prototype.start;
    window.hitTimes = [];
    AudioBufferSourceNode.prototype.start = function (...args) {
      window.hitTimes.push(args[0]);
      return original.apply(this, args);
    };
  });
  await button("Play pattern").click();
  const [first, second] = await page.evaluate(() => window.hitTimes);
  assert.ok(Math.abs(second - first - .006) < .00005);
  await button("Stop pattern").click();
  await button("Mixer").click();
  const together = await download("Export WAV");
  assert.ok(pcm(together, 480) > 0);
  assert.ok(together.readInt16LE(44 + 4 * 480 + 2) > 0);
  await button("Timeline").click();
  assert.ok((await download("Export arrangement")).equals(together));
  await page.getByText("Saved locally", { exact: true }).waitFor();
}

test("applies independent pad effects to the monitor, pattern and arrangement", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  try {
    await page.goto(origin);
    await checkPadEffects(page);
  } finally {
    await page.close();
  }
});

async function checkStereoEchoes(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const slider = (name) => page.getByRole("slider", { name, exact: true });
  // Reuse the PCM payload as half a second of stereo with a 2:1 impulse at 10 ms.
  const sample = monoFixture(48000, 1);
  sample.fill(0, 44);
  sample.writeUInt16LE(2, 22);
  sample.writeUInt32LE(192000, 28);
  sample.writeUInt16LE(4, 32);
  sample.writeInt16LE(10000, 44 + 480 * 4);
  sample.writeInt16LE(5000, 46 + 480 * 4);
  await button("Create").click();
  await page.getByLabel("Sample file", { exact: true }).setInputFiles({
    name: "stereo.wav", mimeType: "audio/wav", buffer: sample,
  });
  await button("Effects").click();
  await button("Delay").click();
  await slider("Delay time").fill("400");
  await slider("Repeats").fill("3");
  await slider("Delay mix").fill("60");
  await button("Sequencer").click();
  await button("Pad 1, step 1").click();
  await button("Mixer").click();
  const ready = page.waitForEvent("download");
  await button("Export WAV").click();
  const { readFile } = await import("node:fs/promises");
  const wav = await readFile(await (await ready).path());
  for (let tap = 0; tap <= 3; tap++) {
    const frame = 480 + tap * 19200;
    const left = wav.readInt16LE(44 + frame * 4);
    const right = wav.readInt16LE(46 + frame * 4);
    assert.ok(right > 0 && Math.abs(left - 2 * right) <= 1, "Stereo balance at tap " + tap);
  }
}

test("preserves stereo balance across echoes after the source ends", async () => {
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  try {
    await page.goto(origin);
    await checkStereoEchoes(page);
  } finally {
    await page.close();
  }
});

async function checkHiddenStudio(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  const stereo = monoFixture(44100, 8);
  stereo.writeUInt16LE(2, 22);
  stereo.writeUInt32LE(176400, 28);
  stereo.writeUInt16LE(4, 32);
  await page.getByLabel("WAV file", { exact: true }).setInputFiles({ name: "before.wav", mimeType: "audio/wav", buffer: stereo });
  await page.getByRole("heading", { name: "before.wav" }).waitFor();
  await page.getByLabel("Trim start (s)", { exact: true }).fill("1");
  await page.getByLabel("Trim end (s)", { exact: true }).fill("3");
  await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
  await page.getByText("Room & stereo", { exact: true }).click();
  await button("Prepare preview").click();
  await page.getByRole("button", { name: "Preview", exact: true, pressed: true }).waitFor();
  await button("Play recording").click();
  await button("Pause recording").waitFor();
  // Delay the original recording's metadata until Studio is no longer visible.
  await page.evaluate(() => {
    document.addEventListener("loadedmetadata", (event) => {
      event.stopImmediatePropagation();
      window.deferredAudio = event.target;
    }, { capture: true, once: true });
  });
  await page.getByRole("slider", { name: "Reverb", exact: true }).fill("15");
  await page.waitForFunction(() => window.deferredAudio === document.querySelector("audio"));
  await button("History").click();
  await page.getByRole("heading", { name: "Analysis history" }).waitFor();
  const paused = await page.evaluate(() => {
    window.deferredAudio.dispatchEvent(new Event("loadedmetadata"));
    return window.deferredAudio.paused;
  });
  assert.ok(paused, "Late metadata must not restart audio after leaving Studio");
}

test("keeps Studio silent after a delayed audio switch and navigation", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await checkHiddenStudio(page);
  } finally {
    await closeWorkspace(page);
  }
});

async function checkStaleMix(page) {
  const button = (name) => page.getByRole("button", { name, exact: true });
  await button("Create").click();
  await page.getByLabel("Sample file", { exact: true }).setInputFiles({
    name: "pad.wav", mimeType: "audio/wav", buffer: monoFixture(),
  });
  await button("Sequencer").click();
  await button("Pad 1, step 1").click();
  await button("Mixer").click();
  // Hold a real render at the point where the user can still change the mix.
  await page.evaluate(() => {
    const render = OfflineAudioContext.prototype.startRendering;
    OfflineAudioContext.prototype.startRendering = async function () {
      OfflineAudioContext.prototype.startRendering = render;
      const buffer = await render.call(this);
      await new Promise((resolve) => { window.finishMix = resolve; });
      return buffer;
    };
    window.exportsStarted = 0;
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download) window.exportsStarted++;
      return click.call(this);
    };
  });
  await button("Export WAV").click();
  await page.waitForFunction(() => window.finishMix);
  await page.getByRole("slider", { name: "Master volume" }).fill("50");
  await page.evaluate(() => window.finishMix());
  await button("Export WAV").waitFor();
  assert.equal(await page.evaluate(() => window.exportsStarted), 0, "Discard a superseded WAV");
  const download = page.waitForEvent("download");
  await button("Export WAV").click();
  await download;
}

test("discards an outdated mixer render and lets the user export again", async () => {
  const page = await browser.newPage();
  try {
    await page.goto(origin);
    await checkStaleMix(page);
  } finally {
    await page.close(page);
  }
});
