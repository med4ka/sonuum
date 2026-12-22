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
    await page.getByRole("heading", { name: "Drop a WAV here" }).waitFor();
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
    await page.getByRole("heading", { name: "Drop a WAV here" }).waitFor();
    assert.deepEqual(issues, []);
  } finally {
    await page.close();
  }
});

test("recovers from a rejected WAV and fits the ready workspace at 390 px", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(origin);
    await page.getByLabel("WAV file").setInputFiles({
      name: "broken.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from("not a WAV"),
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
  } finally {
    await page.close();
  }
});

test("compares a trimmed preview, downloads identical WAV bytes, and saves a preset", async () => {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1024 } });
  try {
    await page.goto(origin);
    await demo(page);
    await page.getByLabel("Trim start (s)", { exact: true }).fill("1");
    await page.getByLabel("Trim end (s)", { exact: true }).fill("7");
    await page.getByLabel("Target peak (dBFS)", { exact: true }).fill("-3");
    const position = page.getByRole("slider", { name: "Playback position" });
    await position.fill("4");
    const response = page.waitForResponse((value) => value.url().endsWith("/preview"));
    await page.getByRole("button", { name: "Prepare preview" }).click();
    const rendered = await response;
    assert.equal(rendered.status(), 200);
    await page.getByRole("button", { name: "Preview", exact: true, pressed: true }).waitFor();
    assert.equal(await position.inputValue(), "4");
    assert.equal(await position.getAttribute("min"), "1");
    assert.equal(await position.getAttribute("max"), "7");
    await page.getByRole("button", { name: "Original", exact: true }).click();
    assert.equal(await position.inputValue(), "4");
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
    await page.close();
  }
});

test("shows offline transcription setup and displays returned text when enabled", async () => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  try {
    await page.goto(origin);
    await demo(page);
    await page.getByText("Transcript", { exact: true }).click();
    await page.getByText(/Set SONUUM_WHISPER_BIN/).waitFor();
    await page.route("**/api/transcription", (route) => route.fulfill({ json: { enabled: true } }));
    await page.route("**/api/analyses/*/transcript", (route) => {
      assert.deepEqual(route.request().postDataJSON(), { language: "id" });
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
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.screenshot({ path: join(artifacts, "mobile-transcript.png"), fullPage: true });
  } finally {
    await page.close();
  }
});
