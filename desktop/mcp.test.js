// `node --test`。設計: roadmap fw/mcp-server-design.md。MCP の設定・監査・射影・ツールの純ロジック。
// 検査は正例（通る）と負例（落ちる）の両方を持つ。患者情報の検査は、先に「オンでは出る」ことを確かめてから「オフでは出ない」を見る。
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { createMcpPrefs, confirmationsFor, pluginAdditions } = require("./mcpPrefs");
const { buildRecord, createMcpAudit } = require("./mcpAudit");
const { createProjector } = require("./mcpProjection");
const T = require("./mcpTools");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "graphy-mcp-"));

// ---- 設定 ----
test("prefs: 既定はすべてオフ。保存して読み戻せる", () => {
  const file = path.join(tmpDir(), "mcp.json");
  const p = createMcpPrefs({ file });
  assert.deepEqual(p.get(), { enabled: false, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false, allowViewerCapture: false, allowDbTransfer: false, allowPacsQuery: false, allowDicomSend: false, allowRecipeRun: false, pluginTools: [] });
  p.set({ enabled: true });
  assert.deepEqual(createMcpPrefs({ file }).get(), { enabled: true, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false, allowViewerCapture: false, allowDbTransfer: false, allowPacsQuery: false, allowDicomSend: false, allowRecipeRun: false, pluginTools: [] });
});

test("prefs: 負例 — 壊れた保存・未知のキー・真偽値以外は、既定に戻す／例外", () => {
  const file = path.join(tmpDir(), "mcp.json");
  fs.writeFileSync(file, "{not json");
  const p = createMcpPrefs({ file });
  assert.deepEqual(p.get(), { enabled: false, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false, allowViewerCapture: false, allowDbTransfer: false, allowPacsQuery: false, allowDicomSend: false, allowRecipeRun: false, pluginTools: [] });
  assert.equal(p.readError(), "corrupt");
  fs.writeFileSync(file, JSON.stringify({ enabled: "yes" }));
  assert.equal(p.readError(), "corrupt");
  assert.equal(p.get().enabled, false);
  assert.throws(() => p.set({ nope: true }), /unknown key/);
  assert.throws(() => p.set({ enabled: 1 }), /boolean/);
});

test("prefs: confirmationsFor — オンにするキーだけを、確認の順に返す（オフにする・変わらない変更は確認しない）", () => {
  const off = { enabled: false, includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false };
  assert.deepEqual(confirmationsFor(off, { enabled: true }), ["enabled"]);
  assert.deepEqual(confirmationsFor(off, { allowAnalysis: true, enabled: true, includePhi: true }), ["enabled", "includePhi", "allowAnalysis"]);
  assert.deepEqual(confirmationsFor({ ...off, enabled: true }, { enabled: true }), []); // すでにオン
  assert.deepEqual(confirmationsFor({ ...off, includePhi: true }, { includePhi: false }), []); // 安全側へ戻すだけ
  assert.deepEqual(confirmationsFor(off, { enabled: "true", unknown: true }), []); // 真偽値以外・未知のキーは対象外（set が例外にする）
  assert.deepEqual(confirmationsFor(off, null), []);
});

// ---- 監査 ----
test("audit: 負例 — 許可リスト以外（引数・結果・患者情報・トークン）は出力に現れない", () => {
  const dirty = { event: "call", tool: "search_studies", outcome: "ok", bytes: 120, includePhi: false, client: "claude-ai", args: { patientName: "山田太郎" }, result: "山田太郎 MRN123", token: "SECRET-TOKEN" };
  const s = JSON.stringify(buildRecord(dirty));
  for (const leak of ["山田", "MRN123", "SECRET-TOKEN"]) assert.equal(s.includes(leak), false, leak);
  assert.equal(buildRecord(dirty).tool, "search_studies");
});

test("audit: 結果の符号は大文字・: を含めてそのまま残る（読める）。文字種の外・長すぎるものは捨てる／置き換える", () => {
  for (const code of ["phi-disabled:patientName", "bad-arg:radiusXmm", "unknown-arg:approved", "roi-off-slice", "viewer-failed", "ok"]) {
    assert.equal(buildRecord({ tool: "search_studies", outcome: code }).outcome, code, code);
  }
  for (const bad of ["a b", "患者名", "a/b", "a;b", "x\ny", "", "y".repeat(41), null, 5]) {
    assert.equal(buildRecord({ outcome: bad }).outcome, "other", JSON.stringify(bad));
  }
});

test("audit: クライアント名は制御文字を除いて 64 文字に切る。ツール名の形が違えば捨てる", () => {
  const r = buildRecord({ tool: "a b;rm", outcome: "ok", client: `x\u0000\n${"y".repeat(100)}` });
  assert.equal(r.tool, undefined);
  assert.equal(r.client.length, 64);
  assert.equal(/[\u0000\n]/.test(r.client), false);
});

test("audit: 書けて、上限で 1 世代に回る。書き込み失敗は呼び出しへ影響しない", () => {
  const file = path.join(tmpDir(), "mcp-audit.jsonl");
  const a = createMcpAudit({ file, maxBytes: 200 });
  for (let i = 0; i < 10; i++) a.append({ tool: "get_status", outcome: "ok", bytes: i });
  assert.ok(fs.existsSync(`${file}.1`));
  assert.doesNotThrow(() => createMcpAudit({ file: path.join(file, "x", "y") }).append({ tool: "t" }));
});

// ---- 射影 ----
const STUDY = { studyInstanceUid: "1.2.840.113619.2.55.3.1", patientId: "MRN12345", patientName: "YAMADA^TARO", studyDate: "20260101", studyDescription: "Head CT YAMADA", modality: "CT", modalities: ["CT"], numberOfInstances: 120, numberOfFrames: 0, accessionNumber: "ACC9981" };
const PHI_VALUES = ["MRN12345", "YAMADA", "20260101", "ACC9981", "1.2.840.113619.2.55.3.1"];

test("projection: 正例（先に確認）— includePhi=true では患者情報が出る", () => {
  const P = createProjector({ includePhi: true });
  const s = JSON.stringify(P.study(STUDY));
  for (const v of ["MRN12345", "YAMADA^TARO", "20260101", "1.2.840.113619.2.55.3.1"]) assert.ok(s.includes(v), v);
});

test("projection: 負例 — includePhi=false では患者名・ID・日付・Accession・生 UID が出ない。札になり、解決できる", () => {
  const P = createProjector({ includePhi: false });
  const out = P.study(STUDY);
  const s = JSON.stringify(out);
  for (const v of PHI_VALUES) assert.equal(s.includes(v), false, v);
  assert.match(out.study, /^st_[0-9a-f]{16}$/);
  assert.equal(out.subject, "S001");
  assert.equal(P.resolve("study", out.study), STUDY.studyInstanceUid);
  assert.equal(P.study({ ...STUDY, studyInstanceUid: "1.2.3.4.5" }).subject, "S001"); // 同じ患者は同じ記号
  assert.equal(P.study({ ...STUDY, patientId: "OTHER-ID" }).subject, "S002");
});

test("projection: 負例 — 生の UID をクライアントが渡しても解決しない（札だけが通る）", () => {
  const P = createProjector({ includePhi: false });
  P.study(STUDY);
  assert.equal(P.resolve("study", STUDY.studyInstanceUid), null);
  assert.equal(P.resolve("study", "st_0000000000000000"), null);
  assert.equal(createProjector({ includePhi: true }).resolve("study", "../etc"), null);
});

test("projection: 札は別の接続（鍵）では解決しない", () => {
  const a = createProjector({ includePhi: false });
  const b = createProjector({ includePhi: false });
  const h = a.study(STUDY).study;
  assert.equal(b.resolve("study", h), null);
});

test("projection: タグは許可リストだけ。患者情報のタグ・シーケンスの中・画素は出ない", () => {
  const rows = [
    { depth: 0, tag: "(0010,0010)", name: "PatientName", vr: "PN", value: "YAMADA^TARO" },
    { depth: 0, tag: "(0028,0010)", name: "Rows", vr: "US", value: "512" },
    { depth: 1, tag: "(0028,0011)", name: "Columns", vr: "US", value: "512" },
    { depth: 0, tag: "(7FE0,0010)", name: "PixelData", vr: "OW", value: "..." },
    { depth: 0, tag: "(0008,0050)", name: "AccessionNumber", vr: "SH", value: "ACC9981" },
  ];
  const off = createProjector({ includePhi: false }).tags(rows);
  assert.deepEqual(off.map((r) => r.tag), ["00280010"]);
  const on = createProjector({ includePhi: true }).tags(rows).map((r) => r.tag);
  assert.ok(on.includes("00100010") && on.includes("00080050")); // オンでは患者情報のタグも出る（先に確認）
  assert.equal(on.includes("7FE00010"), false); // どちらでも画素は返さない
  assert.equal(on.includes("00280011"), false); // シーケンスの中は返さない
});

test("projection: guard — 通った患者の値が出力に残っていたら例外（射影の書き漏れの備え）", () => {
  const P = createProjector({ includePhi: false });
  P.study(STUDY);
  assert.throws(() => P.guard({ note: "see YAMADA^TARO" }), /phi-leak/);
  assert.doesNotThrow(() => P.guard({ modality: "CT" }));
  assert.doesNotThrow(() => createProjector({ includePhi: true }).guard({ note: "anything" }));
});

test("projection: deep — 患者キーを落とし、UID を札にする（形が一定でない応答）", () => {
  const P = createProjector({ includePhi: false });
  const out = P.deep({ jobId: "j1", state: "done", patientName: "YAMADA^TARO", result: { studyInstanceUid: "1.2.840.113619.2.55.3.9", features: { mean: 1.5 }, label: "YAMADA" }, version: "0.6.3" });
  const s = JSON.stringify(out);
  assert.equal(s.includes("YAMADA"), false);
  assert.equal(s.includes("1.2.840.113619.2.55.3.9"), false);
  assert.equal(out.version, "0.6.3"); // 版の文字列は UID と取り違えない
  assert.equal(out.result.features.mean, 1.5);
});

// ---- ツール ----
const OFF = { includePhi: false, allowAnalysis: false, allowViewerControl: false, allowViewerEdit: false, allowViewerCapture: false };
const ON = { includePhi: true, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, allowViewerCapture: true, allowDbTransfer: true, allowPacsQuery: true, allowDicomSend: true, allowRecipeRun: true };

test("tools: listTools — 解析がオフなら analysis は出ない。患者情報がオフなら患者名の引数も出ない", () => {
  const names = (prefs) => T.listTools(prefs).map((t) => t.name);
  assert.equal(names(OFF).includes("radiomics_submit"), false);
  assert.ok(names(ON).includes("radiomics_submit"));
  const search = (prefs) => T.listTools(prefs).find((t) => t.name === "search_studies").inputSchema.properties;
  assert.equal("patientName" in search(OFF), false);
  assert.ok("patientName" in search(ON));
});

test("tools: 負例 — 解析オフで analysis を呼ぶと要求を作らない。患者名の引数も落とす", () => {
  const P = createProjector({ includePhi: false });
  assert.deepEqual(T.buildRequest("radiomics_status", { jobId: "j1" }, { projector: P, prefs: OFF }), { error: "analysis-disabled" });
  assert.deepEqual(T.buildRequest("search_studies", { patientName: "x" }, { projector: P, prefs: OFF }), { error: "phi-disabled:patientName" });
  assert.deepEqual(T.buildRequest("radiomics_status", { jobId: "j1" }, { projector: P, prefs: ON }).path, "/api/radiomics/features/jobs/j1");
});

test("tools: 負例 — 未知のツール・未知の引数・必須の欠け・型違い・札でない値は要求を作らない", () => {
  const P = createProjector({ includePhi: false });
  const ctx = { projector: P, prefs: OFF };
  assert.equal(T.buildRequest("delete_study", {}, ctx).error, "unknown-tool");
  assert.equal(T.buildRequest("list_albums", { x: 1 }, ctx).error, "unknown-arg:x");
  assert.equal(T.buildRequest("list_series", {}, ctx).error, "missing-arg:study");
  assert.equal(T.buildRequest("list_album_studies", { albumId: "1" }, ctx).error, "bad-arg:albumId");
  assert.equal(T.buildRequest("list_album_studies", { albumId: -1 }, ctx).error, "bad-arg:albumId");
  assert.equal(T.buildRequest("list_series", { study: "1.2.840.113619.2.55.3.1" }, ctx).error, "unknown-handle:study");
  assert.equal(T.buildRequest("list_series", { study: "../../api/dbadmin" }, ctx).error, "unknown-handle:study");
});

test("tools: 正例 — 札から backend の要求が組める（UID に戻る）", () => {
  const P = createProjector({ includePhi: false });
  const st = P.study(STUDY).study;
  const se = P.series({ seriesInstanceUid: "1.2.840.113619.2.55.3.1.7" }).series;
  const r = T.buildRequest("get_series_layout", { study: st, series: se }, { projector: P, prefs: OFF });
  assert.equal(r.path, "/api/studies/1.2.840.113619.2.55.3.1/series/1.2.840.113619.2.55.3.1.7/layout");
  const sub = T.buildRequest("radiomics_submit", { study: st, sourceSeries: se, maskSeries: se, recompute: true }, { projector: P, prefs: ON });
  assert.equal(sub.method, "POST");
  assert.equal(sub.body.recompute, true);
});

test("tools: checkBackendCall — 許可リストの外・拒否リスト・経路の細工は通さない", () => {
  const ok = (m, p) => T.checkBackendCall(m, p).ok;
  assert.equal(ok("GET", "/api/albums"), true);
  assert.equal(ok("POST", "/api/radiomics/features/jobs"), true);
  for (const [m, p] of [
    ["DELETE", "/api/studies/1.2.3.4"],
    ["GET", "/api/internal/compute/egress/x/decision"],
    ["POST", "/api/dbadmin/tags/apply"],
    ["GET", "/api/instances/1.2.3.4/file"],
    ["POST", "/api/dicom/send"],
    ["POST", "/api/dicom/send/jobs"],
    ["GET", "/api/dicom/send/jobs/00000000-0000-0000-0000-000000000000"],
    ["POST", "/api/dicom/send/jobs/00000000-0000-0000-0000-000000000000/cancel"],
    ["GET", "/api/patients"],
    ["GET", "/api/albums/../internal/x"],
    ["GET", "/api/albums?x=1"],
    ["GET", "/api/settings"],
    ["DELETE", "/api/radiomics/features/jobs/j1"],
    ["POST", "/api/compute/jobs/j1/cancel"],
  ]) assert.equal(ok(m, p), false, `${m} ${p}`);
  // 拒否リストは許可リストより優先（許可リストに誤って足しても通さない）
  T.ALLOWED.push(["GET", /^\/api\/settings$/]);
  try {
    assert.equal(ok("GET", "/api/settings"), false);
  } finally {
    T.ALLOWED.pop();
  }
});

test("tools: すべてのツールが、組み立てた要求を checkBackendCall に通す（登録表と許可リストの食い違いを検出）", () => {
  const P = createProjector({ includePhi: true });
  const U = "1.2.840.1.2.3.4";
  const args = { sigmaMm: 1, threshold: 300, objectId: "mesh-3", study: U, series: U, instance: U, sourceSeries: U, maskSeries: U, albumId: 1, jobId: "j1", center: 40, width: 400, name: "lung", index: 3, state: "open", cols: 2, tool: "zoom", orientation: "coronal", shape: "ellipse", u: 0.5, v: 0.5, radiusXmm: 20, radiusYmm: 10, points: [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]], mask: "m1", point: "p1", side: "outside", value: -1000, axis: "SI", polygon: [[0, 0], [10, 0], [10, 10]], mode: "inside" };
  for (const t of T.TOOLS) {
    const a = {};
    for (const k of t.inputSchema.required) a[k] = args[k];
    if (t.name === "apply_3d_shading_preset" || t.name === "apply_3d_preset") a.id = "abcd1234"; // id か name のどちらか 1 つが要る
    if (t.name === "set_3d_render_mode") a.mode = "surface"; // mode の enum がツールごとに違う（cut_3d_volume は inside/outside）
    if (t.name === "set_3d_label_coloring") a.enabled = true; // enabled か outside のどちらか 1 つが要る
    if (t.name === "set_3d_clip_box") a.sizeMm = [1, 1, 1]; // 中心か大きさのどちらかが要る
    if (t.name === "set_endoscopy_view") a.arcMm = 1; // 位置か向きのどちらかが要る
    if (t.name === "create_contour_roi") a.shape = "polygon"; // shape の enum がツールごとに違う
    if (t.name === "echo_dicom_destination") a.destination = `ae_${"0".repeat(16)}`;
    if (t.name === "db_copy_submit") a.studies = [U];
    if (t.name === "db_transfer_status") a.jobId = `dbj_${"0".repeat(32)}`;
    if (t.name === "export_dicom_studies" || t.name === "export_anonymized_dicom") a.studies = [U];
    if (t.name === "export_anonymized_dicom") a.profile = "basic";
    if (t.name === "dicom_io_status" || t.name === "dicom_io_cancel") a.jobId = `dio_${"0".repeat(32)}`;
    if (t.name === "pacs_find_studies") Object.assign(a, { destination: `ae_${"0".repeat(16)}`, studyDateFrom: "20260101" });
    if (t.name === "pacs_find_series") a.pacsStudy = `qs_${"0".repeat(16)}`;
    if (t.name === "pacs_retrieve_submit") a.items = [`qs_${"0".repeat(16)}`];
    if (t.name === "send_dicom_studies") Object.assign(a, { destination: `ae_${"0".repeat(16)}`, studies: [U] });
    if (t.name === "dicom_send_status" || t.name === "dicom_send_cancel") a.jobId = `dsj_${"0".repeat(32)}`;
    if (t.name === "run_recipe") a.recipe = `rc_${"0".repeat(16)}`;
    if (t.name === "recipe_run_status" || t.name === "recipe_run_cancel") a.runId = `rr_${"0".repeat(32)}`;
    if (t.name === "pacs_retrieve_status" || t.name === "pacs_retrieve_cancel") a.jobId = `prj_${"0".repeat(32)}`;
    if (t.name === "compute_roi_series_table") Object.assign(a, { study: U, series: [U] });
    if (t.name === "compute_rt_dvh") a.doseSeries = a.series ?? U;
    if (t.name === "compute_rt_gamma") Object.assign(a, { referenceSeries: a.series ?? U, evaluatedSeries: a.series ?? U, doseDifferencePercent: 3, distanceToAgreementMm: 3, normalization: "global" });
    const r = T.buildRequest(t.name, a, { projector: P, prefs: ON });
    assert.equal(r.error, undefined, `${t.name}: ${r.error}`);
    // 2D ビューア窓から読むツールは backend の要求でなく、固定の kind だけを返す（それ以外の kind は作れない）
    if (t.via === "main") {
      assert.deepEqual(Object.keys(r), ["main"], t.name); // backend の要求は作らない
    } else if (t.via === "viewer") {
      assert.deepEqual(Object.keys(r), ["viewer"], t.name);
      assert.ok(T.VIEWER_KINDS.includes(r.viewer.kind), `${t.name}: ${r.viewer.kind}`);
      if (r.viewer.kind === "action") assert.ok(T.VIEWER_ACTIONS.includes(r.viewer.id) || T.VIEWER_WRITE_ACTIONS.includes(r.viewer.id), `${t.name}: ${r.viewer.id}`);
    } else {
      assert.ok(r.method && r.path, t.name);
    }
  }
});

test("tools: ビューア系の読み取り— 引数なし", () => {
  assert.deepEqual([...T.VIEWER_KINDS].sort(), ["action", "apply3dPreset", "apply3dShading", "captureView", "create3dThresholdSurface", "cut3d", "exportImage", "get3dState", "getEndoState", "getMeasurements", "getPaintedRois", "getPhaseMatrix", "getRefPoints", "getState", "list3dPresets", "list3dShading", "maskReplace", "pluginTool", "remove3dThresholdSurface", "reset3d", "roiSeriesTable", "rtDvh", "rtGamma", "save3dCutSeg", "saveSc", "set3dClipBox", "set3dLabelColoring", "set3dPhase", "set3dRenderMode", "set3dSmoothing", "setEndoView", "simplify3dSurface", "undo", "undo3d"]);
  const read = T.TOOLS.filter((t) => t.via === "viewer" && t.effect === "read");
  assert.deepEqual(read.map((t) => t.name).sort(), ["get_3d_state", "get_endoscopy_state", "get_measurements", "get_phase_matrix", "get_viewer_state", "list_3d_presets", "list_3d_shading_presets", "list_painted_rois", "list_reference_points"]);
  for (const t of read) {
    assert.deepEqual(t.inputSchema.properties, {}, t.name);
    assert.ok(T.VIEWER_KINDS.includes(t.viewerKind), t.name);
  }
  // 解析も表示操作もオフでも、読み取りなので一覧に出る
  const names = T.listTools({ allowAnalysis: false, includePhi: false, allowViewerControl: false }).map((t) => t.name);
  assert.ok(names.includes("get_viewer_state") && names.includes("get_measurements"));
  // 引数は受けない
  const P = createProjector({ includePhi: false });
  assert.equal(T.buildRequest("get_viewer_state", { tile: "tile1" }, { projector: P, prefs: OFF }).error, "unknown-arg:tile");
});

// ---- 段 4c-1: 2D ビューアの表示操作（元に戻せるものだけ）----
const REGISTRY = require("node:fs").readFileSync(path.join(__dirname, "..", "frontend", "src", "assistant", "actions", "registry.ts"), "utf8");

test("tools: 操作の固定リストは registry.ts と一致する（表示 = display、データを変える = write、undo 専用 = removeAssistantRoi・undoMaskContours。互いに素）", () => {
  const block = REGISTRY.slice(REGISTRY.indexOf("export const ACTIONS"), REGISTRY.indexOf("const BY_ID"));
  const parts = block.split(/\bid: "/).slice(1);
  const display = parts.filter((p) => !p.includes('effect: "write"')).map((p) => p.slice(0, p.indexOf('"')));
  const writes = parts.filter((p) => p.includes('effect: "write"')).map((p) => p.slice(0, p.indexOf('"')));
  assert.ok(writes.includes("createRoi") && writes.includes("clearMeasurements") && writes.includes("createContourRoi")); // 先に: write が見つかっている（検査が空振りでない）
  assert.deepEqual([...T.VIEWER_ACTIONS].sort(), display.filter((id) => !T.UNDO_ONLY_ACTIONS.includes(id)).sort());
  assert.deepEqual([...T.VIEWER_WRITE_ACTIONS].sort(), [...writes].sort());
  assert.deepEqual([...T.UNDO_ONLY_ACTIONS], ["removeAssistantRoi", "undoMaskContours", "restoreSlices"]);
  const all = [...T.VIEWER_ACTIONS, ...T.VIEWER_WRITE_ACTIONS, ...T.UNDO_ONLY_ACTIONS];
  assert.equal(new Set(all).size, all.length, "互いに素");
  // ツールが指す操作は固定リストにあり、undo 専用の操作を指すツールは無い
  for (const t of T.TOOLS.filter((x) => x.viewerKind === "action")) {
    assert.ok(T.VIEWER_ACTIONS.includes(t.viewerAction) || T.VIEWER_WRITE_ACTIONS.includes(t.viewerAction), t.name);
    assert.equal(T.UNDO_ONLY_ACTIONS.includes(t.viewerAction), false, t.name);
    assert.equal(T.VIEWER_WRITE_ACTIONS.includes(t.viewerAction), t.effect === "edit", `${t.name}: write は edit のツールだけ`);
  }
});

test("tools: 表示操作の引数の範囲・ツール名は registry.ts（2D 窓の validateAction）と同じ", () => {
  assert.match(REGISTRY, /center: \{ type: "number", min: -100000, max: 100000/);
  assert.match(REGISTRY, /width: \{ type: "number", min: COLLAPSED_MIN_WIDTH, max: 200000/);
  const voi = require("node:fs").readFileSync(path.join(__dirname, "..", "frontend", "src", "viewer", "voiFunction.ts"), "utf8");
  assert.match(voi, /COLLAPSED_MIN_WIDTH = 1e-12;/);
  assert.match(REGISTRY, /times: \{ type: "integer", min: 1, max: 3/);
  assert.match(REGISTRY, /index: \{ type: "integer", min: 0, max: 1_000_000/);
  assert.match(REGISTRY, /cols: \{ type: "integer", min: 0, max: 8/); // 0 = 自動（undo が使う）。MCP のツールには出さない（AI には明示の列数を使わせる）
  assert.match(REGISTRY, /name: \{ type: "string", maxLength: 60/);
  const tool = (n) => T.TOOLS.find((t) => t.name === n).inputSchema.properties;
  assert.deepEqual([tool("set_window_level").center.minimum, tool("set_window_level").center.maximum], [-100000, 100000]);
  assert.deepEqual([tool("set_window_level").width.minimum, tool("set_window_level").width.maximum], [1e-12, 200000]);
  assert.deepEqual([tool("rotate_view").times.minimum, tool("rotate_view").times.maximum], [1, 3]);
  assert.deepEqual([tool("go_to_slice").index.minimum, tool("go_to_slice").index.maximum], [0, 1_000_000]);
  assert.deepEqual([tool("set_layout").cols.minimum, tool("set_layout").cols.maximum], [1, 8]); // registry の範囲（0〜8）に含まれる
  assert.equal(tool("apply_window_preset").name.maxLength, 60);
  const m = /export const DISPLAY_TOOLS = \[([^\]]*)\]/.exec(REGISTRY);
  assert.ok(m, "DISPLAY_TOOLS が registry.ts にある");
  assert.deepEqual([...T.DISPLAY_TOOLS], [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
});

test("tools: 制御ツールは allowViewerControl がオンのときだけ一覧に出て、オフなら control-disabled。解析の許可とは独立", () => {
  const P = createProjector({ includePhi: false });
  const control = T.TOOLS.filter((t) => t.effect === "control");
  assert.equal(control.length, 29); // 表示操作 14（時相移動・時相×スライスの一覧を含む） + undo + 3D の切り取り 3 + 3D の陰影プリセット 1 + 3D の VR プリセット 1 + 3D の平滑化 1 + 3D のしきい値サーフェス 2 + 3D のレンダリングモード 1 + 3D の時相 1 + 3D の面の品質 1 + 内視鏡の位置と向き 1 + 3D の切り抜きの箱 1
  const none = T.listTools({ allowAnalysis: true, includePhi: false, allowViewerControl: false }).map((t) => t.name);
  const on = T.listTools({ allowAnalysis: false, includePhi: false, allowViewerControl: true }).map((t) => t.name);
  for (const t of control) {
    assert.equal(none.includes(t.name), false, `オフで出ている: ${t.name}`);
    assert.equal(on.includes(t.name), true, `オンで出ない: ${t.name}`);
    assert.equal(T.buildRequest(t.name, {}, { projector: P, prefs: { includePhi: false, allowAnalysis: true, allowViewerControl: false } }).error, "control-disabled", t.name);
  }
  assert.equal(on.includes("radiomics_submit"), false); // 表示操作を許可しても解析は出ない
});

test("tools: 表示操作の要求 — 引数を検査して { viewer: { kind: action, id, params } } を作る。範囲外・未知の値・write は作れない", () => {
  const P = createProjector({ includePhi: false });
  const prefs = { includePhi: false, allowAnalysis: false, allowViewerControl: true };
  const build = (n, a) => T.buildRequest(n, a, { projector: P, prefs });
  assert.deepEqual(build("set_window_level", { center: 40, width: 400 }), { viewer: { kind: "action", id: "setWindowLevel", params: { center: 40, width: 400 } } });
  assert.deepEqual(build("go_to_slice", { index: 7 }), { viewer: { kind: "action", id: "goToSlice", params: { index: 7 } } });
  assert.deepEqual(build("go_to_phase", { index: 2 }), { viewer: { kind: "action", id: "goToPhase", params: { index: 2 } } });
  assert.equal(build("go_to_phase", { index: -1 }).error, "bad-arg:index");
  assert.deepEqual(build("show_phase_matrix", { state: "open", channel: 1 }), { viewer: { kind: "action", id: "setPhaseMatrix", params: { state: "open", channel: 1 } } });
  assert.deepEqual(build("show_phase_matrix", { state: "closed" }), { viewer: { kind: "action", id: "setPhaseMatrix", params: { state: "closed" } } });
  assert.equal(build("show_phase_matrix", { state: "toggle" }).error, "bad-arg:state");
  assert.equal(build("show_phase_matrix", { state: "open", channel: -1 }).error, "bad-arg:channel");
  assert.deepEqual(build("get_phase_matrix", {}), { viewer: { kind: "getPhaseMatrix" } });
  assert.deepEqual(build("flip_horizontal", {}), { viewer: { kind: "action", id: "flipH", params: {} } });
  assert.deepEqual(build("set_viewer_orientation", { orientation: "sagittal" }), { viewer: { kind: "action", id: "setOrientation", params: { orientation: "sagittal" } } });
  assert.equal(build("set_viewer_orientation", { orientation: "oblique" }).error, "bad-arg:orientation");
  assert.equal(build("set_viewer_orientation", {}).error, "missing-arg:orientation");
  assert.deepEqual(build("undo_viewer_action", {}), { viewer: { kind: "undo" } });
  // 負例（範囲外・型違い・未知）
  assert.equal(build("set_window_level", { center: 1e9, width: 400 }).error, "bad-arg:center");
  assert.equal(build("set_window_level", { center: 40, width: 0 }).error, "bad-arg:width");
  assert.equal(build("set_window_level", { center: NaN, width: 400 }).error, "bad-arg:center");
  assert.equal(build("set_window_level", { center: "40", width: 400 }).error, "bad-arg:center");
  assert.equal(build("set_window_level", { center: 40 }).error, "missing-arg:width");
  assert.equal(build("set_layout", { cols: 99 }).error, "bad-arg:cols");
  assert.equal(build("set_layout", { cols: 2.5 }).error, "bad-arg:cols");
  assert.equal(build("set_tool", { tool: "ruler" }).error, "bad-arg:tool");
  assert.equal(build("set_tool", { tool: "zoom" }).viewer.params.tool, "zoom");
  assert.equal(build("rotate_view", { times: 4 }).error, "bad-arg:times");
  assert.equal(build("go_to_slice", { index: -1 }).error, "bad-arg:index");
  assert.equal(build("flip_vertical", { id: "createRoi" }).error, "unknown-arg:id"); // id を引数で差し替えられない
  // write・アシスタント専用の操作は、ツールとして存在しない
  for (const n of ["createRoi", "clearMeasurements", "createContourRoi", "removeAssistantRoi", "remove_assistant_roi", "maskToContour", "undoMaskContours", "plugin__x__y"]) assert.equal(build(n, {}).error, "unknown-tool", n);
});

test("tools: データを変える操作（ROI の作成・計測の全削除）は allowViewerEdit がオンのときだけ。表示操作の許可とは独立。undo は両方で出る", () => {
  const P = createProjector({ includePhi: false });
  const edit = T.TOOLS.filter((t) => t.effect === "edit");
  assert.deepEqual(edit.map((t) => t.name).sort(), ["clear_measurements", "create_contour_roi", "create_masked_series", "create_roi", "roi_mask_to_contour", "save_3d_cut_as_seg", "save_view_as_sc"]);
  const base = { includePhi: false, allowAnalysis: false };
  const names = (extra) => T.listTools({ ...base, ...extra }).map((t) => t.name);
  for (const t of edit) {
    assert.equal(names({ allowViewerControl: true }).includes(t.name), false, `表示操作だけで出ている: ${t.name}`);
    assert.equal(names({ allowViewerEdit: true }).includes(t.name), true, `許可しても出ない: ${t.name}`);
    assert.equal(T.buildRequest(t.name, {}, { projector: P, prefs: { ...base, allowViewerControl: true, allowViewerEdit: false } }).error, "edit-disabled", t.name);
  }
  assert.equal(names({ allowViewerEdit: true }).includes("set_window_level"), false); // データを変える許可は、表示操作の許可を含まない
  assert.equal(names({ allowViewerEdit: true }).includes("undo_viewer_action"), true); // ROI の作成を戻すため
  assert.equal(names({ allowViewerControl: true }).includes("undo_viewer_action"), true);
  assert.equal(names({}).includes("undo_viewer_action"), false);
  assert.equal(T.buildRequest("undo_viewer_action", {}, { projector: P, prefs: { ...base, allowViewerEdit: true } }).viewer.kind, "undo");
  assert.equal(T.buildRequest("undo_viewer_action", {}, { projector: P, prefs: base }).error, "control-disabled");
});

test("tools: create_roi・create_contour_roi の引数の検査（範囲・形・points の配列）。write の要求は { viewer: { kind: action, id, params } }", () => {
  const P = createProjector({ includePhi: false });
  const prefs = { includePhi: false, allowAnalysis: false, allowViewerEdit: true };
  const build = (n, a) => T.buildRequest(n, a, { projector: P, prefs });
  const roi = { shape: "ellipse", u: 0.5, v: 0.25, radiusXmm: 20, radiusYmm: 10 };
  assert.deepEqual(build("create_roi", roi), { viewer: { kind: "action", id: "createRoi", params: roi } });
  assert.deepEqual(build("clear_measurements", {}), { viewer: { kind: "action", id: "clearMeasurements", params: {} } });
  for (const [bad, err] of [[{ ...roi, u: 1.5 }, "bad-arg:u"], [{ ...roi, v: -0.1 }, "bad-arg:v"], [{ ...roi, radiusXmm: 0 }, "bad-arg:radiusXmm"], [{ ...roi, radiusYmm: 501 }, "bad-arg:radiusYmm"], [{ ...roi, shape: "circle" }, "bad-arg:shape"], [{ ...roi, u: "0.5" }, "bad-arg:u"], [{ shape: "ellipse" }, "missing-arg:u"], [{ ...roi, approved: true }, "unknown-arg:approved"]]) {
    assert.equal(build("create_roi", bad).error, err, JSON.stringify(bad));
  }
  const tri = [[0.1, 0.1], [0.9, 0.1], [0.5, 0.9]];
  assert.deepEqual(build("create_contour_roi", { shape: "polygon", points: tri }).viewer.params.points, tri);
  for (const [bad, err] of [
    [{ shape: "polygon", points: tri.slice(0, 2) }, "bad-arg:points"], // 3 個未満
    [{ shape: "polygon", points: Array.from({ length: 65 }, () => [0.5, 0.5]) }, "bad-arg:points"], // 65 個
    [{ shape: "polygon", points: [[0.1, 0.1], [0.9, 0.1], [0.5, 1.5]] }, "bad-arg:points"], // 範囲外
    [{ shape: "polygon", points: [[0.1, 0.1], [0.9, 0.1], [0.5]] }, "bad-arg:points"], // 要素が 2 個でない
    [{ shape: "polygon", points: [[0.1, 0.1], [0.9, 0.1], [0.5, "0.9"]] }, "bad-arg:points"], // 型違い
    [{ shape: "polygon", points: "x" }, "bad-arg:points"],
    [{ shape: "star", points: tri }, "bad-arg:shape"],
  ]) assert.equal(build("create_contour_roi", bad).error, err, JSON.stringify(bad).slice(0, 80));
  // 自己交差・面積ゼロは 2D 窓（dryRun）が拒否する（ここは形だけ）
});

test("tools: ROI の作成の範囲・形は registry.ts（2D 窓の validateAction）と同じ", () => {
  assert.match(REGISTRY, /u: \{ type: "number", min: 0, max: 1/);
  assert.match(REGISTRY, /v: \{ type: "number", min: 0, max: 1/);
  assert.match(REGISTRY, /radiusXmm: \{ type: "number", min: 0.1, max: 500/);
  assert.match(REGISTRY, /radiusYmm: \{ type: "number", min: 0.1, max: 500/);
  assert.match(REGISTRY, /CONTOUR_POINTS_MIN = 3/);
  assert.match(REGISTRY, /CONTOUR_POINTS_MAX = 64/);
  assert.match(REGISTRY, /ROI_SHAPES = \["ellipse", "rectangle"\]/);
  assert.match(REGISTRY, /CONTOUR_SHAPES = \["polygon", "freehand"\]/);
  const t = (n) => T.TOOLS.find((x) => x.name === n).inputSchema.properties;
  assert.deepEqual(t("create_roi").shape.enum, ["ellipse", "rectangle"]);
  assert.deepEqual(t("create_contour_roi").shape.enum, ["polygon", "freehand"]);
  assert.deepEqual([t("create_contour_roi").points.minItems, t("create_contour_roi").points.maxItems], [3, 64]);
  assert.deepEqual([t("create_roi").radiusXmm.minimum, t("create_roi").radiusXmm.maximum], [0.1, 500]);
});

test("tools: projectResult — 患者情報オフで、全ツールの出力に患者の値が 0 件（オンでは出る）", () => {
  const SERIES = { seriesInstanceUid: "1.2.840.113619.2.55.3.1.7", modality: "CT", seriesNumber: 2, seriesDescription: "YAMADA head", numberOfInstances: 120, sopClassUid: "1.2.840.10008.5.1.4.1.1.2" };
  const STATE = { tiles: [{ tile: "tile1", modality: "CT", sliceIndex: 3, sliceCount: 120, windowCenter: 40, windowWidth: 400, windowSource: "user", seriesLabel: "YAMADA head 1.2.840.113619.2.55.3.1.7" }], activeTool: "WindowLevel", layoutCols: 1 };
  const ROIS = { rois: [{ roi: "roi1", tile: "tile1", tool: "Length", sliceIndex: 3, lengthMm: 12.5, label: "YAMADA 腫瘤" }], truncated: false };
  const data = { get_viewer_state: STATE, get_measurements: ROIS, search_studies: [STUDY], list_series: [SERIES], list_albums: [{ id: 3, name: "YAMADA 経過", createdAt: "2026-01-01", count: 4 }], list_instances: [{ sopInstanceUid: "1.2.840.113619.2.55.3.1.7.1", instanceNumber: 1 }] };
  const off = createProjector({ includePhi: false });
  const on = createProjector({ includePhi: true });
  const onAll = JSON.stringify(Object.entries(data).map(([n, d]) => T.projectResult(n, d, on)));
  assert.ok(onAll.includes("YAMADA") && onAll.includes("MRN12345")); // オンでは出る（検査が空振りでない証拠）
  assert.ok(JSON.stringify(T.projectResult("get_viewer_state", STATE, on)).includes("seriesLabel") && JSON.stringify(T.projectResult("get_measurements", ROIS, on)).includes("腫瘤")); // ビューア系も、オンでは残る
  // 伏せる側では、レンダラが落とし損ねた（想定外の）ラベルも main の射影が落とす。数値は残る
  const offState = JSON.stringify(T.projectResult("get_viewer_state", STATE, off));
  assert.ok(offState.includes('"sliceCount":120') && offState.includes('"windowWidth":400') && offState.includes('"windowSource":"user"'));
  assert.ok(JSON.stringify(T.projectResult("get_measurements", ROIS, off)).includes('"lengthMm":12.5'));
  for (const [n, d] of Object.entries(data)) {
    const s = JSON.stringify(T.projectResult(n, d, off));
    for (const v of [...PHI_VALUES, "1.2.840.113619.2.55.3.1.7", "経過"]) assert.equal(s.includes(v), false, `${n}: ${v}`);
  }
});

// ---- 段 5: 実際の応答の形（backend の controller の戻り型）で、残りのツールも患者情報 0 件を確かめる ----
const SU = "1.2.840.113619.2.55.3.1"; // STUDY の Study UID
const SE = "1.2.840.113619.2.55.3.1.7";
const SOP = "1.2.840.113619.2.55.3.1.7.1";
const FOR = "1.2.840.113619.2.55.3.1.99";
const REAL = {
  get_status: { activeProfiles: ["standalone"], javaVersion: "21", demo: false, app: "GRAPHY-Next", version: "0.6.3", mode: "standalone" },
  list_album_studies: [SU], // AlbumController: List<String>
  get_series_layout: { nZ: 1, nC: 1, nT: 1, cells: [{ c: 0, z: 0, t: 0, sopInstanceUid: SOP, frame: 0 }], imageOrientationPatient: [1, 0, 0, 0, 1, 0], pixelSpacing: [0.5, 0.5], frameOfReferenceUID: FOR, pixelFormat: "int16", axes: ["Z"] },
  get_tags: [{ depth: 0, tag: "(0010,0010)", name: "PatientName", vr: "PN", value: "YAMADA^TARO" }, { depth: 0, tag: "(0028,0010)", name: "Rows", vr: "US", value: "512" }],
  // ComputeJobLedger.view(): message・errorValue・env はプラグイン由来の自由文・任意 JSON
  list_compute_jobs: [{ id: "j1", batchId: "b1", state: "failed", phase: "run", progress: 0.4, message: "failed for YAMADA^TARO (MRN12345)", reason: "plugin-error", errorName: "ValueError", errorValue: "bad value for ACC9981", attempt: 1, itemKey: "k1", inputs: [{ studyUid: SU, seriesUid: SE, format: "dicom", deleted: false }], requestId: "r1", pluginJobId: "pj1", env: { note: "run by YAMADA^TARO", python: "3.11" }, queuedAt: "2026-01-01T00:00:00Z", pluginId: "p1", pluginName: "demo" }],
  radiomics_submit: { jobId: "r-1", state: "RUNNING", elapsedMs: 5, result: null, error: null },
  // RoiFeatureResult（frontend/src/api.ts）: rows は { family, feature, ibsi, value, notes }、settingsProperties は RadiomicsJ の .properties（文字列）
  radiomics_status: { jobId: "r-1", state: "DONE", error: "failed reading /data/YAMADA^TARO/a.dcm", result: { label: 1, rows: [{ family: "firstorder", feature: "Mean", ibsi: "Q4LE", value: 1.5, notes: [] }], provenance: { settingsSha256: "ab" }, settingsProperties: "INT_binCount=32\n" } },
};

// ---- 施設の資料（get_facility_resources）----
const FACILITY_REAL = {
  state: "ok", error: null, errorPath: null, lastReadAt: 1, rev: 3, source: "setting",
  config: {
    title: "放射線科", updatedAt: "2026-11-18", contact: "mailto:rad-info@example.org",
    groups: [
      { id: "contacts", title: "連絡先", items: [{ id: "duty", type: "card", title: "当直", url: null, note: "平日夜間", body: "内線 1234" }], groups: [] },
      { id: "protocols", title: "プロトコル", items: [], groups: [{ id: "mri", title: "MRI", items: [{ id: "head", type: "link", title: "頭部", url: "https://intra.example.org/head", note: null, body: null, secret: "x" }], groups: [] }] },
    ],
  },
};

test("get_facility_resources: 引数なしで /api/facility/config だけを読み、許可リストにある（読み取り・確認なし）", () => {
  const tool = T.TOOLS.find((t) => t.name === "get_facility_resources");
  assert.equal(tool.effect, "read");
  assert.equal(T.validateArgs(tool.inputSchema, {}), null);
  assert.equal(T.validateArgs(tool.inputSchema, { x: 1 }), "unknown-arg:x"); // 負例
  const r = T.buildRequest("get_facility_resources", {}, { projector: createProjector({ includePhi: false }), prefs: {} });
  assert.deepEqual([r.method, r.path], ["GET", "/api/facility/config"]);
  assert.equal(T.checkBackendCall("GET", "/api/facility/config").ok, true);
  assert.equal(T.checkBackendCall("POST", "/api/facility/config").ok, false); // 負例: 読み取り以外は通さない
});

test("get_facility_resources: 入れ子のグループを path に平らにし、許可した項目だけ返す。未設定・誤りは空と state", () => {
  const P = createProjector({ includePhi: false });
  const out = T.projectResult("get_facility_resources", FACILITY_REAL, P);
  assert.equal(out.state, "ok");
  assert.equal(out.items.length, 2);
  assert.deepEqual(out.items[1].path, ["プロトコル", "MRI"]);
  assert.equal(out.items[1].url, "https://intra.example.org/head");
  assert.equal(out.contact, "mailto:rad-info@example.org");
  assert.equal(JSON.stringify(out).includes('"secret"'), false); // 許可していないキーは落とす
  assert.deepEqual(T.projectResult("get_facility_resources", null, P), { state: "missing", items: [] });
  assert.deepEqual(T.projectResult("get_facility_resources", { state: "error", config: null }, P), { state: "error", items: [] });
  // 上限: 500 項目で切って truncated
  const many = { state: "ok", config: { title: null, updatedAt: null, contact: null, groups: [{ id: "g", title: "G", groups: [], items: Array.from({ length: 700 }, (_, i) => ({ id: `i${i}`, type: "link", title: "t", url: "https://a.example.org/", note: null, body: null })) }] } };
  const cut = T.projectResult("get_facility_resources", many, P);
  assert.equal(cut.items.length, 500);
  assert.equal(cut.truncated, true);
});

test("tools: 残りのツール（実データの形）— 患者情報オンでは出て、オフでは 0 件。先に患者を観測していなくても漏れない", () => {
  const VALUES = [...PHI_VALUES, SU, SE, SOP, FOR, "YAMADA"];
  const run = (includePhi, observe) => {
    const P = createProjector({ includePhi });
    if (observe) P.study(STUDY);
    // guard が止めた（phi-leak）ものは返らない＝漏れない。その印を文字列にして、他の検査と同じ形で扱う
    return Object.fromEntries(Object.entries(REAL).map(([n, d]) => [n, (() => { try { return JSON.stringify(T.projectResult(n, d, P)); } catch (e) { return e.message === "phi-leak" ? "BLOCKED" : (() => { throw e; })(); } })()]));
  };
  const on = run(true, true);
  // 先にオンで出ることを確かめる（検査が空振りでない証拠）
  assert.ok(on.list_album_studies.includes(SU) && on.get_series_layout.includes(SOP) && on.list_compute_jobs.includes("YAMADA") && on.get_tags.includes("YAMADA"));
  for (const observe of [true, false]) {
    for (const [n, s] of Object.entries(run(false, observe))) {
      for (const v of VALUES) assert.equal(s.includes(v), false, `${n} (観測${observe ? "あり" : "なし"}): ${v}`);
    }
  }
  // 数値・状態は残る（全部落として 0 件にしただけの射影を許さない）
  const off = run(false, false);
  assert.ok(off.get_series_layout.includes('"pixelSpacing":[0.5,0.5]') && off.list_compute_jobs.includes('"state":"failed"') && off.list_compute_jobs.includes('"progress":0.4'));
  assert.ok(off.radiomics_status.includes('"feature":"Mean"') && off.radiomics_status.includes('"value":1.5') && off.radiomics_status.includes("INT_binCount=32"));
  assert.ok(off.get_status.includes("0.6.3"));
});

test("list_ai_results・list_ai_models: 解析オフでは出ず呼べない。患者情報オフでは UID は札で、自由記述と名前は落ちる", () => {
  const P = createProjector({ includePhi: false });
  const names = (prefs) => T.listTools(prefs).map((t) => t.name);
  assert.equal(names(OFF).includes("list_ai_results") || names(OFF).includes("list_ai_models"), false); // 負例
  assert.ok(names(ON).includes("list_ai_results") && names(ON).includes("list_ai_models"));
  assert.deepEqual(T.buildRequest("list_ai_results", {}, { projector: P, prefs: OFF }), { error: "analysis-disabled" });
  const r = T.buildRequest("list_ai_results", { unreviewedOnly: true }, { projector: P, prefs: ON });
  assert.deepEqual([r.method, r.path, r.query], ["GET", "/api/ai-results", { unreviewedOnly: true }]);
  // 書き込みの口は通さない
  assert.equal(T.checkBackendCall("POST", "/api/ai-reviews").ok, false);
  assert.equal(T.checkBackendCall("PUT", "/api/ai-models/confirmation").ok, false);

  const data = { notChecked: 1, results: [{ studyInstanceUid: SU, seriesInstanceUid: SE, sopInstanceUid: SOP, kind: "SEG", modality: "SEG", instanceCount: 1, status: "ACCEPTED", seriesDescription: "YAMADA^TARO liver", algorithms: [{ type: "AUTOMATIC", name: "model-a", version: "1.2", weightsSha256: null }], latest: { recordedAt: "2026-01-02T03:04:05Z", operatorName: "Operator One", comment: "MRN12345 ok" } }] };
  const off = JSON.stringify(T.projectResult("list_ai_results", data, createProjector({ includePhi: false })));
  for (const v of [SU, SE, SOP, "YAMADA", "MRN12345", "Operator One"]) assert.equal(off.includes(v), false, v);
  assert.ok(off.includes('"status":"ACCEPTED"') && off.includes('"name":"model-a"') && off.includes('"notChecked":1'));
  const on = JSON.stringify(T.projectResult("list_ai_results", data, createProjector({ includePhi: true })));
  for (const v of [SU, "YAMADA", "MRN12345", "Operator One"]) assert.ok(on.includes(v), v);

  // 修正量は数値と理由を返し、区域の名前は患者情報オフでは落とす
  const rev = { reason: null, labels: [{ label: "YAMADA^TARO liver", beforeVoxels: 100, afterVoxels: 90, addedVoxels: 10, removedVoxels: 20, beforeMl: 1, afterMl: 0.9, addedMl: 0.1, removedMl: 0.2, dice: null }] };
  const withRev = { notChecked: 0, results: [{ ...data.results[0], latest: { ...data.results[0].latest, revision: rev }, savedRevision: { revision: { reason: "offGrid", labels: [] } } }] };
  const revOff = T.projectResult("list_ai_results", withRev, createProjector({ includePhi: false })).results[0];
  assert.deepEqual([revOff.revision.labels[0].removedVoxels, revOff.revision.labels[0].dice, revOff.revision.labels[0].label], [20, null, undefined]);
  assert.equal(revOff.editedBeforeSave.notComputableReason, "offGrid");
  assert.equal(JSON.stringify(revOff).includes("YAMADA"), false);
  const revOn = T.projectResult("list_ai_results", withRev, createProjector({ includePhi: true })).results[0];
  assert.equal(revOn.revision.labels[0].label, "YAMADA^TARO liver");

  const models = JSON.stringify(T.projectResult("list_ai_models", { confirmedOnly: true, models: [{ pluginId: "p1", modelId: "m1", name: "model-a", version: "1.2", status: "CONFIRMED", selectable: true, confirmedBy: "Operator One", termsLocation: "file:///C:/Users/x/terms.txt" }] }, P));
  assert.ok(models.includes('"status":"CONFIRMED"') && models.includes('"confirmedOnly":true'));
  assert.equal(models.includes("Operator One") || models.includes("terms.txt"), false);
});

test("tools: guard の誤検出 — 3 文字以上の患者の値が数値と偶然一致したら止まる（安全側に倒れる。仕様として固定）", () => {
  const P = createProjector({ includePhi: false });
  P.study({ ...STUDY, patientId: "1234", accessionNumber: "" });
  assert.throws(() => T.projectResult("list_compute_jobs", [{ id: "j1", state: "done", progress: 1, outputsBytes: 1234 }], P), /phi-leak/);
});

// ---- 段 4c-2b: 公開するプラグイン（pluginTools） ----
test("prefs: pluginTools — 既定は空。保存して読み戻せる。足される ID だけが確認の対象（外す変更は確認しない）", () => {
  const file = path.join(tmpDir(), "mcp.json");
  const p = createMcpPrefs({ file });
  assert.deepEqual(p.get().pluginTools, []);
  p.set({ pluginTools: ["ai-tools-demo", "vis-monai"] });
  assert.deepEqual(createMcpPrefs({ file }).get().pluginTools, ["ai-tools-demo", "vis-monai"]);
  assert.deepEqual(pluginAdditions({ pluginTools: ["a"] }, { pluginTools: ["a", "b", "c"] }), ["b", "c"]);
  assert.deepEqual(pluginAdditions({ pluginTools: ["a", "b"] }, { pluginTools: ["a"] }), []); // 外すだけ
  assert.deepEqual(pluginAdditions({}, { pluginTools: ["a"] }), ["a"]);
  assert.deepEqual(pluginAdditions({ pluginTools: ["a"] }, { enabled: true }), []); // pluginTools を含まない変更
  assert.deepEqual(pluginAdditions({ pluginTools: [] }, { pluginTools: "x" }), []);
  // 真偽値のキーの確認（confirmationsFor）には影響しない
  assert.deepEqual(confirmationsFor({ enabled: false, pluginTools: [] }, { pluginTools: ["a"] }), []);
});

test("prefs: pluginTools の負例 — 配列でない・不正な ID・重複・多すぎるものは、保存を拒否し、読み込みでは既定に戻す", () => {
  const file = path.join(tmpDir(), "mcp.json");
  const p = createMcpPrefs({ file });
  for (const bad of ["x", [1], ["a b"], ["a/b"], ["../x"], [""], ["a", "a"], ["x".repeat(81)], Array.from({ length: 65 }, (_, i) => `p${i}`), [null]]) {
    assert.throws(() => p.set({ pluginTools: bad }), /pluginTools/, JSON.stringify(bad).slice(0, 40));
  }
  for (const bad of ["x", [1], ["a/b"], ["a", "a"]]) {
    fs.writeFileSync(file, JSON.stringify({ enabled: true, pluginTools: bad }));
    assert.equal(p.readError(), "corrupt");
    assert.deepEqual(p.get().pluginTools, []);
    assert.equal(p.get().enabled, false); // 壊れていたら全部既定（黙って一部だけ採らない）
  }
});

// ---- 画像（画素）を返す（allowViewerCapture。実行のたびに利用者が確認）----
test("tools: capture_viewer_image は allowViewerCapture がオンのときだけ（他の許可とは独立）。オフなら capture-disabled", () => {
  const P = createProjector({ includePhi: false });
  const base = { includePhi: false, allowAnalysis: true, allowViewerControl: true, allowViewerEdit: true, pluginTools: [] };
  const names = (extra) => T.listTools({ ...base, ...extra }).map((t) => t.name);
  assert.equal(names({ allowViewerCapture: false }).includes("capture_viewer_image"), false); // 他の許可を全部オンにしても出ない
  assert.equal(names({ allowViewerCapture: true }).includes("capture_viewer_image"), true);
  assert.equal(T.buildRequest("capture_viewer_image", {}, { projector: P, prefs: { ...base, allowViewerCapture: false } }).error, "capture-disabled");
  const prefs = { ...base, allowViewerCapture: true };
  assert.deepEqual(T.buildRequest("capture_viewer_image", {}, { projector: P, prefs }), { viewer: { kind: "captureView", withRoi: false, crop: false } });
  assert.deepEqual(T.buildRequest("capture_viewer_image", { withRoi: true, crop: true }, { projector: P, prefs }), { viewer: { kind: "captureView", withRoi: true, crop: true } });
  assert.equal(T.buildRequest("capture_viewer_image", { withRoi: "yes" }, { projector: P, prefs }).error, "bad-arg:withRoi");
  assert.equal(T.buildRequest("capture_viewer_image", { approved: true }, { projector: P, prefs }).error, "unknown-arg:approved");
  const t = T.TOOLS.find((x) => x.name === "capture_viewer_image");
  assert.match(t.description, /焼き込まれている場合がある/);
  assert.match(t.description, /実行のたびに/);
  // 表示中の画像を返すのは、この 1 つだけ（読み取り・表示操作のツールは画像を返さない）
  assert.deepEqual(T.TOOLS.filter((x) => x.viewerKind === "captureView").map((x) => x.name), ["capture_viewer_image"]);
});

test("tools: 輪郭化は符号だけを受け、名前は受けない。許可が無ければ作れない", () => {
  const P = createProjector({ includePhi: false });
  const on = { ...OFF, allowViewerEdit: true };
  assert.deepEqual(T.buildRequest("roi_mask_to_contour", { mask: "m1" }, { projector: P, prefs: on }).viewer, { kind: "action", id: "maskToContour", params: { mask: "m1" } });
  assert.equal(T.buildRequest("roi_mask_to_contour", {}, { projector: P, prefs: on }).error, "missing-arg:mask");
  assert.equal(T.buildRequest("roi_mask_to_contour", { mask: "m1", name: "x" }, { projector: P, prefs: on }).error, "unknown-arg:name");
  assert.ok(T.buildRequest("roi_mask_to_contour", { mask: "m1" }, { projector: P, prefs: OFF }).error);
});

test("3D の切り取り: 引数の検査と、中継への要求", () => {
  const P = createProjector ? createProjector({ includePhi: false }) : undefined;
  const prefs = { includePhi: false, allowViewerControl: true };
  const polygon = [[0, 0], [10, 0], [10, 10]];
  assert.deepEqual(T.buildRequest("cut_3d_volume", { axis: "SI", polygon, mode: "inside" }, { projector: P, prefs }), { viewer: { kind: "cut3d", params: { axis: "SI", polygon, mode: "inside" } } });
  for (const bad of [{ axis: "XY", polygon, mode: "inside" }, { axis: "SI", polygon: [[0, 0], [1, 1]], mode: "inside" }, { axis: "SI", polygon: [[0, 0], [1], [2, 2]], mode: "inside" }, { axis: "SI", polygon, mode: "all" }]) {
    assert.ok(T.buildRequest("cut_3d_volume", bad, { projector: P, prefs }).error, JSON.stringify(bad));
  }
  assert.equal(T.buildRequest("cut_3d_volume", { axis: "SI", polygon, mode: "inside" }, { projector: P, prefs: { includePhi: false } }).error, "control-disabled");
});

test("3D の陰影プリセット: 引数の検査と、中継への要求・許可の区分", () => {
  const P = createProjector ? createProjector({ includePhi: false }) : undefined;
  const on = { includePhi: false, allowViewerControl: true };
  assert.deepEqual(T.buildRequest("apply_3d_shading_preset", { id: "abcd1234" }, { projector: P, prefs: on }), { viewer: { kind: "apply3dShading", params: { id: "abcd1234" } } });
  assert.deepEqual(T.buildRequest("apply_3d_shading_preset", { name: "施設A 軟部" }, { projector: P, prefs: on }), { viewer: { kind: "apply3dShading", params: { name: "施設A 軟部" } } });
  for (const bad of [{}, { id: "abcd1234", name: "x" }, { id: "ABC" }, { id: "a/b/c/d/e" }, { name: "" }, { name: "x".repeat(61) }, { id: "abcd1234", extra: 1 }]) {
    assert.ok(T.buildRequest("apply_3d_shading_preset", bad, { projector: P, prefs: on }).error, JSON.stringify(bad));
  }
  // 適用は allowViewerControl がオンのときだけ。一覧（読み取り）はオフでも出る。
  assert.equal(T.buildRequest("apply_3d_shading_preset", { id: "abcd1234" }, { projector: P, prefs: { includePhi: false } }).error, "control-disabled");
  assert.deepEqual(T.buildRequest("list_3d_shading_presets", {}, { projector: P, prefs: { includePhi: false } }), { viewer: { kind: "list3dShading" } });
  assert.ok(T.buildRequest("list_3d_shading_presets", { id: "x" }, { projector: P, prefs: on }).error);
  // 保存・削除・既定の設定はツールにしない
  assert.equal(T.TOOLS.filter((t) => /shading/.test(t.name)).map((t) => t.name).sort().join(), "apply_3d_shading_preset,list_3d_shading_presets");
});

test("3D の陰影プリセットの一覧: 名前（利用者の入力）は残し、決め打ちの項目だけを写す。余計な項目・不正な id は落とす", () => {
  const P = createProjector({ includePhi: false });
  const data = {
    presets: [
      { id: "aaaa1111", name: "施設A 軟部", params: { enabled: true, ambient: 0.5, gradientOpacityMin: -20, evil: "x", diffuse: "n" }, pathTrace: { exposure: 0.8, lightAzimuthDeg: -45, clearcoat: "1", evil: 3, patientName: "山田" }, isDefault: true, patientName: "山田" },
      { id: "BAD", name: "x", params: {} },
      { id: "bbbb2222", name: 5, params: {} },
    ],
    broken: 2,
    secret: "s",
  };
  const out = T.projectResult("list_3d_shading_presets", data, P);
  assert.deepEqual(out, { presets: [{ id: "aaaa1111", name: "施設A 軟部", params: { enabled: true, ambient: 0.5, gradientOpacityMin: -20 }, pathTrace: { exposure: 0.8, lightAzimuthDeg: -45 }, isDefault: true }], broken: 2 });
  assert.deepEqual(T.projectResult("list_3d_shading_presets", null, P), { presets: [], broken: 0 });
});

test("tools: create_masked_series の引数の検査と、結果の射影（名前は患者情報を返す設定のときだけ）", () => {
  const P = createProjector({ includePhi: false });
  const prefs = { includePhi: false, allowViewerEdit: true };
  const build = (a) => T.buildRequest("create_masked_series", a, { projector: P, prefs });
  assert.deepEqual(build({ side: "inside", value: 0, mask: "m1" }), { viewer: { kind: "maskReplace", params: { side: "inside", value: 0, mask: "m1" } } });
  assert.equal(build({ side: "both", value: 0 }).error, "bad-arg:side");
  assert.equal(build({ side: "inside", value: "0" }).error, "bad-arg:value");
  assert.equal(build({ side: "inside", value: 0, gapFill: "shape" }).error, "unknown-arg:gapFill"); // 埋め方は利用者だけが選ぶ
  const data = { seriesInstanceUid: "1.2.840.1.2.3", instanceCount: 20, side: "outside", value: -1000, gapSlices: 1, gapFill: "or", seriesDescription: "YAMADA TARO liver", roiNames: ["YAMADA"], extra: "x" };
  const hidden = T.projectResult("create_masked_series", data, P);
  assert.equal(JSON.stringify(hidden).includes("YAMADA"), false);
  assert.equal(JSON.stringify(hidden).includes("1.2.840"), false);
  assert.equal(hidden.series.startsWith("se_"), true);
  assert.equal(hidden.extra, undefined);
  assert.equal(hidden.instanceCount, 20);
  assert.equal(T.projectResult("create_masked_series", data, createProjector({ includePhi: true })).seriesDescription, "YAMADA TARO liver");
});

test("3D のしきい値サーフェス: 引数の検査・許可の区分・結果の写し", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const mk = (a, prefs = on) => T.buildRequest("create_3d_threshold_surface", a, { projector: off, prefs });
  assert.deepEqual(mk({ threshold: 300 }), { viewer: { kind: "create3dThresholdSurface", params: { threshold: 300 } } });
  assert.deepEqual(mk({ threshold: -350.5, color: [1, 0.5, 0], opacity: 0.4, largestOnly: true, smooth: false }), {
    viewer: { kind: "create3dThresholdSurface", params: { threshold: -350.5, color: [1, 0.5, 0], opacity: 0.4, largestOnly: true, smooth: false } },
  });
  for (const bad of [{}, { threshold: "1" }, { threshold: NaN }, { threshold: 1, color: [1, 1] }, { threshold: 1, color: [1, 2, 0] }, { threshold: 1, opacity: 1.1 }, { threshold: 1, largestOnly: "yes" }, { threshold: 1, smooth: 1 }, { threshold: 1, resolution: 3 }, { threshold: 1, resolution: "2" }, { threshold: 1, extra: 1 }]) {
    assert.ok(mk(bad).error, JSON.stringify(bad));
  }
  assert.deepEqual(mk({ threshold: 1, resolution: 4 }), { viewer: { kind: "create3dThresholdSurface", params: { threshold: 1, resolution: 4 } } });
  assert.equal(mk({ threshold: 1 }, { includePhi: false }).error, "control-disabled");
  const rm = (a, prefs = on) => T.buildRequest("remove_3d_threshold_surface", a, { projector: off, prefs });
  assert.deepEqual(rm({ objectId: "mesh-3" }), { viewer: { kind: "remove3dThresholdSurface", params: { objectId: "mesh-3" } } });
  for (const bad of [{}, { objectId: "../x" }, { objectId: 3 }, { objectId: "mesh-3", extra: 1 }]) assert.ok(rm(bad).error, JSON.stringify(bad));
  assert.equal(rm({ objectId: "mesh-3" }, { includePhi: false }).error, "control-disabled");
  assert.equal(T.TOOLS.find((x) => x.name === "create_3d_threshold_surface").effect, "control");
});

test("tools: save_view_as_sc の引数の検査・許可・結果の射影（説明は患者情報を返す設定のときだけ。画素は返さない）", () => {
  const P = createProjector({ includePhi: false });
  const prefs = { includePhi: false, allowViewerEdit: true };
  const build = (a, p = prefs) => T.buildRequest("save_view_as_sc", a, { projector: P, prefs: p });
  assert.deepEqual(build({}), { viewer: { kind: "saveSc", params: {} } });
  assert.deepEqual(build({ text: false, description: "肝臓" }), { viewer: { kind: "saveSc", params: { text: false, description: "肝臓" } } });
  assert.equal(build({}, { includePhi: false, allowViewerControl: true }).error, "edit-disabled"); // 表示操作の許可では足りない
  assert.equal(build({ text: "no" }).error, "bad-arg:text");
  assert.equal(build({ description: "x".repeat(65) }).error, "bad-arg:description");
  assert.equal(build({ description: "a\nb" }).error, "bad-arg:description");
  assert.equal(build({ image: "x" }).error, "unknown-arg:image");
  const data = { seriesInstanceUid: "1.2.840.1.2.3", seriesNumber: 1003, roi: true, text: true, orient: true, colorbar: false, containsPatientText: true, pixelSpacingWritten: true, seriesDescription: "YAMADA TARO", png: "AAAA", extra: "x" };
  const hidden = T.projectResult("save_view_as_sc", data, P);
  assert.equal(JSON.stringify(hidden).includes("YAMADA"), false);
  assert.equal(JSON.stringify(hidden).includes("1.2.840"), false);
  assert.equal(hidden.png, undefined);
  assert.equal(hidden.extra, undefined);
  assert.equal(hidden.containsPatientText, true);
  assert.equal(hidden.seriesNumber, 1003);
  assert.equal(T.projectResult("save_view_as_sc", data, createProjector({ includePhi: true })).seriesDescription, "YAMADA TARO");
});

test("tools: export_view_image は allowDbTransfer のときだけ（effect transfer）。allowViewerEdit・Control では出ず、引数は固定の語と真偽値だけ。結果の射影はパス等を落とす", () => {
  const P = createProjector({ includePhi: false });
  const tool = T.TOOLS.find((t) => t.name === "export_view_image");
  assert.equal(tool.effect, "transfer");
  assert.equal(tool.viewerKind, "exportImage");
  const names = (p) => T.listTools({ includePhi: false, ...p }).map((t) => t.name);
  assert.equal(names({}).includes("export_view_image"), false);
  assert.equal(names({ allowViewerEdit: true, allowViewerControl: true, allowViewerCapture: true }).includes("export_view_image"), false); // 負例
  assert.equal(names({ allowDbTransfer: true }).includes("export_view_image"), true);
  const on = { includePhi: false, allowDbTransfer: true };
  const build = (a, p = on) => T.buildRequest("export_view_image", a, { projector: P, prefs: p });
  assert.deepEqual(build({}), { viewer: { kind: "exportImage", params: {} } });
  assert.deepEqual(build({ content: "pixels", range: "series", format: "tiff", text: false, crop: true }), { viewer: { kind: "exportImage", params: { content: "pixels", range: "series", format: "tiff", text: false, crop: true } } });
  assert.equal(build({}, { includePhi: false, allowViewerEdit: true }).error, "transfer-disabled");
  assert.equal(build({}, { includePhi: false }).error, "transfer-disabled");
  // パス・ファイル名・品質・倍率・フォルダは引数にできない
  for (const k of ["path", "dir", "folder", "filename", "name", "quality", "scale", "location", "output"]) assert.equal(build({ [k]: "x" }).error, `unknown-arg:${k}`, k);
  assert.equal(build({ format: "gif" }).error, "bad-arg:format");
  assert.deepEqual(build({ format: "dicom", dicomDisplay: "keep" }), { viewer: { kind: "exportImage", params: { format: "dicom", dicomDisplay: "keep" } } });
  assert.equal(build({ dicomDisplay: "burn" }).error, "bad-arg:dicomDisplay");
  assert.equal(build({ format: "dcm" }).error, "bad-arg:format");
  assert.equal(build({ content: "../x" }).error, "bad-arg:content");
  assert.equal(build({ range: "all" }).error, "bad-arg:range");
  assert.equal(build({ roi: "yes" }).error, "bad-arg:roi");
  const data = { saved: true, format: "png", content: "pixels", range: "series", count: 12, width: 512, height: 512, containsPatientText: true, pixelSpacingWritten: false, containsPatientHeader: false, dicomDisplay: null, path: "/home/u/out", location: "/home/u", fileName: "YAMADA.png", png: "AAAA", patientName: "YAMADA" };
  const out = T.projectResult("export_view_image", data, P);
  assert.deepEqual(out, { saved: true, format: "png", content: "pixels", range: "series", count: 12, width: 512, height: 512, containsPatientText: true, pixelSpacingWritten: false, containsPatientHeader: false, dicomDisplay: null });
  const s = JSON.stringify(out);
  for (const w of ["/home", "YAMADA", "AAAA", "path", "location", "fileName"]) assert.equal(s.includes(w), false, w);
  const bad = T.projectResult("export_view_image", { saved: "yes", format: "../../x", count: -1, width: 1.5 }, P);
  assert.deepEqual(bad, { saved: false, format: null, content: null, range: null, count: 0, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: false, dicomDisplay: null });
  // dicom: 患者ヘッダあり・表示状態だけを返し、パス等は落ちる
  const dcm = T.projectResult("export_view_image", { saved: true, format: "dicom", content: null, range: "current", count: 1, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: true, dicomDisplay: "tags", path: "/home/u/PT^X.dcm" }, P);
  assert.deepEqual(dcm, { saved: true, format: "dicom", content: null, range: "current", count: 1, width: 0, height: 0, containsPatientText: false, pixelSpacingWritten: false, containsPatientHeader: true, dicomDisplay: "tags" });
  assert.equal(JSON.stringify(dcm).includes("PT^X"), false);
});

test("3D の平滑化: 引数の検査・許可の区分・get_3d_state の説明", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("set_3d_smoothing", a, { projector: off, prefs });
  assert.deepEqual(req({ sigmaMm: 1.5 }), { viewer: { kind: "set3dSmoothing", params: { sigmaMm: 1.5 } } });
  assert.deepEqual(req({ sigmaMm: 0 }), { viewer: { kind: "set3dSmoothing", params: { sigmaMm: 0 } } });
  for (const bad of [{}, { sigmaMm: -0.1 }, { sigmaMm: 3.01 }, { sigmaMm: "1" }, { sigmaMm: 1, extra: 1 }, { sigmaMm: NaN }]) assert.ok(req(bad).error, JSON.stringify(bad));
  assert.equal(req({ sigmaMm: 1 }, { includePhi: false }).error, "control-disabled");
  const t = T.TOOLS.find((x) => x.name === "set_3d_smoothing");
  assert.equal(t.effect, "control");
  assert.match(T.TOOLS.find((x) => x.name === "get_3d_state").description, /smoothingComputing/);
});

test("3D の切り取りの SEG 保存: 引数なし・edit の区分・結果は UID と数だけ", () => {
  const P = createProjector({ includePhi: false });
  const prefs = { includePhi: false, allowViewerEdit: true };
  assert.deepEqual(T.buildRequest("save_3d_cut_as_seg", {}, { projector: P, prefs }), { viewer: { kind: "save3dCutSeg", params: {} } });
  assert.ok(T.buildRequest("save_3d_cut_as_seg", { x: 1 }, { projector: P, prefs }).error); // 余計な引数は拒否
  assert.equal(T.buildRequest("save_3d_cut_as_seg", {}, { projector: P, prefs: { includePhi: false, allowViewerControl: true } }).error, "edit-disabled");
  const uid = "1.2.826.0.1.3680043.8.498.1234567890";
  const out = T.projectResult("save_3d_cut_as_seg", { seriesInstanceUid: uid, segments: 1, foregroundVoxels: 1234, slices: 7, patientName: "YAMADA^TARO", seriesDescription: "x" }, P);
  assert.equal(out.created, true);
  assert.deepEqual([out.segments, out.foregroundVoxels, out.slices], [1, 1234, 7]);
  assert.ok(!JSON.stringify(out).includes("YAMADA"));
});

test("3D のレンダリングモード: 受けるモードは 4 つだけ・許可の区分・引数の検査", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("set_3d_render_mode", a, { projector: off, prefs });
  for (const m of ["vr", "mip", "minip", "surface"]) assert.deepEqual(req({ mode: m }), { viewer: { kind: "set3dRenderMode", params: { mode: m } } });
  for (const bad of [{}, { mode: "ortho" }, { mode: "slab" }, { mode: "SURFACE" }, { mode: 1 }, { mode: "surface", extra: 1 }]) assert.ok(req(bad).error, JSON.stringify(bad));
  assert.equal(req({ mode: "surface" }, { includePhi: false }).error, "control-disabled");
  assert.equal(T.TOOLS.find((x) => x.name === "set_3d_render_mode").effect, "control");
});

test("3D の ROI の色: enabled・outside のどちらか 1 つ以上・型と値の検査・許可の区分", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("set_3d_label_coloring", a, { projector: off, prefs });
  assert.deepEqual(req({ enabled: true }), { viewer: { kind: "set3dLabelColoring", params: { enabled: true } } });
  assert.deepEqual(req({ outside: "hide" }), { viewer: { kind: "set3dLabelColoring", params: { outside: "hide" } } });
  assert.deepEqual(req({ enabled: false, outside: "keep" }), { viewer: { kind: "set3dLabelColoring", params: { enabled: false, outside: "keep" } } });
  for (const bad of [{}, { enabled: "true" }, { enabled: 1 }, { outside: "HIDE" }, { outside: "none" }, { outside: 1 }, { enabled: true, extra: 1 }]) assert.ok(req(bad).error, JSON.stringify(bad));
  assert.equal(req({ enabled: true }, { includePhi: false }).error, "control-disabled");
  assert.equal(T.TOOLS.find((x) => x.name === "set_3d_label_coloring").effect, "control");
});

test("3D の時相: index は整数だけ・許可の区分・範囲外は 3D 側で端に丸める（ここでは通す）", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("set_3d_phase", a, { projector: off, prefs });
  for (const i of [0, 3, -1, 99999]) assert.deepEqual(req({ index: i }), { viewer: { kind: "set3dPhase", params: { index: i } } });
  for (const bad of [{}, { index: 1.5 }, { index: "1" }, { index: 1e9 }, { index: -5000 }, { index: 1, extra: 1 }]) assert.ok(req(bad).error, JSON.stringify(bad));
  assert.equal(req({ index: 1 }, { includePhi: false }).error, "control-disabled");
  assert.equal(T.TOOLS.find((x) => x.name === "set_3d_phase").effect, "control");
});

test("3D の VR プリセット: 引数・許可の区分と、名前を患者情報の設定でだけ返す射影", () => {
  const off = createProjector({ includePhi: false });
  const on = { includePhi: false, allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("apply_3d_preset", a, { projector: off, prefs });
  assert.deepEqual(req({ id: "CT-Bone" }), { viewer: { kind: "apply3dPreset", params: { id: "CT-Bone" } } });
  assert.deepEqual(req({ name: "胸部" }), { viewer: { kind: "apply3dPreset", params: { name: "胸部" } } });
  for (const bad of [{}, { id: "none", name: "x" }, { id: "a/b" }, { name: " " }, { id: "none", extra: 1 }]) assert.ok(req(bad).error, JSON.stringify(bad));
  assert.equal(req({ id: "none" }, { includePhi: false }).error, "control-disabled");
  const data = {
    builtin: ["CT-Bone", "<x>"],
    presets: [
      { id: "aaaa1111", name: "山田さんの胸部", groupName: "胸部グループ", modality: "CT", lut: "x" },
      { id: "bbbb2222", name: "素の設定", groupName: "", modality: "" },
      { id: "BAD", name: "x", groupName: "", modality: "CT" },
    ],
    broken: 1,
  };
  const hidden = T.projectResult("list_3d_presets", data, off);
  assert.deepEqual(hidden, { builtin: ["CT-Bone"], presets: [{ id: "aaaa1111", group: "g1", modality: "CT" }, { id: "bbbb2222", group: null, modality: null }], broken: 1 });
  assert.doesNotMatch(JSON.stringify(hidden), /山田|胸部|素の/);
  const shown = T.projectResult("list_3d_presets", data, createProjector({ includePhi: true }));
  assert.deepEqual([shown.presets[0].name, shown.presets[0].groupName, shown.presets[1].groupName], ["山田さんの胸部", "胸部グループ", ""]);
});

test("simplify_3d_surface: 引数の検査と、表示操作の許可", () => {
  const on = { allowViewerControl: true };
  const off = createProjector({ includePhi: false });
  const mk = (a, prefs = on) => T.buildRequest("simplify_3d_surface", a, { projector: off, prefs });
  assert.deepEqual(mk({ objectId: "mesh-1" }), { viewer: { kind: "simplify3dSurface", params: { objectId: "mesh-1" } } });
  assert.deepEqual(mk({ objectId: "mesh-1", keepPercent: 20, smoothing: "strong" }), {
    viewer: { kind: "simplify3dSurface", params: { objectId: "mesh-1", keepPercent: 20, smoothing: "strong" } },
  });
  assert.equal(mk({ objectId: "../x" }).error, "bad-arg:objectId");
  assert.equal(mk({ objectId: "mesh-1", keepPercent: 0 }).error, "bad-arg:keepPercent");
  assert.equal(mk({ objectId: "mesh-1", keepPercent: 12.5 }).error, "bad-arg:keepPercent");
  assert.equal(mk({ objectId: "mesh-1", smoothing: "max" }).error, "bad-arg:smoothing");
  assert.ok(mk({ objectId: "mesh-1" }, {}).error);
});

test("内視鏡の操作: 位置か向きのどちらかが要る。表示操作の区分", () => {
  const tool = T.TOOLS.find((x) => x.name === "set_endoscopy_view");
  assert.equal(tool.effect, "control");
  const projector = createProjector({ includePhi: false });
  const req = (args, allowViewerControl = true) => T.buildRequest("set_endoscopy_view", args, { projector, prefs: { includePhi: false, allowViewerControl } });
  assert.ok(req({ arcMm: 1 }, false).error);
  assert.deepEqual(req({ arcMm: 12.5 }), { viewer: { kind: "setEndoView", params: { arcMm: 12.5 } } });
  assert.deepEqual(req({ forward: [0, 1, 0] }), { viewer: { kind: "setEndoView", params: { forward: [0, 1, 0] } } });
  for (const bad of [{}, { arcMm: -1 }, { arcMm: "3" }, { forward: [0, 0, 0] }, { forward: [1, 2] }, { arcMm: 1, extra: 1 }]) assert.ok(req(bad).error, JSON.stringify(bad));
});


test("tools: 線量と治療計画の要約 — 画素・UID・自由記述を返さない。名前は患者情報の設定がオンのときだけ", () => {
  const dose = { summary: { sopInstanceUid: "1.2.3", doseUnits: "GY", doseType: "PHYSICAL", summationType: "PLAN", doseComment: "Yamada" }, maxDose: 59.9, rows: 64, columns: 64, frames: 34, values: "AAAA", frameOfReferenceUid: "1.2.3.4" };
  const plan = [{ sopInstanceUid: "1.2.3", label: "Yamada plan", fractionGroups: [{ fractions: 30 }], beams: [{ number: 1, name: "Yamada", type: "STATIC", meterset: 100, controlPoints: [{ gantryAngle: 0 }] }, { number: 2, meterset: null, controlPoints: [] }] }];
  for (const includePhi of [false, true]) {
    const P = createProjector({ includePhi });
    const d = JSON.stringify(T.projectResult("get_rt_dose_summary", dose, P));
    assert.ok(d.includes("59.9") && !d.includes("AAAA") && !d.includes("1.2.3") && !d.includes("Yamada"), d);
    const p = JSON.stringify(T.projectResult("get_rt_plan_summary", plan, P));
    assert.equal(p.includes("Yamada"), includePhi, p);
    assert.ok(p.includes('"totalMeterset":null') && p.includes('"beamCount":2'), p);
  }
});

test("list_ai_findings: 解析オフでは呼べない。患者情報オフでは UID は札で、自由記述は落ちる", () => {
  const P = createProjector({ includePhi: false });
  const names = (prefs) => T.listTools(prefs).map((x) => x.name);
  assert.equal(names(OFF).includes("list_ai_findings"), false); // 負例
  assert.ok(names(ON).includes("list_ai_findings"));
  assert.deepEqual(T.buildRequest("list_ai_findings", {}, { projector: P, prefs: OFF }), { error: "analysis-disabled" });
  assert.equal(T.buildRequest("list_ai_findings", {}, { projector: P, prefs: ON }).path, "/api/ai-findings");
  assert.deepEqual(T.buildRequest("list_ai_findings", { series: "nope" }, { projector: P, prefs: ON }), { error: "unknown-handle:series" });
  assert.equal(T.checkBackendCall("POST", "/api/plugins/x/findings").ok, false);
  const data = [{ id: 1, pluginId: "p1", modelName: "m", modelVersion: "1", studyInstanceUid: "1.2.3.4", seriesInstanceUid: "1.2.3.5", findingCount: 1,
    findings: [{ className: "nodule", probability: 0.5, shape: "point", points: "1.0,2.0,3.0", sopInstanceUid: "1.2.3.6", note: "Yamada Taro" }] }];
  const off = JSON.stringify(T.projectResult("list_ai_findings", data, createProjector({ includePhi: false })));
  for (const hidden of ["1.2.3.4", "1.2.3.5", "1.2.3.6", "Yamada", "nodule"]) assert.equal(off.includes(hidden), false, hidden);
  assert.ok(off.includes("[[1,2,3]]"));
  const on = JSON.stringify(T.projectResult("list_ai_findings", data, createProjector({ includePhi: true })));
  assert.ok(on.includes("Yamada") && on.includes("nodule"));
  // 採否は出す。決めた人とコメントは患者情報の設定がオンのときだけ
  data[0].findings[0].status = "REJECTED";
  data[0].findings[0].latest = { recordedAt: "2026-01-02T03:04:05Z", operatorName: "Operator One", comment: "vessel" };
  const decided = T.projectResult("list_ai_findings", data, createProjector({ includePhi: false })).runs[0].findings[0];
  assert.equal(decided.status, "REJECTED");
  assert.equal(decided.decidedAt, "2026-01-02T03:04:05Z");
  assert.equal(JSON.stringify(decided).includes("Operator One") || JSON.stringify(decided).includes("vessel"), false);
  const named = JSON.stringify(T.projectResult("list_ai_findings", data, createProjector({ includePhi: true })));
  assert.ok(named.includes("Operator One") && named.includes("vessel"));
});

test("list_ai_finding_counts: 件数だけを返し、所見の文字列は出さない。採否の書き込みは無い", () => {
  const P = createProjector({ includePhi: false });
  const names = (prefs) => T.listTools(prefs).map((x) => x.name);
  assert.equal(names(OFF).includes("list_ai_finding_counts"), false); // 負例
  assert.ok(names(ON).includes("list_ai_finding_counts"));
  assert.equal(T.buildRequest("list_ai_finding_counts", {}, { projector: P, prefs: ON }).path, "/api/ai-findings/summary");
  assert.equal(T.checkBackendCall("GET", "/api/ai-findings/summary").ok, true);
  assert.equal(T.checkBackendCall("POST", "/api/ai-reviews").ok, false);
  assert.equal(T.checkBackendCall("POST", "/api/ai-findings/sr").ok, false);
  const out = T.projectResult("list_ai_finding_counts", [{ studyInstanceUid: "1.2.3.4", findingCount: 3, unreviewed: 2, accepted: 1, rejected: 0, needsReview: null, top: { className: "nodule" } }], P);
  assert.deepEqual({ ...out.studies[0], study: "" }, { study: "", findingCount: 3, unreviewed: 2, accepted: 1, rejected: 0, needsReview: null });
  assert.equal(JSON.stringify(out).includes("1.2.3.4") || JSON.stringify(out).includes("nodule"), false);
});

test("set_3d_clip_box: 表示操作の許可が要り、mm の 3 値だけを通す", () => {
  const off = createProjector({ includePhi: false });
  const on = { allowViewerControl: true };
  const req = (a, prefs = on) => T.buildRequest("set_3d_clip_box", a, { projector: off, prefs });
  assert.ok(!T.listTools({ allowViewerControl: false }).some((t) => t.name === "set_3d_clip_box"));
  assert.ok(T.listTools(on).some((t) => t.name === "set_3d_clip_box"));
  assert.ok(req({ sizeMm: [1, 1, 1] }, {}).error);
  assert.deepEqual(req({ centerMm: [1, -2, 3], sizeMm: [24, 6, 8] }), { viewer: { kind: "set3dClipBox", params: { centerMm: [1, -2, 3], sizeMm: [24, 6, 8] } } });
  assert.deepEqual(req({ sizeMm: [24, 6, 8] }), { viewer: { kind: "set3dClipBox", params: { sizeMm: [24, 6, 8] } } });
  for (const bad of [{}, { sizeMm: [0, 1, 1] }, { sizeMm: [-1, 1, 1] }, { sizeMm: [1, 1] }, { centerMm: [0, 0, 100001] }, { centerMm: "0,0,0" }]) assert.ok(req(bad).error, JSON.stringify(bad));
});
