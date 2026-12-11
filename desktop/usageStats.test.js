const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createUsagePrefs } = require("./usagePrefs");
const { createUsageStats, createUsageRecorder, dayKey } = require("./usageStats");
const { FEATURES, isAllowedFeature } = require("./usageFeatures");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));
const setup = (opts = {}) => {
  const dir = tmp();
  const clock = { now: new Date(2026, 11, 11, 10) };
  const prefs = createUsagePrefs({ file: path.join(dir, "usage.json") });
  const stats = createUsageStats({ file: path.join(dir, "usage-stats.json"), now: () => clock.now, ...opts });
  const record = createUsageRecorder({ prefs, stats, listPluginIds: async () => ["vis-sample"] });
  return { dir, clock, prefs, stats, record };
};

test("既定はオフで、オフの間はファイルを作らない", async () => {
  const s = setup();
  assert.deepEqual(s.prefs.get(), { enabled: false });
  assert.equal(await s.record("tool2d.length"), false);
  assert.equal(fs.existsSync(s.stats.file), false);
});

test("オンにすると日ごとに数える。記録は日付・ID・回数だけ", async () => {
  const s = setup();
  s.prefs.set({ enabled: true });
  for (let i = 0; i < 3; i++) assert.equal(await s.record("tool2d.length"), true);
  await s.record("main.anonymizer");
  await s.record("plugin.vis-sample");
  s.clock.now = new Date(2026, 11, 12, 0, 1);
  await s.record("tool2d.length");
  assert.deepEqual(JSON.parse(fs.readFileSync(s.stats.file, "utf8")), {
    schemaVersion: 1,
    days: { "2026-12-11": { "tool2d.length": 3, "main.anonymizer": 1, "plugin.vis-sample": 1 }, "2026-12-12": { "tool2d.length": 1 } },
  });
  assert.deepEqual(s.stats.summary()[0], { id: "tool2d.length", count: 4 });
  assert.equal(s.stats.csv().split("\n")[0], "date,feature,count");
  assert.ok(s.stats.csv().includes("2026-12-11,plugin.vis-sample,1"));
});

test("列挙に無い文字列・患者名らしい文字列・導入されていないプラグインは捨てる", async () => {
  const s = setup();
  s.prefs.set({ enabled: true });
  for (const bad of ["YAMADA^TARO", "tool2d.YAMADA", "main.1.2.840.113619.2.1", "plugin.YAMADA_TARO", "plugin.", "x".repeat(5000), 5, null, undefined, { id: "main.2d" }]) {
    assert.equal(await s.record(bad), false, String(bad).slice(0, 40));
  }
  assert.equal(fs.existsSync(s.stats.file), false);
  assert.equal(isAllowedFeature("plugin.vis-sample", ["vis-sample"]), true);
  assert.equal(isAllowedFeature("plugin.vis-sample", []), false);
  assert.ok(FEATURES.length > 40 && new Set(FEATURES).size === FEATURES.length);
});

test("プラグインの一覧が取れないときは、プラグインは数えない（他は数える）", async () => {
  const s = setup();
  s.prefs.set({ enabled: true });
  const record = createUsageRecorder({ prefs: s.prefs, stats: s.stats, listPluginIds: async () => Promise.reject(new Error("down")) });
  assert.equal(await record("plugin.vis-sample"), false);
  assert.equal(await record("main.2d"), true);
});

test("400 日より古い日と、大きさの上限を超える分は、古い日から消す", () => {
  const s = setup();
  s.clock.now = new Date(2025, 0, 1);
  s.stats.add("main.2d");
  s.clock.now = new Date(2026, 11, 11);
  s.stats.add("main.2d");
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(s.stats.file, "utf8")).days), [dayKey(s.clock.now)]);

  const small = setup({ maxBytes: 120 });
  for (let d = 1; d <= 5; d++) {
    small.clock.now = new Date(2026, 11, d);
    small.stats.add("main.2d");
  }
  const days = Object.keys(JSON.parse(fs.readFileSync(small.stats.file, "utf8")).days);
  assert.ok(fs.statSync(small.stats.file).size <= 120);
  assert.equal(days.at(-1), "2026-12-05");
  assert.ok(!days.includes("2026-12-01"));
});

test("壊れた設定はオフ。読めない記録は上書きせず、消すと再開する", async () => {
  const s = setup();
  for (const text of ["{", '{"enabled":"yes"}', "null"]) {
    fs.writeFileSync(path.join(s.dir, "usage.json"), text);
    assert.deepEqual(s.prefs.get(), { enabled: false }, text);
    assert.equal(s.prefs.readError(), "corrupt", text);
  }
  assert.throws(() => s.prefs.set({ enabled: 1 }));
  assert.throws(() => s.prefs.set({ enabled: true, other: 1 }));
  s.prefs.set({ enabled: true });
  fs.writeFileSync(s.stats.file, '{"schemaVersion":1,"days":{"2026-12-11":{"YAMADA^TARO":1}}}');
  assert.equal(s.stats.readError(), "corrupt");
  assert.equal(await s.record("main.2d"), false);
  assert.ok(fs.readFileSync(s.stats.file, "utf8").includes("YAMADA"));
  assert.deepEqual(s.stats.summary(), []);
  s.stats.clear();
  assert.equal(await s.record("main.2d"), true);
});

test("使用回数のモジュールは、通信の手段を読み込まない", () => {
  for (const f of ["usageStats.js", "usagePrefs.js", "usageFeatures.js"]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.doesNotMatch(src, /require\(\s*["'](node:)?(net|http|https|http2|dgram|tls|dns|undici|electron)["']|\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b|import\s*\(/, f);
  }
});
