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
  assert.match(await root.text(), /Inspect a recording/);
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
  const speed = page.getByRole("combobox", { name: "Playback speed" });
  assert.equal(await speed.count(), 1, "Expose playback speed in the player");
  await speed.selectOption("0.75");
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
  await speed.selectOption("1.5");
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
