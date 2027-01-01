// AI へ画像を送る全経路が通る関門。aiGateway が、電文を組む直前にここを呼ぶ（アシスタントの会話・画像生成・プラグイン）。
//
// やること:
//   - 画像の付帯情報を落とす（aiImageStrip.js。落とせない形式は送らない）
//   - この PC（ループバック）以外への送信は、本体の窓で利用者に確かめる
//   - 送った・取り消したを記録する（aiSendLog.js。画像と本文は書かない）
// 画像の出所は画面側の申告を信じない。「表示中の画像」は、main が 2D 窓から受け取った画像と中身が一致するものだけ。
// `electron` を import しない（窓と記録は注入する）。
"use strict";

const crypto = require("node:crypto");
const { stripImage } = require("./aiImageStrip");

/** 画面側が申告してよい出所。これ以外（"display" の申告を含む）は「分からない」にする。 */
const CLAIMABLE = new Set(["paste", "file", "video", "generated"]);
/** 覚えておく表示中の画像・会話の承認の上限（古いものから捨てる）。 */
const MAX_CAPTURES = 64;
const MAX_SESSIONS = 32;

const hashOf = (base64) => crypto.createHash("sha256").update(base64).digest("hex");

/**
 * @param {{confirm: (info: object) => Promise<boolean>, log: (entry: object) => void}} deps
 */
function createImageGate({ confirm, log }) {
  /** hash → {mask, label, burnedIn, burnedInUnknown} */
  const captures = new Map();
  /** sessionId → Set(`${endpoint}|${hash}`)。同じ会話で同じ宛先へ承認済みの画像（往復で再び送る分）を聞き直さない。 */
  const approved = new Map();

  function trim(map, max) {
    while (map.size > max) map.delete(map.keys().next().value);
  }

  /** main が 2D 窓から受け取った表示中の画像。 */
  function noteCapture(base64, info) {
    const h = hashOf(base64);
    captures.delete(h);
    captures.set(h, {
      mask: info && ["masked", "none", "not-applied"].includes(info.mask) ? info.mask : "not-applied",
      label: info && typeof info.label === "string" ? info.label.slice(0, 120) : "",
      burnedIn: !!(info && info.burnedIn),
      burnedInUnknown: !!(info && info.burnedInUnknown),
    });
    trim(captures, MAX_CAPTURES);
  }

  function describe(sender, image) {
    // レポートの下書き: 画面が「レポートのキー画像」と申告する。マスクの状態も申告で、警告を出す向きにだけ使う
    if (sender === "report") {
      return {
        origin: "reportKeyImage",
        mask: ["masked", "none", "not-applied"].includes(image.mask) ? image.mask : "not-applied",
        label: typeof image.label === "string" ? image.label.slice(0, 120) : "",
        burnedIn: image.burnedIn === true,
        burnedInUnknown: image.burnedInUnknown === true,
      };
    }
    const hit = captures.get(hashOf(image.base64));
    if (hit) return { origin: "display", ...hit };
    if (sender === "plugin") return { origin: "plugin" };
    return { origin: CLAIMABLE.has(image.origin) ? image.origin : "unknown" };
  }

  function handlingOf(infos) {
    // キー画像はマスクの有無を本体が確かめられないので「送った」とだけ書く
    if (infos.every((i) => i.origin === "reportKeyImage")) return "sent";
    return infos.every((i) => i.origin === "display" && i.mask === "masked") ? "sent-masked" : "sent-unmasked";
  }

  /**
   * @param {{sender: "assistant"|"plugin"|"report", pluginName?: string, sessionId?: string,
   *          destination: {label: string, host: string, endpoint: string, plaintext?: boolean, thisPc: boolean},
   *          model: string, instruction: string, images: {base64: string, origin?: string}[], fresh?: Set<number>}} req
   * @returns {Promise<{ok: true, images: {base64: string, mimeType: string}[]} | {ok: false, error: string}>}
   *   `fresh` は今回の利用者の発言に付いた画像の添字。これは過去に承認した中身でも必ず聞き直す。
   */
  async function check(req) {
    const dest = req.destination;
    const infos = [];
    const stripped = [];
    for (const image of req.images) {
      const s = stripImage(image.base64);
      if (!s) return { ok: false, error: "unsupported-image" };
      stripped.push(s);
      infos.push(describe(req.sender, image));
    }
    if (dest.thisPc === true) return { ok: true, images: stripped };

    const session = req.sender === "assistant" && req.sessionId ? req.sessionId : null;
    const keys = req.images.map((im) => `${dest.endpoint}|${hashOf(im.base64)}`);
    const known = (session && approved.get(session)) || new Set();
    const fresh = req.fresh || new Set();
    const needs = !session || keys.some((k, i) => fresh.has(i) || !known.has(k));
    const entry = {
      sender: req.sender,
      destination: `${dest.label} (${dest.host})`,
      origins: infos.map((i) => i.origin),
    };
    const bytes = stripped.reduce((n, s) => n + Buffer.byteLength(s.base64, "base64"), 0);

    if (needs) {
      let ok = false;
      try {
        ok =
          (await confirm({
            sender: req.sender,
            pluginName: req.pluginName,
            destination: { label: dest.label, host: dest.host, plaintext: dest.plaintext === true },
            model: req.model,
            instruction: req.instruction,
            images: stripped.map((s, i) => ({ ...s, ...infos[i] })),
          })) === true;
      } catch {
        ok = false;
      }
      if (!ok) {
        log({ ...entry, handling: "canceled", bytes: null });
        return { ok: false, error: "egress-canceled" };
      }
      if (session) {
        const set = approved.get(session) || new Set();
        for (const k of keys) set.add(k);
        approved.delete(session);
        approved.set(session, set);
        trim(approved, MAX_SESSIONS);
      }
    }
    log({ ...entry, handling: handlingOf(infos), bytes });
    return { ok: true, images: stripped };
  }

  /** 音声の送信は確認を画面側が取る（最初の 1 回）。ここでは記録だけ。 */
  function noteAudio(destination, bytes) {
    if (destination.thisPc === true) return;
    log({ sender: "assistant", destination: `${destination.label} (${destination.host})`, origins: ["audio"], handling: "sent", bytes });
  }

  return { check, noteCapture, noteAudio };
}

module.exports = { createImageGate };
