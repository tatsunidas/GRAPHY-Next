// 機能の使用回数（userData/usage-stats.json）。日付と機能の ID と回数だけを持つ。electron に依存しない純モジュール。
// 🔴 外へ送らない: このモジュールは通信の手段を持たない（テストが確かめる）。
const fs = require("node:fs");
const path = require("node:path");

const { isAllowedFeature, pluginIdOf } = require("./usageFeatures");

const KEEP_DAYS = 400; // 年ごとの比較に 13 か月が要る
const MAX_BYTES = 2 * 1024 * 1024;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ID_RE = /^(tool2d|main|plugin)\.[A-Za-z0-9_.-]{1,80}$/;

/** 端末の現地日付。 */
function dayKey(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const daysBefore = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() - n);

function parse(text) {
  const j = JSON.parse(text);
  if (j.schemaVersion !== 1 || !j.days || typeof j.days !== "object") throw new Error("shape");
  for (const [day, counts] of Object.entries(j.days)) {
    if (!DATE_RE.test(day) || !counts || typeof counts !== "object") throw new Error("shape");
    for (const [id, n] of Object.entries(counts)) if (!ID_RE.test(id) || !Number.isInteger(n) || n < 1) throw new Error("shape");
  }
  return j;
}

function createUsageStats({ file, now = () => new Date(), maxBytes = MAX_BYTES }) {
  function load() {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      if (e && e.code === "ENOENT") return { data: { schemaVersion: 1, days: {} }, error: null };
      return { data: null, error: "unreadable" };
    }
    try {
      return { data: parse(text), error: null };
    } catch {
      return { data: null, error: "corrupt" };
    }
  }

  function save(data) {
    const oldest = dayKey(daysBefore(now(), KEEP_DAYS - 1));
    for (const day of Object.keys(data.days)) if (day < oldest) delete data.days[day];
    let text = JSON.stringify(data);
    for (const day of Object.keys(data.days).sort()) {
      if (Buffer.byteLength(text) <= maxBytes || Object.keys(data.days).length <= 1) break;
      delete data.days[day];
      text = JSON.stringify(data);
    }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, text, "utf8");
    fs.renameSync(`${file}.tmp`, file);
  }

  return {
    file,
    readError: () => load().error,
    /** 今日の回数を 1 増やす。読めない記録は上書きしない。呼び出し側は止めない。 */
    add(id) {
      try {
        const { data } = load();
        if (!data) return false;
        const day = dayKey(now());
        const counts = data.days[day] || (data.days[day] = {});
        counts[id] = (counts[id] || 0) + 1;
        save(data);
        return true;
      } catch (e) {
        console.warn("[usage] could not record:", e && e.code);
        return false;
      }
    },
    /** 直近 days 日の、機能ごとの合計（多い順）。 */
    summary(days = 30) {
      const { data } = load();
      if (!data) return [];
      const from = dayKey(daysBefore(now(), days - 1));
      const total = new Map();
      for (const [day, counts] of Object.entries(data.days)) {
        if (day < from) continue;
        for (const [id, n] of Object.entries(counts)) total.set(id, (total.get(id) || 0) + n);
      }
      return [...total].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
    },
    /** 記録の全部を CSV にする（日付,機能 ID,回数）。 */
    csv() {
      const { data } = load();
      const lines = ["date,feature,count"];
      for (const day of Object.keys(data ? data.days : {}).sort()) {
        for (const id of Object.keys(data.days[day]).sort()) lines.push(`${day},${id},${data.days[day][id]}`);
      }
      return `${lines.join("\n")}\n`;
    },
    clear() {
      fs.rmSync(file, { force: true });
    },
  };
}

/** 記録の受け口: オフなら何もしない。列挙に無い ID・導入されていないプラグインの ID は捨てる。 */
function createUsageRecorder({ prefs, stats, listPluginIds }) {
  let known = [];
  return async function record(id) {
    if (!prefs.get().enabled) return false;
    const plugin = pluginIdOf(id);
    if (plugin !== null && !known.includes(plugin)) known = (await listPluginIds().catch(() => null)) || [];
    if (!isAllowedFeature(id, known)) return false;
    return stats.add(id);
  };
}

module.exports = { createUsageStats, createUsageRecorder, dayKey, KEEP_DAYS };
