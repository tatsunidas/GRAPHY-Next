// `node --test`。2D ビューアの表示操作の履歴（元に戻す）・符号の許可リスト・連打の上限。設計: roadmap fw/mcp-server-design.md §6（段 4c-1）。
const test = require("node:test");
const assert = require("node:assert/strict");

const { createViewerControl, safeError, RATE, MAX_HISTORY } = require("./mcpViewerControl");

/** 2D 窓の偽物。操作ごとに逆操作を返し、呼ばれた命令を記録する。 */
function fakeViewer(over = {}) {
  const calls = [];
  const relay = async (sid, cmd) => {
    calls.push({ sid, cmd });
    if (over.reply) return over.reply(cmd, calls.length);
    return { ok: true, inverse: [{ id: "setWindowLevel", params: { center: 1, width: 2 } }] };
  };
  return { relay, calls };
}
const act = (id, params = {}) => ({ kind: "action", id, params });

test("control: 操作は 2D 窓へ mcp:<client> の action として渡り、結果に inverse は含まれない（履歴は main が持つ）", async () => {
  const v = fakeViewer();
  const c = createViewerControl({ relay: v.relay });
  const r = await c.run("claude-a", act("setWindowLevel", { center: 40, width: 400 }));
  assert.deepEqual(r, { ok: true, control: { applied: "setWindowLevel", undoDepth: 1 } });
  assert.equal(JSON.stringify(r).includes("inverse"), false);
  assert.deepEqual(v.calls[0], { sid: "mcp:claude-a", cmd: { kind: "action", id: "setWindowLevel", params: { center: 40, width: 400 } } });
});

test("control: undo は履歴を新しい順に戻し、逆操作を同じ口で再実行する。空なら nothing-to-undo", async () => {
  let n = 0;
  const v = fakeViewer({ reply: () => ({ ok: true, inverse: [{ id: "goToSlice", params: { index: n++ } }] }) });
  const c = createViewerControl({ relay: v.relay });
  await c.run("a", act("goToSlice", { index: 5 }));
  await c.run("a", act("goToSlice", { index: 9 }));
  v.calls.length = 0;
  const u1 = await c.run("a", { kind: "undo" });
  assert.deepEqual(u1, { ok: true, control: { undone: true, undoDepth: 1 } });
  assert.deepEqual(v.calls[0].cmd, { kind: "action", id: "goToSlice", params: { index: 1 } }); // 2 つ目の操作の逆（新しい順）
  await c.run("a", { kind: "undo" });
  assert.deepEqual(await c.run("a", { kind: "undo" }), { ok: false, error: "nothing-to-undo" });
});

test("control: 履歴は接続ごとに独立。上限を超えたら古いものから捨てる", async () => {
  const v = fakeViewer();
  const c = createViewerControl({ relay: v.relay, maxHistory: 3, rate: { max: 1000, windowMs: 1000 } });
  for (let i = 0; i < 5; i++) await c.run("a", act("flipH"));
  assert.equal(c.depth("a"), 3);
  assert.equal(c.depth("b"), 0);
  assert.deepEqual(await c.run("b", { kind: "undo" }), { ok: false, error: "nothing-to-undo" }); // 他の接続の操作は戻せない
  assert.equal(MAX_HISTORY, 20);
});

test("control: 負例 — 固定リストに無い操作（アシスタント専用・読み取り）は窓へ送らない。write は allowEdit なしでは窓へ送らない。履歴に紛れた偽の逆操作も実行しない", async () => {
  const v = fakeViewer();
  const c = createViewerControl({ relay: v.relay });
  for (const id of ["removeAssistantRoi", "getState", "getMeasurements", "captureView", "pluginTool", "x"]) {
    assert.deepEqual(await c.run("a", act(id), { allowEdit: true, confirm: async () => true }), { ok: false, error: "viewer-failed" }, id);
  }
  for (const id of ["createRoi", "clearMeasurements", "createContourRoi"]) {
    assert.deepEqual(await c.run("a", act(id)), { ok: false, error: "edit-disabled" }, id); // 許可なし
    assert.deepEqual(await c.run("a", act(id), { allowEdit: false, confirm: async () => true }), { ok: false, error: "edit-disabled" }, id);
  }
  assert.equal(v.calls.length, 0);
  // 2D 窓が（想定外に）write の逆操作を返しても、履歴に入れない（実行されない）
  const bad = fakeViewer({ reply: () => ({ ok: true, inverse: [{ id: "clearMeasurements", params: {} }, { id: "createRoi", params: {} }, { id: "getState", params: {} }] }) });
  const c2 = createViewerControl({ relay: bad.relay });
  const r = await c2.run("a", act("flipH"));
  assert.deepEqual(r, { ok: true, control: { applied: "flipH", undoDepth: 0 } });
  assert.deepEqual(await c2.run("a", { kind: "undo" }), { ok: false, error: "nothing-to-undo" });
});

test("control: 失敗は符号の許可リストだけ返す（例外の文・窓の本文は返さない）。no-viewer なら履歴を捨てる", async () => {
  const replies = [{ ok: false, error: "no-tile" }, { ok: false, error: "unknown-preset" }, { ok: false, error: "out-of-range:width" }, { ok: false, error: "exec-failed:YAMADA^TARO" }, { ok: false, error: "approval-required" }, null];
  let i = 0;
  const v = fakeViewer({ reply: () => replies[i++] });
  const c = createViewerControl({ relay: v.relay, rate: { max: 1000, windowMs: 1000 } });
  assert.deepEqual(await c.run("a", act("flipH")), { ok: false, error: "no-tile" });
  assert.deepEqual(await c.run("a", act("applyWlPreset", { name: "x" })), { ok: false, error: "unknown-preset" });
  assert.deepEqual(await c.run("a", act("setWindowLevel", { center: 1, width: 1 })), { ok: false, error: "out-of-range:width" });
  assert.deepEqual(await c.run("a", act("flipH")), { ok: false, error: "viewer-failed" }); // 本文を含み得る符号は丸める
  assert.deepEqual(await c.run("a", act("flipH")), { ok: false, error: "viewer-failed" });
  assert.deepEqual(await c.run("a", act("flipH")), { ok: false, error: "viewer-failed" });
  const thrower = createViewerControl({ relay: async () => { throw new Error("boom YAMADA"); } });
  assert.deepEqual(await thrower.run("a", act("flipH")), { ok: false, error: "viewer-failed" });
  // 窓が閉じたら、その接続の履歴は今の画面と合わないので捨てる
  let closed = false;
  const w = fakeViewer({ reply: () => (closed ? { ok: false, error: "no-viewer" } : { ok: true, inverse: [{ id: "flipH", params: {} }] }) });
  const c2 = createViewerControl({ relay: w.relay });
  await c2.run("a", act("flipH"));
  assert.equal(c2.depth("a"), 1);
  closed = true;
  assert.deepEqual(await c2.run("a", act("flipH")), { ok: false, error: "no-viewer" });
  assert.equal(c2.depth("a"), 0);
  assert.equal(safeError("exec-failed:x"), "viewer-failed");
  assert.equal(safeError("rate-limited"), "rate-limited");
});

test("control: 連打の上限（接続ごと）。窓が過ぎれば再び通る。別の接続には影響しない", async () => {
  let t = 1_000_000;
  const v = fakeViewer();
  const c = createViewerControl({ relay: v.relay, now: () => t });
  for (let i = 0; i < RATE.max; i++) assert.equal((await c.run("a", act("flipH"))).ok, true, `#${i}`);
  assert.deepEqual(await c.run("a", act("flipH")), { ok: false, error: "rate-limited" });
  assert.deepEqual(await c.run("a", { kind: "undo" }), { ok: false, error: "rate-limited" }); // undo も数える
  assert.equal((await c.run("b", act("flipH"))).ok, true);
  t += RATE.windowMs + 1;
  assert.equal((await c.run("a", act("flipH"))).ok, true);
  assert.equal(v.calls.length, RATE.max + 2);
});

test("control: clear — 受け口を止めたとき履歴を捨てる", async () => {
  const c = createViewerControl({ relay: fakeViewer().relay });
  await c.run("a", act("flipH"));
  await c.run("b", act("flipH"));
  c.clear("a");
  assert.equal(c.depth("a"), 0);
  assert.equal(c.depth("b"), 1);
  c.clear();
  assert.equal(c.depth("b"), 0);
});

// ---- 段 4c-2a: ROI の作成・計測の全削除（allowViewerEdit。実行のたびに利用者へ確認）----
const writeCtx = (confirm, extra = {}) => ({ allowEdit: true, confirm, ...extra });

test("control(write): 承認の閉包が呼ばれ（id と引数）、承認で実行される。逆操作 removeAssistantRoi は履歴に入り、undo でだけ再実行される", async () => {
  const asked = [];
  const v = fakeViewer({ reply: (cmd) => (cmd.id === "createRoi" ? { ok: true, inverse: [{ id: "removeAssistantRoi", params: { roiUid: "roi-1" } }] } : { ok: true }) });
  // viewerRelay の契約: write は opts.confirm(id) が true のときだけ本実行。ここは relay の偽物として confirm を呼んで確かめる
  const relay = async (sid, cmd, opts) => {
    if (opts && typeof opts.confirm === "function" && !(await opts.confirm(cmd.id))) return { ok: false, error: "declined" };
    return v.relay(sid, cmd, opts);
  };
  const c = createViewerControl({ relay });
  const params = { shape: "ellipse", u: 0.5, v: 0.5, radiusXmm: 20, radiusYmm: 10 };
  const r = await c.run("a", act("createRoi", params), writeCtx(async (id, p) => { asked.push({ id, p }); return true; }));
  assert.deepEqual(r, { ok: true, control: { applied: "createRoi", undoDepth: 1 } });
  assert.deepEqual(asked, [{ id: "createRoi", p: params }]);
  assert.equal(JSON.stringify(r).includes("roi-1"), false); // roiUid（逆操作）はクライアントへ返さない
  v.calls.length = 0;
  const u = await c.run("a", { kind: "undo" });
  assert.deepEqual(u, { ok: true, control: { undone: true, undoDepth: 0 } });
  assert.deepEqual(v.calls[0].cmd, { kind: "action", id: "removeAssistantRoi", params: { roiUid: "roi-1" } }); // この ROI だけ消す
  assert.deepEqual(v.calls[0].opts ?? {}, {}); // 消す側に確認は要らない（write ではない）
});

test("control(write): 拒否（declined）・確認の閉包なし・例外は実行されない。履歴も増えない", async () => {
  let executed = 0;
  const relay = async (sid, cmd, opts) => {
    // viewerRelay の契約: 確認が例外でも承認なし（declined）に丸める
    const approved = await Promise.resolve(opts && typeof opts.confirm === "function" ? opts.confirm(cmd.id) : false).then((v) => v === true, () => false);
    if (!approved) return { ok: false, error: "declined" };
    executed++;
    return { ok: true, inverse: [{ id: "removeAssistantRoi", params: { roiUid: "r" } }] };
  };
  const c = createViewerControl({ relay, rate: { max: 1000, windowMs: 1000 } });
  assert.deepEqual(await c.run("a", act("createRoi", {}), writeCtx(async () => false)), { ok: false, error: "declined" });
  assert.deepEqual(await c.run("a", act("createRoi", {}), { allowEdit: true }), { ok: false, error: "declined" }); // 閉包が無ければ取り消し側
  assert.deepEqual(await c.run("a", act("clearMeasurements", {}), writeCtx(async () => { throw new Error("dialog failed"); })), { ok: false, error: "declined" });
  assert.equal(executed, 0);
  assert.equal(c.depth("a"), 0);
});

test("control(write): clearMeasurements は元に戻せない（履歴に積まず irreversible）。ROI の作成の失敗は roi-* の符号で返る", async () => {
  const replies = [{ ok: true }, { ok: false, error: "roi-off-slice" }, { ok: false, error: "self-intersecting:points" }, { ok: false, error: "degenerate:points" }, { ok: false, error: "roi-evil:YAMADA" }, { ok: false, error: "approval-required" }, { ok: false, error: "not-removable" }];
  let i = 0;
  const c = createViewerControl({ relay: async () => replies[i++], rate: { max: 1000, windowMs: 1000 } });
  const ctx = writeCtx(async () => true);
  assert.deepEqual(await c.run("a", act("clearMeasurements"), ctx), { ok: true, control: { applied: "clearMeasurements", undoDepth: 0, irreversible: true } });
  assert.equal(c.depth("a"), 0);
  assert.deepEqual(await c.run("a", act("createRoi", {}), ctx), { ok: false, error: "roi-off-slice" });
  assert.deepEqual(await c.run("a", act("createContourRoi", {}), ctx), { ok: false, error: "self-intersecting:points" });
  assert.deepEqual(await c.run("a", act("createContourRoi", {}), ctx), { ok: false, error: "degenerate:points" });
  assert.deepEqual(await c.run("a", act("createRoi", {}), ctx), { ok: false, error: "viewer-failed" }); // 理由が固定の 10 個に無い → 本文を返さない
  assert.deepEqual(await c.run("a", act("createRoi", {}), ctx), { ok: false, error: "viewer-failed" }); // approval-required は出ないはず（出たら不具合）
  assert.deepEqual(await c.run("a", act("createRoi", {}), ctx), { ok: false, error: "not-removable" });
  assert.deepEqual(await c.run("a", { kind: "undo" }), { ok: false, error: "nothing-to-undo" });
});

test("control(write): 逆操作の履歴に入れてよいのは表示の 11 種と removeAssistantRoi だけ（createRoi など write を undo で再実行しない）", async () => {
  const bad = fakeViewer({ reply: () => ({ ok: true, inverse: [{ id: "createRoi", params: {} }, { id: "clearMeasurements", params: {} }, { id: "removeAssistantRoi", params: { roiUid: "r1" } }, { id: "flipH", params: {} }] }) });
  const c = createViewerControl({ relay: bad.relay });
  await c.run("a", act("flipH"));
  bad.calls.length = 0;
  await c.run("a", { kind: "undo" });
  assert.deepEqual(bad.calls.map((x) => x.cmd.id), ["removeAssistantRoi", "flipH"]);
});

test("control: 輪郭化は件数の数値だけを返し、確認には事前検査の値を渡す。取り消しは undoMaskContours を再実行する", async () => {
  const info = { name: "SECRET NAME", slices: 3 };
  const seen = [];
  const calls = [];
  const relay = async (sid, cmd, opts = {}) => {
    calls.push(cmd);
    if (cmd.id !== "maskToContour") return { ok: true };
    if (!(await opts.confirm(cmd.id, info))) return { ok: false, error: "declined" };
    return { ok: true, inverse: [{ id: "undoMaskContours", params: { token: "u1" } }], result: { created: 5, slices: 3, holes: 1, failed: 0, name: "SECRET NAME", extra: "x" } };
  };
  const c = createViewerControl({ relay });
  const r = await c.run("a", act("maskToContour", { mask: "m1" }), { allowEdit: true, confirm: async (...a) => { seen.push(a); return true; } });
  assert.deepEqual(r, { ok: true, control: { applied: "maskToContour", undoDepth: 1, created: 5, slices: 3, holes: 1, failed: 0 } });
  assert.deepEqual(seen, [["maskToContour", { mask: "m1" }, info]]);
  assert.deepEqual(await c.run("a", { kind: "undo" }), { ok: true, control: { undone: true, undoDepth: 0 } });
  assert.deepEqual(calls.at(-1), { kind: "action", id: "undoMaskContours", params: { token: "u1" } });
  for (const e of ["mask-not-found", "mask-ambiguous", "mask-empty", "roi-thick-slab"]) assert.equal(safeError(e), e);
});

test("3D の ROI の色: 真偽と keep|hide だけを返し、それ以外（名前・文字列）は写さない", async () => {
  let answer = { ok: true, data: { enabled: true, outside: "hide", effective: false, previousEnabled: false, previousOutside: "keep", name: "SECRET", roiNames: ["x"] } };
  const c = createViewerControl({ relay: async () => answer });
  const d = { kind: "set3dLabelColoring", params: { enabled: true } };
  assert.deepEqual(await c.run3d("a", d), { ok: true, control: { enabled: true, effective: false, previousEnabled: false, outside: "hide", previousOutside: "keep" } });
  answer = { ok: true, data: { enabled: "yes", outside: "../../etc", previousOutside: "SECRET" } };
  assert.deepEqual(await c.run3d("a", d), { ok: true, control: {} });
  answer = { ok: false, error: "no-rois" };
  assert.deepEqual(await c.run3d("a", d), { ok: false, error: "no-rois" });
});

test("3D のレンダリングモード: mode の語だけを返し、それ以外は写さない", async () => {
  let answer = { ok: true, data: { mode: "surface", name: "x" } };
  const c = createViewerControl({ relay: async () => answer });
  assert.deepEqual(await c.run3d("a", { kind: "set3dRenderMode", params: { mode: "surface" } }), { ok: true, control: { mode: "surface" } });
  answer = { ok: true, data: { mode: "../../etc" } };
  assert.deepEqual(await c.run3d("a", { kind: "set3dRenderMode", params: { mode: "surface" } }), { ok: true, control: {} });
  answer = { ok: false, error: "no-viewer" };
  assert.deepEqual(await c.run3d("a", { kind: "set3dRenderMode", params: { mode: "surface" } }), { ok: false, error: "no-viewer" });
});

test("3D の時相: index・count・previousIndex の整数だけを返し、失敗の符号は許可リストに丸める", async () => {
  let answer = { ok: true, data: { index: 2, count: 4, previousIndex: 0, label: "YAMADA" } };
  const c = createViewerControl({ relay: async () => answer });
  assert.deepEqual(await c.run3d("a", { kind: "set3dPhase", params: { index: 2 } }), { ok: true, control: { index: 2, count: 4, previousIndex: 0 } });
  answer = { ok: true, data: { index: -1, count: 1.5, previousIndex: "0" } };
  assert.deepEqual(await c.run3d("a", { kind: "set3dPhase", params: { index: 2 } }), { ok: true, control: {} });
  for (const e of ["phase-blocked", "phase-unavailable", "grid-mismatch", "busy", "failed"]) {
    answer = { ok: false, error: e };
    assert.deepEqual(await c.run3d("a", { kind: "set3dPhase", params: { index: 1 } }), { ok: false, error: e });
  }
  answer = { ok: false, error: "phase-secret YAMADA" };
  assert.deepEqual(await c.run3d("a", { kind: "set3dPhase", params: { index: 1 } }), { ok: false, error: "viewer-failed" });
});

test("3D のしきい値サーフェス: id・数値・真偽だけを返し、失敗の符号は許可リストに丸める", async () => {
  let answer = { ok: true, data: { objectId: "mesh-3", triangles: 1234, areaMm2: 56.5, closed: false, name: "Surface 300 HU", patientName: "YAMADA^TARO" } };
  const sent = [];
  const c = createViewerControl({ relay: async (_sid, cmd) => (sent.push(cmd), answer) });
  const params = { threshold: 300 };
  assert.deepEqual(await c.run3d("a", { kind: "create3dThresholdSurface", params }), { ok: true, control: { objectId: "mesh-3", triangles: 1234, areaMm2: 56.5, closed: false } });
  assert.deepEqual(sent, [{ kind: "create3dThresholdSurface", params }]);
  // objectId が想定の形でなければ写さない
  answer = { ok: true, data: { objectId: "../../etc", triangles: 1, areaMm2: 2, closed: true } };
  assert.deepEqual(await c.run3d("a", { kind: "create3dThresholdSurface", params }), { ok: true, control: { triangles: 1, areaMm2: 2, closed: true } });
  answer = { ok: true, data: { removed: true, name: "x" } };
  assert.deepEqual(await c.run3d("a", { kind: "remove3dThresholdSurface", params: { objectId: "mesh-3" } }), { ok: true, control: { removed: true } });
  for (const e of ["empty-surface", "surface-unavailable", "not-threshold-surface", "not-found", "limit", "busy", "aborted", "no-volume", "too-many-triangles"]) {
    answer = { ok: false, error: e };
    assert.deepEqual(await c.run3d("a", { kind: "create3dThresholdSurface", params }), { ok: false, error: e }, e);
  }
  answer = { ok: false, error: "Error: C:\\Users\\x\\secret" };
  assert.deepEqual(await c.run3d("a", { kind: "create3dThresholdSurface", params }), { ok: false, error: "viewer-failed" });
});

test("3D の切り取り: 数値だけを返し、失敗の符号は許可リストに丸め、連打は止める", async () => {
  let answer = { ok: true, data: { cuts: 1, removedVoxels: 5, removedMl: 0.01, removedNow: 5, seriesDescription: "x" } };
  const sent = [];
  const c = createViewerControl({ relay: async (_sid, cmd) => (sent.push(cmd), answer) });
  assert.deepEqual(await c.run3d("a", { kind: "cut3d", params: { axis: "SI" } }), { ok: true, control: { cuts: 1, removedVoxels: 5, removedMl: 0.01, removedNow: 5 } });
  assert.deepEqual(sent, [{ kind: "cut3d", params: { axis: "SI" } }]);
  answer = { ok: false, error: "no-volume" };
  assert.deepEqual(await c.run3d("a", { kind: "undo3d" }), { ok: false, error: "no-volume" });
  answer = { ok: false, error: "TypeError: secret" };
  assert.deepEqual(await c.run3d("a", { kind: "reset3d" }), { ok: false, error: "viewer-failed" });
  for (let i = 0; i < RATE.max; i++) await c.run3d("b", { kind: "reset3d" });
  assert.deepEqual(await c.run3d("b", { kind: "reset3d" }), { ok: false, error: "rate-limited" });
});

test("3D の面の品質: id・数値・真偽だけを返し、名前は写さない", async () => {
  let answer = { ok: true, data: { objectId: "mesh-4", trianglesBefore: 100, triangles: 50, areaMm2Before: 2, areaMm2: 1.9, closed: true, volumeMm3Before: 3, volumeMm3: 2.9, name: "YAMADA_TARO.stl (50%)" } };
  const c = createViewerControl({ relay: async () => answer });
  const desc = { kind: "simplify3dSurface", params: { objectId: "mesh-1" } };
  assert.deepEqual(await c.run3d("a", desc), { ok: true, control: { objectId: "mesh-4", trianglesBefore: 100, triangles: 50, areaMm2Before: 2, areaMm2: 1.9, volumeMm3Before: 3, volumeMm3: 2.9, closed: true } });
  for (const e of ["not-mesh", "not-found", "limit", "busy", "empty-surface", "failed"]) {
    answer = { ok: false, error: e };
    assert.deepEqual(await c.run3d("a", desc), { ok: false, error: e }, e);
  }
});

test("内視鏡の操作: 返すのは位置と向きの数値だけ。no-endoscopy は符号のまま返る", async () => {
  let reply = { ok: true, data: { arcMm: 5, previousArcMm: 2, forward: [0, 1, 0], previousForward: [1, 0, "x"], name: "YAMADA" } };
  const c = createViewerControl({ relay: async () => reply });
  assert.deepEqual(await c.run3d("a", { kind: "setEndoView", params: { arcMm: 5 } }), { ok: true, control: { arcMm: 5, previousArcMm: 2, forward: [0, 1, 0] } });
  reply = { ok: false, error: "no-endoscopy" };
  assert.deepEqual(await c.run3d("a", { kind: "setEndoView", params: { arcMm: 5 } }), { ok: false, error: "no-endoscopy" });
});


test("safeError: main 自身の transfer-disabled と窓の失敗の語は通り、パスなどの本文は viewer-failed になる（画像の書き出し）", () => {
  for (const e of ["transfer-disabled", "declined", "busy", "no-viewer", "no-tile", "sc-virtual", "sc-video", "sc-capture", "bad-param:format", "unknown-param:path", "timeout"]) assert.equal(safeError(e), e, e);
  for (const e of ["/home/u/out", "C:\\Users\\x", "saved to /tmp/a.png", undefined, 5]) assert.equal(safeError(e), "viewer-failed");
});
