// Run with Vite on port 5176: ego-browser nodejs < scripts/e2e/run.mjs
// Dedicated origin: never clear or overwrite the user's main dev-server data.
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const { writeFile, unlink } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");
const configPath = join(tmpdir(), `aim-e2e-config-${Date.now()}.json`);
const existing = (await listTaskSpaces()).find(
  (space) => space.name === "aim-demo training acceptance" && space.ownership === "agent",
);
const task = existing ? await taskSpace(existing.id) : await taskSpace("aim-demo training acceptance");
const page = task.page("p1");
try {
  await page.goto("http://localhost:5176/#/home");
  await page.waitForSelector('[data-screen="home"]');
  const before = await page.evaluate(() => JSON.parse(localStorage.getItem("aim:v0:rounds") ?? "[]").length);
  const settings = {
    schemaVersion: 1, sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07,
    invertY: false, calibration: null, crosshairId: "ch_standard_cyan",
    hitSoundPackId: "hs_click", hitFxId: "fx_standard", voicePackId: null,
    audio: { masterVolume: 0.8, muted: false }, logSampleHz: 60,
  };
  const training = {
    durationSec: 10, radiusPx: 16, areaW: 0.6, areaH: 0.6,
    refreshDelayMs: 0, preset: "standard",
  };
  await writeFile(configPath, JSON.stringify({ schemaVersion: 1, settings, training }), "utf8");
  await page.setInputFiles("#config-file", [configPath]);
  await page.click('loc=role:link[name="调整参数 ›"]');
  await page.waitForSelector('[data-screen="setup"]');
  assert((await page.snapshot()).includes("10 s"), "configuration import did not set a ten-second round");
  await page.click('[data-action="start"]');
  await page.waitForSelector('[data-screen="playing"]');
  await page.keyboard.press("Escape");
  await page.waitForSelector('[data-screen="paused"]');
  const paused = await page.evaluate(() => document.querySelector(".pause-card .note")?.textContent);
  await page.waitForTimeout(300);
  assert(paused === await page.evaluate(() => document.querySelector(".pause-card .note")?.textContent),
    "paused timer did not freeze");
  await page.click('[data-action="quit"]');
  await page.acceptDialog();
  await page.waitForSelector('[data-screen="home"]');
  assert(before === await page.evaluate(() => JSON.parse(localStorage.getItem("aim:v0:rounds") ?? "[]").length),
    "abandoned round was written to history");
  await page.click('loc=role:link[name="调整参数 ›"]');
  await page.waitForSelector('[data-screen="setup"]');
  await page.click('[data-action="start"]');
  await page.waitForSelector('[data-screen="result"]', { timeout: 20_000 });
  const after = await page.evaluate(() => {
    const rounds = JSON.parse(localStorage.getItem("aim:v0:rounds") ?? "[]");
    return { count: rounds.length, round: rounds[0] };
  });
  assert(after.count === Math.min(200, before + 1), "round was not saved");
  assert(after.round.durationMs === 10_000 && after.round.misses === 0, "round snapshot is incomplete");
  await page.click('a[href="#/"]');
  await page.waitForSelector('[data-screen="home"]');
  await page.click('.shell-nav a[href="#/stats"]');
  await page.waitForSelector('[data-screen="stats"]');
  await page.click('[data-action="filter-7d"]');
  const chart = await page.evaluate(() => ({
    range: document.querySelector('[data-action="filter-7d"]')?.getAttribute("aria-pressed"),
    namespace: document.querySelector("svg.stats-trend")?.namespaceURI,
    rows: document.querySelectorAll(".stats-table tbody tr").length,
  }));
  assert(chart.range === "true" && chart.namespace === "http://www.w3.org/2000/svg" && chart.rows > 0,
    "seven-day history or SVG trend did not render");
  const screenshot = await page.screenshot({ path: join(tmpdir(), "aim-demo-stats-e2e.png") });
  await page.click('[data-action="clear"]');
  await page.dismissDialog();
  assert(after.count === await page.evaluate(() => JSON.parse(localStorage.getItem("aim:v0:rounds") ?? "[]").length),
    "cancelling clear removed history");
  await page.click('[data-action="clear"]');
  await page.acceptDialog();
  await page.waitForSelector('[data-screen="stats"] .empty');
  const remaining = await page.evaluate(() => JSON.parse(localStorage.getItem("aim:v0:rounds") ?? "[]").length);
  assert(remaining === 0, "confirmed clear did not remove history");
  const logs = await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open("aim-v0");
    open.onerror = () => reject(String(open.error));
    open.onsuccess = () => {
      const db = open.result;
      const count = db.transaction("logs", "readonly").objectStore("logs").count();
      count.onsuccess = () => { resolve(count.result); db.close(); };
      count.onerror = () => { reject(String(count.error)); db.close(); };
    };
  }));
  assert(logs === 0, "confirmed clear left behavior logs behind");
  await page.click('.app-nav a[href="#/settings"]');
  await page.waitForSelector('[data-screen="settings"]');
  await page.click('[data-action="clear"]');
  await page.dismissDialog();
  assert(await page.evaluate(() => localStorage.getItem("aim:v0:training") !== null),
    "cancelling full reset removed training settings");
  await page.click('[data-action="clear"]');
  await page.acceptDialog();
  await page.waitForFunction(() =>
    document.querySelector('[data-screen="settings"]')
      && localStorage.getItem("aim:v0:training") === null,
    undefined, { timeout: 10_000 });
  const appKeys = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) => key.startsWith("aim:v0:")));
  assert(appKeys.length === 0, "full reset left application metadata behind");
  console.log({ result: "PASS", roundId: after.round.id, chart,
    clear: "history and full reset cancel preserved/confirm removed", logs, appKeys, screenshot });
  await task.finish({ keep: [] });
} finally {
  await unlink(configPath).catch(() => {});
}
