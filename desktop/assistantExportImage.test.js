// `node --test`。アシスタントの画像書き出し依頼: 依頼元の固定・引数検査・結果の射影。
const test = require("node:test");
const assert = require("node:assert");
const { ASSISTANT_CLIENT, prepare, project } = require("./assistantExportImage");

test("client は main が固定し、レンダラが渡した client・余計な項目は使わない", () => {
  const r = prepare({ kind: "exportImage", client: "evil", params: { content: "pixels", range: "series", format: "tiff", roi: true } });
  assert.equal(r.cmd.client, ASSISTANT_CLIENT);
  assert.equal(r.cmd.client, "AI アシスタント");
  assert.deepEqual(r.cmd.params, { content: "pixels", range: "series", format: "tiff", roi: true });
  assert.deepEqual(Object.keys(r.cmd).sort(), ["client", "kind", "params"]);
  assert.equal(prepare({ kind: "exportImage" }).cmd.client, ASSISTANT_CLIENT);
});

test("不正な引数は拒否する（負例）", () => {
  for (const params of [{ path: "/tmp/x" }, { quality: 90 }, { format: "bmp" }, { content: "x" }, { roi: "yes" }, { scale: 2 }, [], "s"]) {
    assert.ok(prepare({ kind: "exportImage", params }).error, JSON.stringify(params));
  }
});

test("結果は固定の 11 項目だけ（パス・患者名は通さない）", () => {
  const r = project({ ok: true, data: { saved: true, format: "png", content: "screen", range: "current", count: 1, width: 512, height: 512, containsPatientText: false, pixelSpacingWritten: true, containsPatientHeader: false, dicomDisplay: null, path: "/home/u/PATIENT^NAME.png", fileName: "x.png", pixels: "AAAA" } });
  assert.deepEqual(Object.keys(r.exported).sort(), "saved,format,content,range,count,width,height,containsPatientText,pixelSpacingWritten,containsPatientHeader,dicomDisplay".split(",").sort());
  assert.ok(!JSON.stringify(r).includes("PATIENT"));
  assert.ok(!JSON.stringify(r).includes("/home"));
});

test("dicom: format・dicomDisplay を通し、結果は患者ヘッダあり・表示状態だけ（パスは通さない）。不正な dicomDisplay は拒否（負例）", () => {
  const r = prepare({ kind: "exportImage", client: "x", params: { format: "dicom", dicomDisplay: "keep", range: "series" } });
  assert.deepEqual(r.cmd.params, { format: "dicom", dicomDisplay: "keep", range: "series" });
  for (const params of [{ dicomDisplay: "burn" }, { dicomDisplay: true }, { format: "DICOM" }]) assert.ok(prepare({ kind: "exportImage", params }).error, JSON.stringify(params));
  const out = project({ ok: true, data: { saved: true, format: "dicom", content: null, range: "series", count: 43, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: true, dicomDisplay: "keep", path: "/home/u/PT^X" } });
  assert.deepEqual(out.exported, { saved: true, format: "dicom", content: null, range: "series", count: 43, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: true, dicomDisplay: "keep" });
  assert.ok(!JSON.stringify(out).includes("PT^X"));
});

test("失敗は固定の語だけ。未知の文言は export-failed に丸める", () => {
  assert.deepEqual(project({ ok: false, error: "declined" }), { ok: false, error: "declined" });
  assert.deepEqual(project({ ok: false, error: "C:\\Users\\PATIENT^NAME\\x" }), { ok: false, error: "export-failed" });
  assert.deepEqual(project(null), { ok: false, error: "export-failed" });
});
