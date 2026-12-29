/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 画像の関門（aiImageGate.js）と付帯情報の除去・送信の記録・鍵なしの承認の検査。
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const { createImageGate } = require("./aiImageGate");
const { stripImage } = require("./aiImageStrip");
const { createSendLog } = require("./aiSendLog");
const { createApprovalStore } = require("./aiKeylessApproval");

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "graphy-egress-"));

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32 ? zlib.crc32(Buffer.concat([head.subarray(4), data])) : 0, 0);
  return Buffer.concat([head, data, crc]);
}
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ihdr = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 0, 0, 0, 0]);
const png = (mark) =>
  Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("tEXt", Buffer.from(`Comment\0${mark}`)), chunk("IDAT", zlib.deflateSync(Buffer.from([0, 0]))), chunk("IEND", Buffer.alloc(0)), Buffer.from("TRAILING")]).toString("base64");
const segment = (marker, data) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
};
const jpeg = Buffer.concat([
  Buffer.from([0xff, 0xd8]),
  segment(0xe0, Buffer.from("JFIF\0")),
  segment(0xe1, Buffer.from("Exif\0\0GPS-SECRET")),
  segment(0xfe, Buffer.from("COMMENT-SECRET")),
  segment(0xdb, Buffer.from([0, 1, 2])),
  segment(0xda, Buffer.from([1, 2])),
  Buffer.from([0x11, 0x22, 0xff, 0x00, 0x33, 0xff, 0xd9]),
  Buffer.from("TRAILING-SECRET"),
]).toString("base64");

test("付帯情報を落とす（PNG の tEXt と末尾、JPEG の Exif・コメントと末尾）。ほかの形式は送らない", () => {
  const p = Buffer.from(stripImage(png("PATIENT-NAME")).base64, "base64");
  assert.equal(p.includes("PATIENT-NAME"), false);
  assert.equal(p.includes("TRAILING"), false);
  assert.equal(p.includes("IDAT"), true);
  const j = Buffer.from(stripImage(jpeg).base64, "base64");
  for (const s of ["GPS-SECRET", "COMMENT-SECRET", "TRAILING-SECRET"]) assert.equal(j.includes(s), false, s);
  assert.deepEqual([...j.subarray(-2)], [0xff, 0xd9]);
  assert.equal(stripImage(Buffer.from("GIF89a-and-more").toString("base64")), null);
  assert.equal(stripImage("QUJD"), null);
});

const OUTSIDE = { label: "院内", host: "10.0.0.5:8080", endpoint: "http://10.0.0.5:8080", plaintext: true, thisPc: false };
const PC = { label: "PC", host: "127.0.0.1:8080", endpoint: "http://127.0.0.1:8080", thisPc: true };

function make(answer = true) {
  const confirms = [];
  const logs = [];
  const gate = createImageGate({
    confirm: async (info) => {
      confirms.push(info);
      if (answer === "throw") throw new Error("boom");
      return answer;
    },
    log: (e) => logs.push(e),
  });
  return { gate, confirms, logs };
}
const req = (extra) => ({ sender: "assistant", sessionId: "s", destination: OUTSIDE, model: "m", instruction: "i", images: [{ base64: png("x"), origin: "file" }], ...extra });

test("この PC の外は確認を出す。承認は true だけ（拒否・例外・不正な返り値では通らない）", async () => {
  for (const answer of [false, "throw", "yes", { ok: true }, null]) {
    const { gate, logs } = make(answer);
    assert.deepEqual(await gate.check(req()), { ok: false, error: "egress-canceled" }, String(answer));
    assert.equal(logs[0].handling, "canceled");
  }
  const ok = make(true);
  const r = await ok.gate.check(req());
  assert.equal(r.ok, true);
  assert.equal(ok.confirms.length, 1);
  assert.equal(Buffer.from(r.images[0].base64, "base64").includes("Comment"), false, "確認に出すのも送るのも除去後");
  assert.equal(ok.confirms[0].images[0].base64, r.images[0].base64);
  assert.equal(ok.logs[0].handling, "sent-unmasked");
});

test("この PC の中は確認も記録もしないが、付帯情報は落とす", async () => {
  const { gate, confirms, logs } = make(false);
  const r = await gate.check(req({ destination: PC }));
  assert.equal(r.ok, true);
  assert.equal(Buffer.from(r.images[0].base64, "base64").includes("Comment"), false);
  assert.equal(confirms.length + logs.length, 0);
});

test("表示中の画像かは中身で確かめる。画面側の display の申告は信じない", async () => {
  const { gate, confirms } = make(true);
  const shown = png("shown");
  gate.noteCapture(shown, { mask: "masked", label: "CT #2" });
  await gate.check(req({ images: [{ base64: shown }, { base64: png("other"), origin: "display" }] }));
  assert.deepEqual(confirms[0].images.map((i) => [i.origin, i.mask]), [["display", "masked"], ["unknown", undefined]]);
});

test("同じ会話・同じ宛先の往復は聞き直さない。今回の添付・別の宛先・会話なしは聞き直す", async () => {
  const { gate, confirms } = make(true);
  await gate.check(req());
  await gate.check(req());
  assert.equal(confirms.length, 1);
  await gate.check(req({ fresh: new Set([0]) }));
  await gate.check(req({ destination: { ...OUTSIDE, endpoint: "http://10.0.0.6:8080" } }));
  await gate.check(req({ sessionId: undefined }));
  await gate.check(req({ sender: "plugin", pluginName: "Art" }));
  await gate.check(req({ sender: "plugin", pluginName: "Art" }));
  assert.equal(confirms.length, 6);
});

test("送信の記録: 列と扱い。画像・本文は書かず、式になる値は無害化する", () => {
  const d = dir();
  const log = createSendLog({ dir: d, locale: () => "ja", now: () => new Date("2026-12-29T01:02:03Z") });
  log.append({ sender: "plugin", destination: "=cmd|calc", origins: ["plugin"], handling: "sent-unmasked", bytes: 2048 });
  const text = fs.readFileSync(log.file, "utf8");
  assert.match(text, /日時,送り元,送信先,画像の出所,扱い,大きさ\(KB\)/);
  assert.equal(/(^|,)=cmd/m.test(text), false);
});

test("鍵なしの承認: 承認した宛先だけ。消えた宛先の承認は残さない。壊れたファイルは未承認", () => {
  const d = dir();
  const s = createApprovalStore({ dir: d });
  assert.equal(s.isApproved("http://10.0.0.5:8080"), false);
  s.approve("http://10.0.0.5:8080");
  assert.equal(createApprovalStore({ dir: d }).isApproved("http://10.0.0.5:8080"), true);
  assert.equal(s.isApproved("http://10.0.0.5:8081"), false);
  s.prune([]);
  assert.equal(s.isApproved("http://10.0.0.5:8080"), false);
  fs.writeFileSync(path.join(d, "ai-keyless-approved.json"), "{broken");
  assert.equal(s.isApproved("http://10.0.0.5:8080"), false);
});
