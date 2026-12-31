/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * ROI（幾何注釈）の自動保存・復元の司令塔（`fw/roi-manager-design.md` M5）。
 *
 * <p>役割は 3 つだけで、**Cornerstone にも React にも依存しない**（注入で受ける）。
 * ①変更をデバウンスして保存 ②版の保持と 409（競合）時のマージ再試行 ③削除の差分から墓標を作る。
 * 変換の実体は {@link ./roiPersistence}（純関数）、搬送は {@link ./roiPersistenceApi}。
 *
 * <p><b>なぜ「既知の UID」を持つか</b>: 削除は差分で検出する。ユーザーの削除操作を捕まえる方式だと
 * 経路（個別 Delete / ROI マネージャ / 全消去 / undo）ごとに漏れるため、
 * 「前回時点で存在した UID」から「いま存在する UID」を引いた差を削除とみなす。
 */
import { log } from "../log";
import {
  buildSaveFile,
  mergeSaveFiles,
  parseSaveFile,
  sphereToSolid,
  tombstonesFor,
  type ParsedRoiFile,
  type RoiTombstone,
  type SavedRoi,
} from "./roiPersistence";
import { fetchRoiDocument, saveRoiDocument } from "./roiPersistenceApi";
import { mergeSolids, type Roi3dBox } from "./roi3dBox";
import { mergeGeometry, type PatientGeometry } from "./patientGeometry";
import { mergeMeasures, type Measure3d } from "./roiMeasure3d";
import { mergeBoxes, type SavedBox } from "./savedBox";
import { announceRoiSaved } from "./roiChangeChannel";

/** 保存 1 回分の結果。UI が「保存済み」表示や失敗通知に使う。 */
export interface RoiSaveResult {
  ok: boolean;
  /** 保存された ROI 件数。 */
  roiCount?: number;
  /** 競合で 1 度マージ再試行したか（監査ログ用）。 */
  merged?: boolean;
  error?: string;
}

/** 患者ごとの保存状態。 */
interface PatientState {
  /** backend の楽観ロック版。未読なら undefined、未保存なら null。 */
  version?: number | null;
  /** 前回の読み込み／保存時点で存在していた ROI の UID。削除の差分検出に使う。 */
  known: Set<string>;
  /** 取り消しで戻した ROI。保存が通るまで、他の版に残る削除の記録より優先する。 */
  revived: Set<string>;
  /** まだ保存できていない墓標（保存が成功するまで持ち越す）。 */
  pendingTombstones: Map<string, RoiTombstone>;
  /** デバウンスのタイマー。 */
  timer?: ReturnType<typeof setTimeout>;
  /** 実行中の保存（多重実行を避ける）。 */
  inflight?: Promise<RoiSaveResult>;
  /** 実行中に更に変更が来たか（保存後にもう 1 度回す）。 */
  dirtyAgain?: boolean;
  /**
   * 直近に読み込んだ／保存した ROI の内容。
   *
   * <p>**表示していないシリーズの ROI を守るために要る**。復元は「表示中スタックに属する ROI」
   * だけを annotation state へ戻すので、別シリーズの ROI はメモリ上に存在しない。
   * 収集結果をそのまま保存すると、それらが「消えた」と判定されて墓標が立ち、**実際に消える**。
   * そこで収集側がこの内容を見て、いま見えていない ROI をそのまま持ち越す。
   */
  loaded: SavedRoi[];
  /**
   * 旧版が書いた QCA / QVA の解析状態。**中身は読まない**。ROI と違い収集関数を持たないので、
   * 読み込んだものをここに持ち越し、保存のたびにそのまま書き戻す。持ち越さないと、
   * 次の ROI 保存で古い解析状態が消える。
   */
  analyses: unknown[];
  /**
   * パラメトリック 3D ROI（`roi3dBox.ts`）。**`analyses` と同じ作法で持ち越す**: 球もここ（保存形では `spheres`）。
   * 開いていないシリーズの分も持ち越す（持ち越さないと保存で消える）。編集は `setSolidsForSeries`。
   */
  solids: Roi3dBox[];
  /** 3D の 2 点定規。`solids` と同じ作法で持ち越す（編集するのは 3D 窓）。 */
  measures3d: Measure3d[];
  /** 患者座標の点・平面・曲線・輪郭。定規と同じ作法で持ち越す。 */
  geometry: PatientGeometry[];
  /** 名前を付けた切り抜きの箱。`solids` と同じ作法で持ち越す。 */
  boxes: SavedBox[];
  /**
   * solid・定規に未保存の編集があるか。2D の収集関数を持たない窓（MPR）が保存してよい条件。
   * 収集関数が無い窓が ROI の保存を起こすことは無い（従来どおり `no collector`）。
   */
  solidsDirty?: boolean;
  /** solid・定規を載せ替えた回数。保存中の編集を、保存の結果で上書きしないための印。 */
  revision: number;
}

/** いま保存すべき内容を集めて返す関数（呼び出し側＝Viewer2D が Cornerstone から集める）。 */
export type RoiCollector = () => SavedRoi[];

const states = new Map<string, PatientState>();
const unloadStagers = new Set<(io: StageIo) => void>();
const collectors = new Map<string, RoiCollector>();
const listeners = new Set<(patientKey: string, result: RoiSaveResult) => void>();

/** 既定のデバウンス。ROI のドラッグ中は 1 操作で多数のイベントが出るので、落ち着くまで待つ。 */
export const ROI_SAVE_DEBOUNCE_MS = 1500;

function stateOf(patientKey: string): PatientState {
  let s = states.get(patientKey);
  if (!s) {
    s = { known: new Set(), revived: new Set(), pendingTombstones: new Map(), loaded: [], analyses: [], solids: [], measures3d: [], geometry: [], boxes: [], revision: 0 };
    states.set(patientKey, s);
  }
  return s;
}

/**
 * 患者の ROI 収集関数を登録する（2D Viewer の画面が開いている間だけ）。
 * 返り値で解除。解除時に**保留中の保存を流し切る**（ウィンドウを閉じて計測が消えるのを防ぐ）。
 */
export function registerRoiCollector(patientKey: string, collect: RoiCollector): () => void {
  collectors.set(patientKey, collect);
  return () => {
    if (collectors.get(patientKey) === collect) {
      const s = states.get(patientKey);
      if (s?.timer) {
        clearTimeout(s.timer);
        s.timer = undefined;
        // 解除の直前に 1 度だけ保存する（await はしない＝アンマウントを待たせない）。
        void saveRoiNow(patientKey);
      }
      collectors.delete(patientKey);
    }
  };
}

/** 保存結果の購読（保存済み表示・失敗通知用）。 */
export function subscribeRoiSave(l: (patientKey: string, result: RoiSaveResult) => void): () => void {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

function notify(patientKey: string, result: RoiSaveResult): void {
  for (const l of [...listeners]) {
    try {
      l(patientKey, result);
    } catch {
      /* ignore */
    }
  }
}

/**
 * 復元用の読み込みキャッシュ。タイルが複数あると同じ患者の ROI を同時に読もうとするため、
 * **1 患者 1 回の fetch** にまとめる（復元は各タイルが自分のスタック分だけ拾う）。
 */
const loadCache = new Map<string, Promise<ParsedRoiFile>>();

/** 復元用の読み込み（患者単位でキャッシュ）。保存に成功すると自動で無効化される。 */
export function loadRoisCached(patientKey: string): Promise<ParsedRoiFile> {
  let p = loadCache.get(patientKey);
  if (!p) {
    p = loadRois(patientKey);
    loadCache.set(patientKey, p);
  }
  return p;
}

/** 読み込みキャッシュを捨てる（保存後・患者切替時）。 */
export function invalidateRoiCache(patientKey?: string): void {
  if (patientKey) loadCache.delete(patientKey);
  else loadCache.clear();
}

/** 削除の取り消しで ROI が戻ったことを伝える（削除の記録を外す）。 */
export function reviveRois(patientKey: string, uids: readonly string[]): void {
  const s = stateOf(patientKey);
  for (const u of uids) {
    s.pendingTombstones.delete(u);
    s.revived.add(u);
  }
}

/**
 * 保存済みの ROI を読み出す（復元の入口）。**版と既知 UID をここで確定させる**ので、
 * 復元する側は必ずこれを通す（読まずに保存すると backend が 409 を返す）。
 */
export async function loadRois(patientKey: string): Promise<ParsedRoiFile> {
  const s = stateOf(patientKey);
  try {
    const dto = await fetchRoiDocument(patientKey);
    s.version = dto.version;
    const parsed = parseSaveFile(dto.json);
    // 読んだ時点の UID を「既知」に入れる。以後これが消えたら削除とみなす。
    for (const r of parsed.rois) s.known.add(r.roiUid);
    s.loaded = parsed.rois;
    s.analyses = parsed.analyses;
    for (const t of parsed.deleted) s.pendingTombstones.set(t.roiUid, t);
    // solid（球を含む）・定規は未保存の編集を捨てない。同じ id は updatedAt の新しい方。
    // 墓標（保存済みの削除と、まだ保存できていない削除）の id は戻さない。
    const buried = new Set(s.pendingTombstones.keys());
    s.solids = mergeSolids(parsed.solids, s.solids, buried);
    s.measures3d = mergeMeasures(parsed.measures3d, s.measures3d, buried);
    s.geometry = mergeGeometry(parsed.geometry, s.geometry, buried);
    s.boxes = mergeBoxes(parsed.boxes, s.boxes, buried);
    return { ...parsed, analyses: s.analyses, solids: s.solids, measures3d: s.measures3d, geometry: s.geometry, boxes: s.boxes };
  } catch (e) {
    log.warn("roi load failed", patientKey, e);
    // 読めなかったときは版を未確定のままにする（未確定だと保存を試みない＝上書き事故を避ける）。
    return { rois: [], deleted: [], analyses: [], solids: [], measures3d: [], geometry: [], boxes: [] };
  }
}

/** 変更を受けて保存を予約する（デバウンス）。 */
export function scheduleRoiSave(patientKey: string, debounceMs = ROI_SAVE_DEBOUNCE_MS): void {
  if (!patientKey || !collectors.has(patientKey)) return;
  const s = stateOf(patientKey);
  if (s.inflight) {
    // 保存中の変更は取りこぼさない（終わってからもう 1 度回す）。
    s.dirtyAgain = true;
    return;
  }
  if (s.timer) clearTimeout(s.timer);
  s.timer = setTimeout(() => {
    s.timer = undefined;
    void saveRoiNow(patientKey);
  }, debounceMs);
}

/**
 * 閉じる・再読み込みの直前に、保存待ち（デバウンス中）の患者を今すぐ送る。
 * 🔴 React のアンマウントはページごと閉じるときは走らないので、`pagehide` から呼ぶ（`unloadFlush.ts`）。
 * `put` → `fetch` は同期で開始されるので、閉じる前に要求が出る。`keepalive` で送信中に閉じても切れない。
 */
export function flushRoiSavesForUnload(): void {
  for (const stage of unloadStagers) stage({ solids: stageSolidsForSeries, measures: stageMeasures3dForSeries });
  for (const [patientKey, s] of states) {
    if (s.timer || s.solidsDirty) void saveRoiNow(patientKey, { keepalive: true });
  }
}

/** いま保存する（明示保存・アンマウント時のフラッシュ）。予約済みのデバウンスは取り消す。 */
export function saveRoiNow(patientKey: string, opts?: { keepalive?: boolean }): Promise<RoiSaveResult> {
  const s = stateOf(patientKey);
  if (s.timer) {
    clearTimeout(s.timer);
    s.timer = undefined;
  }
  if (s.inflight) {
    s.dirtyAgain = true;
    return s.inflight;
  }
  const run = doSave(patientKey, opts?.keepalive).then(async (result) => {
    s.inflight = undefined;
    notify(patientKey, result);
    if (s.dirtyAgain && result.ok) {
      s.dirtyAgain = false;
      return saveRoiNow(patientKey);
    }
    s.dirtyAgain = false;
    return result;
  });
  s.inflight = run;
  return run;
}

async function doSave(patientKey: string, keepalive = false): Promise<RoiSaveResult> {
  const s = stateOf(patientKey);
  // 2D の収集関数が無い窓（MPR）は solid の保存に限り、直近に読んだ ROI をそのまま書き戻す。
  const collect = collectors.get(patientKey) ?? (s.solidsDirty ? () => s.loaded : undefined);
  if (!collect) return { ok: false, error: "no collector" };
  const soloSolids = !collectors.has(patientKey);
  // 版が未確定なら、まず読む（読まずに保存すると backend が 409 を返す仕様）。
  if (s.version === undefined) {
    await loadRois(patientKey);
    if (s.version === undefined) return { ok: false, error: "version unresolved" };
  }

  let rois: SavedRoi[];
  try {
    rois = collect();
  } catch (e) {
    log.warn("roi collect failed", patientKey, e);
    return { ok: false, error: String(e) };
  }
  // 差分で削除を判定するのは ROI だけ。solid（球を含む）の墓標は `setSolidsForSeries` が作る。
  const present = new Set(rois.map((r) => r.roiUid));
  const now = new Date().toISOString();
  for (const t of tombstonesFor(s.known, present, now)) s.pendingTombstones.set(t.roiUid, t);
  // 生きている ROI は墓標から外す（同じ UID が復活することは無いが、取り違えを防ぐ多重防御）。
  for (const uid of present) s.pendingTombstones.delete(uid);

  const sent = s.revision;
  const local: ParsedRoiFile = {
    rois,
    deleted: [...s.pendingTombstones.values()],
    analyses: s.analyses,
    solids: s.solids,
    measures3d: s.measures3d,
    geometry: s.geometry,
    boxes: s.boxes,
  };

  try {
    const saved = await put(patientKey, local, s.version, keepalive);
    commit(s, saved.content, saved.version, sent);
    announceRoiSaved(patientKey);
    return { ok: true, roiCount: saved.content.rois.length };
  } catch (e) {
    const msg = String(e);
    // 409 = 別ウィンドウが先に保存した。読み直して**マージ**してから 1 度だけ再試行する
    // （単純な上書きにすると相手の計測が消える）。
    if (!/HTTP 409|版が古い|既に保存|同時に保存|保存先が存在しません/.test(msg)) {
      log.warn("roi save failed", patientKey, e);
      return { ok: false, error: msg };
    }
    try {
      const dto = await fetchRoiDocument(patientKey);
      const remote = parseSaveFile(dto.json);
      // 収集関数の無い窓の `loaded` は古いことがある（2D の窓が先に編集した ROI を巻き戻さない）。
      // ROI は相手（remote）をそのまま採り、こちらは solid だけを混ぜる。
      const alive = { ...remote, deleted: remote.deleted.filter((t) => !s.revived.has(t.roiUid)) };
      const merged = mergeSaveFiles(alive, soloSolids ? { ...local, rois: [] } : local);
      const saved = await put(patientKey, merged, dto.version, keepalive);
      commit(s, saved.content, saved.version, sent);
      announceRoiSaved(patientKey);
      return { ok: true, roiCount: saved.content.rois.length, merged: true };
    } catch (e2) {
      log.warn("roi save retry failed", patientKey, e2);
      return { ok: false, error: String(e2), merged: true };
    }
  }
}

async function put(
  patientKey: string,
  content: ParsedRoiFile,
  version: number | null | undefined,
  keepalive = false,
): Promise<{ content: ParsedRoiFile; version: number | null }> {
  const file = buildSaveFile(content.rois, content.deleted, "graphy-next", content.analyses, content.solids, content.measures3d, content.geometry, content.boxes);
  const dto = await saveRoiDocument(patientKey, JSON.stringify(file), file.rois.length, version ?? null, keepalive);
  // 上限で切られた墓標を状態にも反映するため、保存した内容（＝切られた後）を返す。
  // `solids` はメモリ上の形（球を含む 1 つの一覧）へ戻す。
  const solids = mergeSolids((file.spheres ?? []).map(sphereToSolid), file.solids ?? [], new Set());
  return {
    content: { rois: file.rois, deleted: file.deleted ?? [], analyses: file.analyses ?? [], solids, measures3d: file.measures3d ?? [], geometry: file.geometry ?? [], boxes: file.boxes ?? [] },
    version: dto.version,
  };
}

function commit(s: PatientState, content: ParsedRoiFile, version: number | null, sent: number): void {
  // 保存した内容が最新なので、復元キャッシュは捨てる（次に開くタイルは新しい方を見る）。
  loadCache.clear();
  s.version = version;
  for (const r of content.rois) s.revived.delete(r.roiUid);
  s.known = new Set(content.rois.map((r) => r.roiUid));
  s.loaded = content.rois;
  s.analyses = content.analyses;
  const tombstones = new Map(content.deleted.map((t) => [t.roiUid, t]));
  if (s.revision === sent) {
    s.pendingTombstones = tombstones;
    s.solids = content.solids;
    s.measures3d = content.measures3d;
    s.geometry = content.geometry;
    s.boxes = content.boxes;
    s.solidsDirty = false;
    return;
  }
  // 保存中に solid・定規が編集された。手元の方が新しいので残し、次の保存で書く。
  for (const [uid, t] of s.pendingTombstones) tombstones.set(uid, t);
  for (const x of [...s.solids, ...s.measures3d, ...s.geometry, ...s.boxes]) tombstones.delete(x.id);
  s.pendingTombstones = tombstones;
}

/**
 * 直近に読み込んだ／保存した ROI（収集側が「いま見えていない ROI」を持ち越すために読む）。
 * これを渡さずに収集すると、表示していないシリーズの ROI が削除扱いになる。
 */
export function getLoadedRois(patientKey: string): SavedRoi[] {
  return states.get(patientKey)?.loaded ?? [];
}

/** 直近に読み込んだ／保存した solid のうち、このシリーズのもの。 */
export function getSolidsForSeries(patientKey: string, seriesUid: string): Roi3dBox[] {
  return (states.get(patientKey)?.solids ?? []).filter((x) => x.seriesUid === seriesUid);
}

/**
 * このシリーズの solid を現在の内容へ置き換える（保存はしない）。他のシリーズの solid は触らない。
 * **前回あったのに無くなった id は墓標**にして削除を伝える。
 *
 * <p>`known` は呼び出し側の窓が前回持っていた id。渡すと、窓が一度も持っていない id（保存の競合で
 * 混ざった他の窓の分など）は「消した」とみなさず残す。
 */
function stageSolidsForSeries(patientKey: string, seriesUid: string, solids: Roi3dBox[], known?: ReadonlySet<string>): void {
  const s = stateOf(patientKey);
  s.solids = replaceSeries(s, s.solids, seriesUid, solids, known);
  s.revision++;
  s.solidsDirty = true;
}

function stageMeasures3dForSeries(patientKey: string, seriesUid: string, items: Measure3d[], known?: ReadonlySet<string>): void {
  const s = stateOf(patientKey);
  s.measures3d = replaceSeries(s, s.measures3d, seriesUid, items, known);
  s.revision++;
  s.solidsDirty = true;
}

function replaceSeries<T extends { id: string }>(
  s: PatientState,
  all: T[],
  seriesUid: string,
  next: T[],
  known?: ReadonlySet<string>,
  seriesOf: (x: T) => string | undefined = (x) => (x as { seriesUid?: string }).seriesUid,
): T[] {
  const now = new Date().toISOString();
  const keep = new Set(next.map((x) => x.id));
  const unseen: T[] = [];
  for (const prev of all) {
    if (seriesOf(prev) !== seriesUid || keep.has(prev.id)) continue;
    if (known && !known.has(prev.id)) unseen.push(prev);
    else s.pendingTombstones.set(prev.id, { roiUid: prev.id, at: now });
  }
  // 削除の取り消しで戻ったものは生きているので墓標から外す（墓標が残ると保存のたびに落とされる）。
  for (const x of next) s.pendingTombstones.delete(x.id);
  return [...all.filter((x) => seriesOf(x) !== seriesUid), ...unseen, ...next];
}

/** この患者の、直近に読み込んだ／保存した切り抜きの箱。 */
export function getBoxes(patientKey: string): SavedBox[] {
  return states.get(patientKey)?.boxes ?? [];
}

/** 切り抜きの箱を足す（同じ id は置き換える）。 */
export function saveBox(patientKey: string, box: SavedBox): Promise<RoiSaveResult> {
  if (!patientKey) return Promise.resolve({ ok: false, error: "no patient key" });
  const s = stateOf(patientKey);
  s.boxes = [...s.boxes.filter((x) => x.id !== box.id), box];
  s.pendingTombstones.delete(box.id);
  s.revision++;
  s.solidsDirty = true;
  return saveRoiNow(patientKey);
}

/** 切り抜きの箱を消す（墓標で他の窓にも伝える）。 */
export function removeBox(patientKey: string, id: string): Promise<RoiSaveResult> {
  if (!patientKey) return Promise.resolve({ ok: false, error: "no patient key" });
  const s = stateOf(patientKey);
  s.boxes = s.boxes.filter((x) => x.id !== id);
  s.pendingTombstones.set(id, { roiUid: id, at: new Date().toISOString() });
  s.revision++;
  s.solidsDirty = true;
  return saveRoiNow(patientKey);
}

/** このシリーズの患者座標の形。 */
export function getGeometryForSeries(patientKey: string, seriesUid: string): PatientGeometry[] {
  return (states.get(patientKey)?.geometry ?? []).filter((x) => x.space.seriesUid === seriesUid);
}

/** このシリーズの形を置き換えて保存する（作法は定規と同じ）。 */
export function setGeometryForSeries(patientKey: string, seriesUid: string, items: PatientGeometry[], known?: ReadonlySet<string>): Promise<RoiSaveResult> {
  if (!patientKey) return Promise.resolve({ ok: false, error: "no patient key" });
  const s = stateOf(patientKey);
  s.geometry = replaceSeries(s, s.geometry, seriesUid, items, known, (x) => x.space.seriesUid);
  s.revision++;
  s.solidsDirty = true;
  return saveRoiNow(patientKey);
}

/** このシリーズの solid を置き換えて保存する（編集した窓が呼ぶ）。 */
export function setSolidsForSeries(patientKey: string, seriesUid: string, solids: Roi3dBox[], known?: ReadonlySet<string>): Promise<RoiSaveResult> {
  if (!patientKey) return Promise.resolve({ ok: false, error: "no patient key" });
  stageSolidsForSeries(patientKey, seriesUid, solids, known);
  return saveRoiNow(patientKey);
}

/**
 * 他の窓が保存した solid を取り込む（窓間ライブ共有）。**solid だけ**を混ぜる。
 * 版・`loaded`・`known` は動かさない: 動かすと、2D 窓の収集が「表示していない他窓の ROI」を
 * 削除とみなして墓標を立てたり、版が進んで 409 による相手の ROI の保護が効かなくなる。
 */
export function mergeRemoteSolids(patientKey: string, remote: Roi3dBox[], buried: ReadonlySet<string>): void {
  const s = states.get(patientKey);
  if (!s) return;
  s.solids = mergeSolids(remote, s.solids, new Set(buried));
}

/** 直近に読み込んだ／保存した定規のうち、このシリーズのもの。 */
export function getMeasures3dForSeries(patientKey: string, seriesUid: string): Measure3d[] {
  return (states.get(patientKey)?.measures3d ?? []).filter((x) => x.seriesUid === seriesUid);
}

/** このシリーズの定規を置き換えて保存する。{@link setSolidsForSeries} と同じ規則。 */
export function setMeasures3dForSeries(patientKey: string, seriesUid: string, items: Measure3d[], known?: ReadonlySet<string>): Promise<RoiSaveResult> {
  if (!patientKey) return Promise.resolve({ ok: false, error: "no patient key" });
  stageMeasures3dForSeries(patientKey, seriesUid, items, known);
  return saveRoiNow(patientKey);
}

/** 他の窓が保存した定規を取り込む。{@link mergeRemoteSolids} と同じ理由で、版・loaded・known は動かさない。 */
export function mergeRemoteMeasures(patientKey: string, remote: Measure3d[], buried: ReadonlySet<string>): void {
  const s = states.get(patientKey);
  if (!s) return;
  s.measures3d = mergeMeasures(remote, s.measures3d, new Set(buried));
}

/**
 * ページを閉じる直前に呼ぶ「保留中の編集を載せる」関数を登録する。台帳側（solid・定規）は保存を
 * 遅らせているので、載せてから送らないと直前の編集が失われる。
 */
export function registerUnloadStager(stage: (io: StageIo) => void): void {
  unloadStagers.add(stage);
}

export interface StageIo {
  solids: typeof stageSolidsForSeries;
  measures: typeof stageMeasures3dForSeries;
}

/** テスト・患者切替用に状態を捨てる。 */
export function resetRoiSaveState(patientKey?: string): void {
  if (patientKey) {
    const s = states.get(patientKey);
    if (s?.timer) clearTimeout(s.timer);
    states.delete(patientKey);
    loadCache.delete(patientKey);
    return;
  }
  for (const s of states.values()) {
    if (s.timer) clearTimeout(s.timer);
  }
  states.clear();
  collectors.clear();
  loadCache.clear();
}
