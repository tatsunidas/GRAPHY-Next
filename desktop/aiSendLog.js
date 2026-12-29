// 外部（この PC 以外）への送信の記録。1 回の送信（または取り消し）を 1 行で CSV に残す。
// 🔴 画像・本文・指示・鍵は書かない。列は下の `LABELS.columns` だけ。利用者が表計算ソフトで開く前提で、UTF-8（BOM 付き）。
// `electron` を import しない。
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FILE_NAME = "ai-sends.csv";
/** 1 世代だけ残して上書きする。暫定値（利用実績で見直す）。 */
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

const LABELS = {
  ja: {
    columns: ["日時", "送り元", "送信先", "画像の出所", "扱い", "大きさ(KB)"],
    sender: { assistant: "アシスタント", plugin: "プラグイン（自己申告）", report: "レポートの下書き" },
    origin: { display: "表示中の画像", paste: "貼り付けた画像", file: "ファイルから添付した画像", video: "添付した動画のコマ", plugin: "プラグインが作った画像", generated: "AI が生成した画像", audio: "音声", reportKeyImage: "レポートのキー画像", unknown: "出所が分からない画像" },
    handling: { "sent-masked": "マスクで塗って送った", "sent-unmasked": "マスク無しで送った", sent: "送った", canceled: "利用者が取り消した" },
  },
  en: {
    columns: ["Time", "Sender", "Destination", "Image source", "Handling", "Size (KB)"],
    sender: { assistant: "Assistant", plugin: "Plugin (self-reported)", report: "Report draft" },
    origin: { display: "Displayed image", paste: "Pasted image", file: "Image attached from a file", video: "Attached video frames", plugin: "Image made by a plugin", generated: "AI-generated image", audio: "Audio", reportKeyImage: "Report key image", unknown: "Image of unknown source" },
    handling: { "sent-masked": "Sent with mask painted", "sent-unmasked": "Sent without mask", sent: "Sent", canceled: "Canceled by user" },
  },
};

/** CSV の 1 マス。式として解釈される先頭文字は無害化し、改行と引用符を処理する。 */
function cell(v) {
  let s = String(v == null ? "" : v).replace(/[\r\n\t]+/g, " ");
  if (/^[=+\-@]/.test(s)) s = `'${s}`;
  return /[",]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function pad(n) {
  return String(n).padStart(2, "0");
}
function localTime(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/**
 * @param {{dir: string, locale?: () => string, now?: () => number, maxBytes?: number}} opts
 */
function createSendLog({ dir, locale = () => "ja", now = Date.now, maxBytes = DEFAULT_MAX_BYTES }) {
  const file = path.join(dir, FILE_NAME);

  /** @param {{sender: string, destination: string, origins: string[], handling: string, bytes: number|null}} o */
  function append(o) {
    try {
      const l = LABELS[locale()] || LABELS.ja;
      fs.mkdirSync(dir, { recursive: true });
      try {
        if (fs.statSync(file).size >= maxBytes) fs.renameSync(file, path.join(dir, `ai-sends.1.csv`));
      } catch {
        /* まだ無い */
      }
      if (!fs.existsSync(file)) fs.writeFileSync(file, `\uFEFF${l.columns.map(cell).join(",")}\r\n`, "utf8");
      const origins = [...new Set(o.origins.map((k) => l.origin[k] || l.origin.unknown))].join(" / ");
      const size = typeof o.bytes === "number" ? Math.max(1, Math.round(o.bytes / 1024)) : "";
      const row = [localTime(new Date(now())), l.sender[o.sender] || o.sender, o.destination, origins, l.handling[o.handling] || o.handling, size];
      fs.appendFileSync(file, `${row.map(cell).join(",")}\r\n`, "utf8");
      return true;
    } catch {
      return false; // 記録できなくても呼び出し側は止めない
    }
  }

  /** フォルダを開く前に、無ければ作る。 */
  function ensureDir() {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  return { append, ensureDir, file };
}

module.exports = { createSendLog, LABELS, FILE_NAME };
