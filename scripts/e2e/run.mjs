// Run against a fresh isolated Vite origin (loopback + unique port, no existing app data).
// The ego embedded Node runtime does not inherit shell env vars, so write the origin to
// $TMP/aim-e2e-origin.txt (or set AIM_E2E_ORIGIN when the runtime exposes it), then run:
//   ego-browser nodejs < scripts/e2e/run.mjs
// Never point this at a shared user/dev/production origin. The script refuses to clear
// anything unless the origin is loopback with an explicit non-default port and starts with
// zero app data (localStorage app keys and rounds). No fixed port is assumed.
const assert = (ok, message) => { if (!ok) throw new Error(message); };
const { randomUUID } = await import("node:crypto");
const { writeFile, unlink, readFile } = await import("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

const originFile = join(tmpdir(), "aim-e2e-origin.txt");
let fileOrigin = "";
try {
  fileOrigin = (await readFile(originFile, "utf8")).trim();
} catch {
  // Missing file is reported by the validation below.
}
const rawOrigin = (process.env.AIM_E2E_ORIGIN ?? "").trim() || fileOrigin;
assert(typeof rawOrigin === "string" && rawOrigin.length > 0,
  `AIM_E2E_ORIGIN or ${originFile} is required (fresh isolated loopback origin)`);
let parsedOrigin;
try {
  parsedOrigin = new URL(rawOrigin);
} catch {
  throw new Error("AIM_E2E_ORIGIN must be a valid URL");
}
assert(parsedOrigin.protocol === "http:" || parsedOrigin.protocol === "https:",
  "AIM_E2E_ORIGIN must use http(s)");
assert(["localhost", "127.0.0.1", "[::1]"].includes(parsedOrigin.hostname),
  "AIM_E2E_ORIGIN must be a loopback origin");
assert(parsedOrigin.port !== "" && parsedOrigin.port !== "80" && parsedOrigin.port !== "443",
  "AIM_E2E_ORIGIN must use an explicit non-default port");
assert(parsedOrigin.pathname === "/" && parsedOrigin.search === "" && parsedOrigin.hash === "",
  "AIM_E2E_ORIGIN must be an origin without path/query/hash");
const origin = parsedOrigin.origin;

const runTag = randomUUID().slice(0, 8);
const configPath = join(tmpdir(), `aim-e2e-config-${runTag}.json`);
const screenshotPath = join(tmpdir(), `aim-demo-stats-e2e-${runTag}.png`);
const task = await taskSpace(`aim-demo e2e ${runTag}`);
const page = task.page("p1");
const readRounds = () => page.evaluate(async () => {
  const { createLocalStore } = await import("/src/store/local.ts");
  const rounds = await createLocalStore(localStorage).rounds.list();
  return { count: rounds.length, round: rounds[0] };
});
const readTraining = () => page.evaluate(async () => {
  const { createLocalStore } = await import("/src/store/local.ts");
  return createLocalStore(localStorage).training.load();
});
const requireOwnedOrigin = async () => {
  const current = await page.evaluate(() => location.origin);
  assert(current === origin, `origin changed during e2e (${current} !== ${origin}); refusing destructive action`);
};
let finished = false;
try {
  await page.goto(`${origin}/#/home`);
  await page.waitForSelector('[data-screen="home"]');
  await requireOwnedOrigin();
  const initial = await page.evaluate(async () => {
    const { createLocalStore } = await import("/src/store/local.ts");
    const rounds = await createLocalStore(localStorage).rounds.list();
    return {
      rounds: rounds.length,
      keys: Object.keys(localStorage).filter((key) => key.startsWith("aim:v0:")),
    };
  });
  assert(initial.rounds === 0 && initial.keys.length === 0,
    `refusing to clear non-empty user origin (rounds=${initial.rounds}, appKeys=${initial.keys.length})`);
  const before = await readRounds();
  assert(before.count === 0, "isolated origin unexpectedly contains rounds");

  const config = {
    version: 2,
    training: {
      durationSec: 10, rounds: 1, preset: "standard",
      areaW: 0.6, areaH: 0.6, refreshDelayMs: 0,
    },
    spawn: {
      script: null, params: {}, mode: "afterHit", intervalMs: 1000,
      beatStep: 2, leadMs: 0, aliveMode: "time",
    },
    target: { radiusPx: 16, lifetimeMs: 1200, maxAlive: 3 },
    input: { sensitivity: 0.42, raw: true },
    crosshair: { preset: "default" },
    music: { trackId: null, volume: 0.6, repeat: "single" },
    feedback: { volume: 0.5, boostDb: 6, boostMs: 150 },
    logging: { sampleHz: 60 },
  };
  await writeFile(configPath, JSON.stringify(config, null, 2), "utf8");

  // New settings flow: explicit import preview -> verify not applied -> explicit apply.
  await page.click('.app-nav a[href="#/settings"]');
  await page.waitForSelector('[data-screen="settings"]');
  await page.click('[data-section="1"]');
  await page.waitForSelector('[data-hook="config-json"]');
  await page.setInputFiles('[data-hook="config-import-file"]', [configPath]);
  await page.waitForFunction(() => {
    const status = document.querySelector('[data-hud="settings"]')?.textContent ?? "";
    const screen = document.querySelector('[data-screen="settings"]')?.textContent ?? "";
    return status.includes("尚未应用") && screen.includes("尚未应用");
  }, undefined, { timeout: 10_000 });
  const previewTraining = await readTraining();
  assert(previewTraining.durationSec === 60,
    `config preview applied before explicit apply (durationSec=${previewTraining.durationSec})`);
  const previewJson = await page.evaluate(() =>
    document.querySelector('[data-hook="config-json"]')?.value ?? "");
  assert(previewJson.includes('"version": 2') && previewJson.includes('"durationSec": 10'),
    "config import preview did not load the v2 draft JSON");
  await page.click('[data-action="config-apply"]');
  await page.waitForFunction(() => {
    try {
      const raw = localStorage.getItem("aim:v0:training");
      return raw !== null && JSON.parse(raw)?.durationSec === 10;
    } catch {
      return false;
    }
  }, undefined, { timeout: 10_000 });
  const appliedTraining = await readTraining();
  assert(appliedTraining.durationSec === 10 && appliedTraining.radiusPx === 16,
    "explicit config apply did not persist the ten-second round");

  // Settings hides the shell nav; use its header back link, then the home setup link.
  await page.click('[data-screen="settings"] a[href="#/home"]');
  await page.waitForSelector('[data-screen="home"]');
  await page.click('loc=role:link[name="调整参数 ›"]');
  await page.waitForSelector('[data-screen="setup"]');
  assert((await page.snapshot()).includes("10 s"), "configuration apply did not set a ten-second round");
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
  assert(before.count === (await readRounds()).count,
    "abandoned round was written to history");

  await page.click('loc=role:link[name="调整参数 ›"]');
  await page.waitForSelector('[data-screen="setup"]');
  await page.click('[data-action="start"]');
  await page.waitForSelector('[data-screen="result"]', { timeout: 25_000 });
  const after = await readRounds();
  assert(after.count === Math.min(200, before.count + 1), "round was not saved");
  assert(after.round?.id && after.round.id !== before.round?.id, "new round id missing at cap");
  assert(after.round.durationMs === 10_000 && after.round.misses === 0, "round snapshot is incomplete");

  await page.click('[data-screen="result"] a[href="#/"]');
  await page.waitForSelector('[data-screen="home"]');
  await page.click('.app-nav a[href="#/stats"]');
  await page.waitForSelector('[data-screen="stats"]');
  await page.click('[data-action="filter-7d"]');
  const chart = await page.evaluate(() => ({
    range: document.querySelector('[data-action="filter-7d"]')?.getAttribute("aria-pressed"),
    namespace: document.querySelector("svg.stats-trend")?.namespaceURI,
    rows: document.querySelectorAll(".stats-table tbody tr").length,
  }));
  assert(chart.range === "true" && chart.namespace === "http://www.w3.org/2000/svg" && chart.rows > 0,
    "seven-day history or SVG trend did not render");
  const screenshot = await page.screenshot({ path: screenshotPath });
  await requireOwnedOrigin();
  await page.click('[data-action="clear"]');
  await page.dismissDialog();
  assert(after.count === (await readRounds()).count,
    "cancelling clear removed history");
  await page.click('[data-action="clear"]');
  await page.acceptDialog();
  await page.waitForSelector('[data-screen="stats"] .empty');
  const remaining = (await readRounds()).count;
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
  // Data & About lives under the "更多设置" disclosure on narrow/standard layout.
  await page.click('[data-screen="settings"] details.pref-nav-more summary');
  await page.click('[data-section="7"]');
  await page.waitForFunction(() =>
    document.querySelector('[data-section="7"]')?.getAttribute("aria-current") === "page"
      && document.querySelector('[data-screen="settings"] [data-action="clear"]') !== null,
    undefined, { timeout: 10_000 });
  await requireOwnedOrigin();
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
  console.log({ result: "PASS", origin, roundId: after.round.id, chart,
    clear: "history and full reset cancel preserved/confirm removed", logs, appKeys, screenshot });
  await task.finish({ keep: [] });
  finished = true;
} finally {
  await unlink(configPath).catch(() => {});
  if (!finished) await task.finish({ keep: [] }).catch(() => {});
}
