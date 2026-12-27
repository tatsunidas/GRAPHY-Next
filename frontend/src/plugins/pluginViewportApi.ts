/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * **H31 — ビューポートの貸し出し** ／ **H32 — 3D 表示（MIP / MINIP / VR）**
 * （`fw/subtraction-design.md` §15.4）。
 *
 * プラグインが渡した DOM に**本体のビューポート**を立てる。W/L・パン/ズーム・スライス送り・
 * 座標の扱いは本体の実装がそのまま効く。
 *
 * <h3>なぜ host API にするのか</h3>
 *
 * `ui.js` は単一ファイルで配信され、**bare specifier を import できない**ので、
 * プラグインから cornerstone も vtk.js も呼べない（§15.7-1）。自前で同梱すれば動くように見えるが、
 * **本体と二重ロードになり、単一の共有 RenderingEngine という前提が壊れる**
 * （`CLAUDE.md` 絶対ルール 1・4）。だから「描画は貸す」形にする。
 *
 * <h3>🔴 このファイルはサブトラクションを知らない</h3>
 *
 * 受け取るのは「値ボリューム」と「表示の指定」だけである。特定の機能の語を本体へ持ち込まない
 * （§12.1）。
 */
import {
  Enums,
  RenderingEngine,
  getRenderingEngine,
  volumeLoader,
  metaData,
  utilities as csUtilities,
  type Types,
} from "@cornerstonejs/core";
import { ENGINE_ID, scheduleEngineResize } from "../viewer/Viewer2D";
import { getOrCreateCameraSync } from "../viewer/sync";
import { fetchLutData } from "../api";
import { SynchronizerManager } from "@cornerstonejs/tools";
import {
  ToolGroupManager,
  TrackballRotateTool,
  PanTool,
  ZoomTool,
  WindowLevelTool,
  StackScrollTool,
  Enums as csToolsEnums,
} from "@cornerstonejs/tools";
import { reapplyModeRendering, removeVolumeSafe } from "../viewer/volumeRender";
import { geomFromIndexToWorld } from "./pluginMeshApi";
import { transposeDirection } from "../viewer/labelVolume";
import { dataRange, rangeFromWindow, voiFunctionOfViewport } from "../viewer/voiFunction";
import { repairColorFunction } from "../viewer/colorFunctionRepair";
import { createValueStack, releaseValueStack, autoWindow } from "./pluginVolumeScheme";
import { installWheelSliceGate } from "../viewer/wheelScroll";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** プラグインが渡す値ボリューム（`PluginVolume` の部分集合）。 */
export interface PluginValueVolume {
  data: Float32Array;
  dims: [number, number, number];
  indexToWorld: number[];
  unit?: string;
}

/**
 * 前景（フュージョンの上側）。**下地とは別のビューポート**として重ねる。
 *
 * 🔴 単一チャンネルのビューポートでは「灰色の下地 ＋ 色の前景 ＋ 透過度」は表現できない。
 * ここは同じ要素にもう 1 枚ビューポートを重ね、**カメラを同期**し、
 * CSS の `mix-blend-mode: screen` ＋ `opacity` で合成する。
 * `screen` を使うのは、**cornerstone のビューポートの背景（黒）が不透明**だからである。
 * 素の `opacity` だけで重ねると黒が下地を薄める（＝全体が濁る）。
 */
export interface PluginViewportOverlay {
  data: Float32Array;
  /** 前景の LUT 名。省略/null はグレースケール。 */
  colormap?: string | null;
  /** 0〜1（既定 0.5）。 */
  opacity?: number;
  window?: { center: number; width: number };
}

export interface PluginViewportOptions {
  /** 表示窓。省略時は値域の 1〜99% から決める。 */
  window?: { center: number; width: number };
  /** フュージョンの前景。省略すると 1 層のまま。 */
  overlay?: PluginViewportOverlay;
  /** 本体の LUT 名（例 `"Hot_Iron"`）。省略/null はグレースケール。 */
  colormap?: string | null;
  /** 最初に出すスライス。 */
  sliceIndex?: number;
}

export interface PluginViewportHandle {
  setSlice(index: number): void;
  getSlice(): number;
  setWindowLevel(center: number, width: number): void;
  /**
   * **中身だけ差し替える**（大きさは同じであること）。
   *
   * <p>手で位置を微調整しながら見る、のような用途では毎フレーム作り直すことになるが、
   * `destroy()` → `mountViewport()` では**カメラ（ズーム・パン）とスライス位置が毎回飛ぶ**。
   * ここはビューポートを残したままスタックを差し替えるので、見ている場所が動かない。
   */
  setVolume(volume: PluginValueVolume, opts?: PluginViewportOptions): Promise<void>;
  /** 前景だけ差し替える（`mountViewport` で `overlay` を渡していたときのみ効く）。 */
  setOverlay(overlay: PluginViewportOverlay): Promise<void>;
  /** 前景の透過度だけ変える（再サンプルなしで即座に効く）。 */
  setOverlayOpacity(opacity: number): void;
  destroy(): void;
}

export type PluginVolumeViewMode = "MIP" | "MINIP" | "VR";

export interface PluginVolumeViewHandle {
  setMode(mode: PluginVolumeViewMode): Promise<void>;
  /**
   * **白黒を反転する**（H32・階調のみ）。
   *
   * 🔴 **MINIP とは別物**。反転するのは投影した**後**の見え方だけで、投影は最大値のまま
   * である。反転した MIP で「いちばん暗い点」は、依然として**最大値**の点。
   * 「減ったところ」を見たいなら `setMode("MINIP")` を使う。
   *
   * <p>ビューポートの背景も一緒に切り替える（反転したのに背景が黒のままだと、
   * ボリュームの外接箱だけが白く浮いて、回すたびに黒い楔が見える）。
   * **カメラは保つ**——反転のたびに向きが戻ると、見比べにならない。
   */
  setInvert(invert: boolean): Promise<void>;
  destroy(): void;
}

/** 本体が LUT を cornerstone の colormap として登録するときの接頭辞（`Viewer2D` と同じ）。 */
const LUT_COLORMAP_PREFIX = "graphy-lut-";

/**
 * host が**必ず用意する**発散カラーマップの名前。差分のように「0 を挟んで正負に意味がある」
 * 値を出すためのもので、負＝青 / 0＝暗灰 / 正＝赤。
 *
 * 🔴 本体の LUT 名（`Hot_Iron` など）は**ユーザーが 1 度 LUT ダイアログで使うまで
 * cornerstone に登録されない**。プラグインがそれを当てにすると「指定したのに灰色のまま」
 * になる（実機で踏んだ）。だから発散色だけは host 側で先に登録しておく。
 */
export const PLUGIN_DIVERGENT_COLORMAP = "divergent";

let divergentRegistered = false;

function ensureDivergentColormap(): void {
  if (divergentRegistered) return;
  const api = (csUtilities as Any)?.colormap;
  if (!api?.registerColormap) return;
  divergentRegistered = true;
  if (api.getColormap?.(PLUGIN_DIVERGENT_COLORMAP)) return;
  // 0 を中心に対称。中心を暗くしておくと「変化なし」が背景に沈み、正負だけが立つ。
  api.registerColormap({
    ColorSpace: "RGB",
    Name: PLUGIN_DIVERGENT_COLORMAP,
    RGBPoints: [
      0.0, 0.13, 0.4, 1.0,
      0.25, 0.1, 0.2, 0.55,
      0.5, 0.08, 0.08, 0.08,
      0.75, 0.7, 0.18, 0.1,
      1.0, 1.0, 0.35, 0.15,
    ],
  });
}

/**
 * プラグインが渡した LUT 名を、実際に登録されている colormap 名へ解決する。
 *
 * 🔴 **未登録の名前を黙って渡さない。** cornerstone は知らない colormap 名を無視するので、
 * 「指定したのに灰色のまま」という、原因の分からない状態になる。ここで解決できなければ
 * **colormap を付けずに（グレースケールで）出し、コンソールに理由を残す**。
 *
 * <p>名前の解釈は `showOverlay`（H4a）と揃えてある: 本体の LUT ダイアログの名前
 * （例 `"Hot_Iron"`）を受け取り、`graphy-lut-<名前>` を探す。生の cornerstone colormap 名も
 * そのまま通す（`"hsv"` など）。**LUT はユーザーが 1 度使えば登録済みになる**が、
 * 一度も開いていないと未登録なので、必ずこの分岐を通す。
 */
async function resolveColormap(name?: string | null): Promise<string | null> {
  if (!name) return null;
  ensureDivergentColormap();
  const api = (csUtilities as Any)?.colormap;
  if (!api?.getColormap) return null;
  const prefixed = `${LUT_COLORMAP_PREFIX}${name}`;
  if (api.getColormap(prefixed)) return prefixed;
  if (api.getColormap(name)) return name;

  // 🔴 **未登録なら本体の LUT を取ってきて登録する。**
  // 本体の LUT は「ユーザーが LUT ダイアログで 1 度使うまで cornerstone に登録されない」ので、
  // 名前を渡しただけでは灰色のままになる（実機で 3 回踏んだ）。
  // 登録の仕方は `Viewer2D` の LUT 適用と同じにする（`graphy-lut-<名前>`・256 点）。
  try {
    const lut = await fetchLutData(name);
    const rgbPoints: number[] = [];
    for (let i = 0; i < 256; i++) {
      rgbPoints.push(i / 255, lut.r[i] / 255, lut.g[i] / 255, lut.b[i] / 255);
    }
    api.registerColormap({ ColorSpace: "RGB", Name: prefixed, RGBPoints: rgbPoints });
    return prefixed;
  } catch (e) {
    console.warn(
      `[plugin-viewport] colormap "${name}" could not be resolved; showing greyscale.`,
      e,
    );
    return null;
  }
}

let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

/**
 * 本体の共有 RenderingEngine。**新しく作らない**——複数の RenderingEngine は
 * `CLAUDE.md` 絶対ルール 1・4 が避けている構成そのものである。
 */
function sharedEngine(): RenderingEngine | null {
  return (getRenderingEngine(ENGINE_ID) as RenderingEngine | undefined) ?? null;
}

/**
 * **H31** — 値ボリュームを 2D のスタックビューポートとして貸す。
 *
 * @param el 貸してもらう DOM（プラグインのウィンドウの中の要素）
 * @param volume 表示する値ボリューム
 * @param referenceImageIds 幾何とメタデータの委譲先。**z 昇順で、ボリュームの k と 1:1**。
 *   並びが違うと「もっともらしいが別スライスの絵」になるので、呼び出し側で必ず確かめること。
 */
export async function mountValueViewport(
  el: HTMLElement,
  pluginId: string,
  volume: PluginValueVolume,
  referenceImageIds: string[],
  opts: PluginViewportOptions = {},
): Promise<PluginViewportHandle | null> {
  const engine = sharedEngine();
  if (!engine) return null;

  // 層ごとに器を作る。**渡された要素の中身は host が管理する**
  // （プラグイン側から子要素を触らない）。
  const baseEl = layerElement(el, false);
  const base = await addLayer(engine, pluginId, "vp", baseEl, volume, referenceImageIds, {
    window: opts.window,
    colormap: opts.colormap,
    sliceIndex: opts.sliceIndex,
  });

  let overlay: Layer | null = null;
  let overlayEl: HTMLDivElement | null = null;
  let syncId: string | null = null;
  let stopSliceSync: (() => void) | null = null;

  if (opts.overlay) {
    overlayEl = layerElement(el, true);
    applyOverlayStyle(overlayEl, opts.overlay.opacity ?? 0.5);
    overlay = await addLayer(
      engine,
      pluginId,
      "ov",
      overlayEl,
      { ...volume, data: opts.overlay.data },
      referenceImageIds,
      {
        window: opts.overlay.window,
        colormap: opts.overlay.colormap,
        sliceIndex: opts.sliceIndex,
      },
    );
    // カメラ（pan/zoom/rotate/flip）は本体の同期をそのまま使う。
    syncId = nextId(`plugin-fusion-sync-${pluginId}`);
    const sync = getOrCreateCameraSync(syncId);
    sync.add({ renderingEngineId: ENGINE_ID, viewportId: base.viewportId });
    sync.add({ renderingEngineId: ENGINE_ID, viewportId: overlay.viewportId });
    // スライス送りは下地だけが受ける（前景は pointer-events:none）。追従させる。
    const follow = () => {
      const at = (base.viewport.getCurrentImageIdIndex?.() ?? 0) as number;
      overlay?.viewport.setImageIdIndex?.(Math.min(overlay.imageIds.length - 1, Math.max(0, at)));
      overlay?.viewport.render();
    };
    baseEl.addEventListener(Enums.Events.STACK_NEW_IMAGE, follow);
    stopSliceSync = () => baseEl.removeEventListener(Enums.Events.STACK_NEW_IMAGE, follow);
  }

  attachTools(base.toolGroupId, base.viewportId, "2d");
  // ホイールは 2D 面だけスライス送り。1 ノッチ = 1 スライスに間引く（3D 面はホイールが
  // Zoom なので付けない。間引くと拡大縮小が粗くなる）。
  installWheelSliceGate(baseEl);
  const stopResize = observeResize(el, engine);
  base.viewport.render();
  overlay?.viewport.render();

  let destroyed = false;
  return {
    async setVolume(next: PluginValueVolume, nextOpts: PluginViewportOptions = {}) {
      if (destroyed) return;
      await base.replace(next.data, {
        window: nextOpts.window ?? opts.window,
        colormap: nextOpts.colormap ?? opts.colormap,
      });
    },
    async setOverlay(next: PluginViewportOverlay) {
      if (destroyed || !overlay) return;
      await overlay.replace(next.data, {
        window: next.window ?? opts.overlay?.window,
        colormap: next.colormap ?? opts.overlay?.colormap,
      });
      if (overlayEl && Number.isFinite(next.opacity)) {
        applyOverlayStyle(overlayEl, next.opacity as number);
      }
    },
    setOverlayOpacity(opacity: number) {
      if (destroyed || !overlayEl) return;
      applyOverlayStyle(overlayEl, opacity);
    },
    setSlice(index: number) {
      if (destroyed) return;
      base.viewport.setImageIdIndex?.(Math.min(base.imageIds.length - 1, Math.max(0, index)));
      base.viewport.render();
    },
    getSlice() {
      return destroyed ? -1 : ((base.viewport.getCurrentImageIdIndex?.() ?? 0) as number);
    },
    setWindowLevel(center: number, width: number) {
      if (destroyed) return;
      base.viewport.setProperties({ voiRange: rangeFromWindow(center, width, voiFunctionOfViewport(base.viewport)) });
      base.viewport.render();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      // 順番が大事: 同期とイベントを外し、ビューポートを外してからスタックを捨てる。
      // 逆にすると描画中のスライスがキャッシュから消えて例外になる。
      stopSliceSync?.();
      if (syncId) {
        try {
          SynchronizerManager.destroySynchronizer(syncId);
        } catch {
          /* 既に無ければ何もしない */
        }
      }
      stopResize();
      releaseTools(base.toolGroupId);
      overlay?.dispose();
      base.dispose();
      baseEl.remove();
      overlayEl?.remove();
    },
  };
}

/** 層ごとの器。前景は下地の上に重ね、操作は下地だけが受ける。 */
function layerElement(host: HTMLElement, isOverlay: boolean): HTMLDivElement {
  const div = document.createElement("div");
  div.style.position = "absolute";
  div.style.inset = "0";
  if (isOverlay) div.style.pointerEvents = "none";
  host.appendChild(div);
  return div;
}

/**
 * 前景の合成。
 *
 * 🔴 `opacity` だけでは足りず `mix-blend-mode: screen` が要る。**cornerstone の
 * ビューポートは背景（黒）を不透明に塗る**ので、素の透過だけで重ねると黒が下地を薄めて
 * 全体が濁る。`screen` なら黒は何も足さないので、前景の明るいところだけが下地に乗る
 * （フュージョンの見え方としても素直）。
 */
function applyOverlayStyle(el: HTMLElement, opacity: number): void {
  el.style.opacity = String(Math.min(1, Math.max(0, opacity)));
  el.style.mixBlendMode = "screen";
}

interface Layer {
  viewportId: string;
  toolGroupId: string;
  viewport: Any;
  readonly imageIds: string[];
  replace(
    data: Float32Array,
    o: { window?: { center: number; width: number }; colormap?: string | null },
  ): Promise<void>;
  dispose(): void;
}

/** 1 層ぶんのビューポートを立てる（下地・前景で共通）。 */
async function addLayer(
  engine: RenderingEngine,
  pluginId: string,
  kind: string,
  el: HTMLDivElement,
  volume: PluginValueVolume,
  referenceImageIds: string[],
  o: { window?: { center: number; width: number }; colormap?: string | null; sliceIndex?: number },
): Promise<Layer> {
  const created = createValueStack({
    pluginId,
    data: volume.data,
    dims: volume.dims,
    nativeIds: referenceImageIds,
    unit: volume.unit,
    window: o.window ?? null,
  });
  const viewportId = nextId(`plugin-${kind}-${pluginId}`);
  const toolGroupId = nextId(`plugin-${kind}-tg-${pluginId}`);
  engine.enableElement({
    viewportId,
    type: Enums.ViewportType.STACK,
    element: el,
    defaultOptions: { background: [0, 0, 0] as Types.Point3 },
  });
  const viewport = engine.getViewport(viewportId) as Any;
  const start = Math.min(created.imageIds.length - 1, Math.max(0, o.sliceIndex ?? 0));
  // 一様なスライスや幅 1 以下の窓では色関数が壊れ、後から範囲を変えても直らないので作り直す。
  const repair = () => {
    try {
      if (repairColorFunction(viewport)) viewport.render();
    } catch {
      /* 破棄の途中は無視 */
    }
  };
  el.addEventListener(Enums.Events.VOI_MODIFIED, repair);
  await viewport.setStack(created.imageIds, start);
  repair();
  await applyDisplay(viewport, volume.data, o);

  let token = created.token;
  let imageIds = created.imageIds;
  return {
    viewportId,
    toolGroupId,
    viewport,
    get imageIds() {
      return imageIds;
    },
    async replace(data, next) {
      const at = (viewport.getCurrentImageIdIndex?.() ?? 0) as number;
      const again = createValueStack({
        pluginId,
        data,
        dims: volume.dims,
        nativeIds: referenceImageIds,
        unit: volume.unit,
        window: next.window ?? null,
      });
      const previous = token;
      token = again.token;
      imageIds = again.imageIds;
      await viewport.setStack(again.imageIds, Math.min(again.imageIds.length - 1, at));
      await applyDisplay(viewport, data, next);
      viewport.render();
      // 差し替えた**後**に古い方を捨てる（先に捨てると描画中のスライスが消える）。
      releaseValueStack(previous);
    },
    dispose() {
      el.removeEventListener(Enums.Events.VOI_MODIFIED, repair);
      try {
        engine.disableElement(viewportId);
      } catch {
        /* 既に外れていれば何もしない */
      }
      releaseValueStack(token);
    },
  };
}

async function applyDisplay(
  viewport: Any,
  data: Float32Array,
  o: { window?: { center: number; width: number }; colormap?: string | null },
): Promise<void> {
  const win = o.window ?? autoWindow(data);
  const colormap = await resolveColormap(o.colormap);
  viewport.setProperties({
    voiRange: rangeFromWindow(win.center, win.width, voiFunctionOfViewport(viewport)),
    ...(colormap ? { colormap: { name: colormap } } : {}),
  });
}

/**
 * 🔴 **`setup3DViewport()` を共有エンジンに対して呼んではいけない。**
 *
 * あちらは `engine.setViewports([1 つだけ])` で始まる。3D ビューア画面のように
 * **専用のエンジン**を持つ側では正しいが、共有エンジンに対して呼ぶと
 * **他のビューポートが全部消える** — プラグインが直前に立てた 2D の面も、
 * **本体の 2D タイルも**。実機 1 回目で正確にこれを踏んだ（2D 3 面が黒く、MIP だけ残った）。
 *
 * そこでここでは `enableElement()` で**足す**。向き・投影・blend・slab の作法は
 * `setup3DViewport` と揃えてある（CORONAL / 平行投影 / モード別 TF は
 * `reapplyModeRendering` に委譲）。ツールは付けない——共有エンジンのツールグループを
 * 触るのは影響範囲が読めないため、まずは表示だけにする。
 */
async function mount3D(
  engine: RenderingEngine,
  el: HTMLDivElement,
  viewportId: string,
  volumeId: string,
  mode: PluginVolumeViewMode,
  preset: string | undefined,
  toolGroupId: string,
  centroid: [number, number, number] | null,
  invert: boolean,
  keepCamera: boolean,
): Promise<void> {
  const isVr = mode === "VR";
  // 立て直す前にカメラを控える。`enableElement` は同じ id なら**一度 disable してから**
  // 作り直すので、そのままでは向きが初期値へ戻る（反転のたびに回転が戻ると見比べにならない）。
  const previous = keepCamera ? getCameraSafe(engine, viewportId) : null;
  engine.enableElement({
    viewportId,
    type: isVr ? Enums.ViewportType.VOLUME_3D : Enums.ViewportType.ORTHOGRAPHIC,
    element: el,
    defaultOptions: {
      // 🔴 背景は「**中身の空白がどう出るか**」に合わせる（反転の有無だけで決めない）。
      // 詳しくは `emptyRendersWhite()`。合っていないと、外接箱の縁に沿って四隅に楔が入り、
      // **透けた画素が背景色の点々として浮く**（実機で MinIP を反転して出た）。
      background: (emptyRendersWhite(mode, invert)
        ? [1, 1, 1]
        : [0, 0, 0]) as Types.Point3,
      orientation: Enums.OrientationAxis.CORONAL,
      // 平行投影に統一（`setup3DViewport` と同じ理由。perspective は world↔canvas がずれる）。
      parallelProjection: true,
    },
  });
  const vp = engine.getViewport(viewportId) as Any;
  await vp.setVolumes([{ volumeId }]);
  reapplyModeRendering(engine, viewportId, mode as Any, "OT", preset, volumeId);
  // 🔴 反転は**モード別の転送関数を当てた後**に。先に入れると `applyModeRendering` の
  // 転送関数で上書きされて、押しても何も起きない。
  if (invert) {
    try {
      vp.setProperties({ invert: true });
    } catch (e) {
      console.warn(`[plugin-viewport] could not invert ${viewportId}`, e);
    }
  }
  vp.resetCamera?.();
  // 🔴 回転の中心を**中身の重心**へ。箱の中心のままだと、隅に固まった差分が
  // 回すたびに画面の外へ振り回される。
  if (centroid) lookAt(vp, centroid);
  // 控えたカメラを戻す（`resetCamera` / `lookAt` の後でないと打ち消される）。
  if (previous) {
    try {
      vp.setCamera?.(previous);
    } catch {
      /* 型が変わったとき等は初期カメラのままにする */
    }
  }
  attachTools(toolGroupId, viewportId, "3d");
  engine.renderViewports([viewportId]);
}

/**
 * **ボリュームの「何も無いところ」が白として出るか。**
 *
 * 🔴 ビューポートの背景（＝箱の外・透けた画素）は、これと同じ色でなければならない。
 * ずれていると、① 回したときに外接箱の縁に沿って四隅へ楔が入り、
 * ② 透けた画素が**背景色の点々**として画面に散る。
 *
 * 空白の値は投影の向きで変わる:
 * - **MIP** … 空白は値域の**下端**（`mountVolumeView` が `NaN` を最小値で埋め、閾値後の
 *   非病変部は中立値＝下端）。素で**黒**、反転で**白**。
 * - **MINIP** … 空白は値域の**上端**（最小値を拾う投影なので、埋め草は最大値）。
 *   素で**白**、反転で**黒**。**MIP とは逆になる。**
 *
 * ⚠️ 実機 3 日目に「反転すると辺のあたりに点々が残る」と報告されたのがこれ。
 * 反転だけで背景を決めていたので、**MinIP のときだけ本体と背景が逆**になっていた
 * （素の MinIP も白い箱が黒地に浮いていた——反転して初めて目に付いた）。
 */
function emptyRendersWhite(mode: PluginVolumeViewMode, invert: boolean): boolean {
  // VR は転送関数が色を決めるので、この理屈は当てはまらない。従来どおり黒（反転で白）。
  const emptyIsHigh = mode === "MINIP";
  return emptyIsHigh !== invert;
}

/** 立て直しの前後でカメラを引き継ぐための控え。失敗しても止めない。 */
function getCameraSafe(engine: RenderingEngine, viewportId: string): Any | null {
  try {
    return (engine.getViewport(viewportId) as Any)?.getCamera?.() ?? null;
  } catch {
    return null;
  }
}

const { MouseBindings } = csToolsEnums;

/**
 * 貸したビューポートにマウス操作を付ける。
 *
 * 🔴 **プラグイン専用のツールグループを作り、そのビューポートだけを入れる。**
 * 本体のツールグループへ足すと、本体のタイルの操作割り当てまで変わってしまう。
 * `setup3DViewport` を共有エンジンに対して呼んで他の面を消した件と同じ性質の事故になる。
 *
 * ⚠️ 前回 `setup3DViewport` を使うのをやめたとき、ここまで一緒に落としてしまい
 * **3D が回せなくなった**（実機で指摘を受けた）。表示だけ移して操作を忘れない。
 */
function attachTools(toolGroupId: string, viewportId: string, kind: "2d" | "3d"): void {
  try {
    if (ToolGroupManager.getToolGroup(toolGroupId)) {
      ToolGroupManager.destroyToolGroup(toolGroupId);
    }
    const tg = ToolGroupManager.createToolGroup(toolGroupId);
    if (!tg) return;
    tg.addTool(PanTool.toolName);
    tg.addTool(ZoomTool.toolName);
    tg.addTool(WindowLevelTool.toolName);
    if (kind === "3d") tg.addTool(TrackballRotateTool.toolName);
    else tg.addTool(StackScrollTool.toolName);
    tg.addViewport(viewportId, ENGINE_ID);

    // 割り当ては本体の 3D ビューアと揃える: 左=回転（2D はスライス送り）/ 中=Pan /
    // ホイール=Zoom（2D はスライス送り）/ 右=W/L。
    tg.setToolActive(kind === "3d" ? TrackballRotateTool.toolName : StackScrollTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Primary }],
    });
    tg.setToolActive(PanTool.toolName, { bindings: [{ mouseButton: MouseBindings.Auxiliary }] });
    tg.setToolActive(
      kind === "3d" ? ZoomTool.toolName : StackScrollTool.toolName,
      { bindings: [{ mouseButton: MouseBindings.Wheel }] },
    );
    tg.setToolActive(WindowLevelTool.toolName, {
      bindings: [{ mouseButton: MouseBindings.Secondary }],
    });
  } catch (e) {
    // 操作が付かなくても表示は続ける（**黙って落とさず**理由は残す）。
    console.warn(`[plugin-viewport] could not attach tools to ${viewportId}`, e);
  }
}

/**
 * 要素の大きさが変わったら**アスペクト比を作り直す**。
 *
 * 🔴 これが無いと、プラグインのウィンドウをリサイズしたときに canvas だけが引き伸ばされ、
 * **画像の縦横比が崩れる**（実機で指摘を受けた）。cornerstone は要素の変化を自分では見ない。
 *
 * ⚠️ 共有エンジンなので `engine.resize()` を直に叩かない。本体の `scheduleEngineResize()` は
 * rAF で 1 回に束ね、**resize の前に全ビューポートの相対 zoom を退避して復元する**。
 * 直に叩くと本体のタイルの表示倍率が resize のたびにずれる（`Viewer2D.tsx` の長い注記）。
 */
function observeResize(el: HTMLElement, engine: RenderingEngine): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const observer = new ResizeObserver(() => scheduleEngineResize(engine));
  observer.observe(el);
  return () => observer.disconnect();
}

/**
 * 値が入っているところの重心（患者 LPS mm）。**回転の中心**に使う。
 *
 * 🔴 ボリュームの箱の中心ではない。閾値後の差分は視野の隅に固まっていることが普通で、
 * 箱の中心を回転中心にすると**見たいものが画面の外へ振り回される**（実機で指摘を受けた）。
 */
function contentCentroid(
  data: Float32Array,
  dims: [number, number, number],
  indexToWorld: number[],
  background: number,
): [number, number, number] | null {
  const [nx, ny] = dims;
  const nxy = nx * ny;
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let n = 0;
  for (let i = 0; i < data.length; i++) {
    if (data[i] === background) continue;
    const k = (i / nxy) | 0;
    const rem = i - k * nxy;
    const j = (rem / nx) | 0;
    sx += rem - j * nx;
    sy += j;
    sz += k;
    n++;
  }
  if (n === 0) return null;
  const i0 = sx / n;
  const j0 = sy / n;
  const k0 = sz / n;
  const m = indexToWorld;
  return [
    m[0] * i0 + m[1] * j0 + m[2] * k0 + m[3],
    m[4] * i0 + m[5] * j0 + m[6] * k0 + m[7],
    m[8] * i0 + m[9] * j0 + m[10] * k0 + m[11],
  ];
}

/**
 * カメラの注視点を動かす。**視線の向きと距離は保つ**（位置も同じだけずらす）。
 * 注視点だけ動かすと向きが変わってしまう。
 */
function lookAt(vp: Any, target: [number, number, number]): void {
  try {
    const cam = vp.getCamera();
    if (!cam?.focalPoint || !cam?.position) return;
    const d = [
      target[0] - cam.focalPoint[0],
      target[1] - cam.focalPoint[1],
      target[2] - cam.focalPoint[2],
    ];
    vp.setCamera({
      focalPoint: target,
      position: [cam.position[0] + d[0], cam.position[1] + d[1], cam.position[2] + d[2]],
    });
  } catch {
    /* カメラが未初期化なら何もしない */
  }
}

function releaseTools(toolGroupId: string): void {
  try {
    if (ToolGroupManager.getToolGroup(toolGroupId)) {
      ToolGroupManager.destroyToolGroup(toolGroupId);
    }
  } catch {
    /* 既に無ければ何もしない */
  }
}

/**
 * **H32** — 値ボリュームを 3D（MIP / MINIP / VR）で貸す。
 *
 * 🔴 **`NaN` は投影の前に潰す。** MIP はレイに沿った最大値なので、`NaN` が 1 つでも混じると
 * GPU 側の比較が未定義になり、**画面全体が壊れる**か「最大値が NaN の面」になる。
 * ここでは `background`（既定は有限値の最小）で埋める——最小で埋めれば MIP で勝つことはなく、
 * MINIP では逆に負けないよう最大で埋める。**どちらも「無い」を「勝たせない」ための選択**である。
 */
export async function mountVolumeView(
  el: HTMLElement,
  pluginId: string,
  volume: PluginValueVolume,
  opts: {
    mode?: PluginVolumeViewMode;
    background?: number;
    preset?: string;
    invert?: boolean;
  } = {},
): Promise<PluginVolumeViewHandle | null> {
  const engine = sharedEngine();
  if (!engine) return null;
  const geom = geomFromIndexToWorld(volume.dims, volume.indexToWorld);
  if (!geom) return null;

  let mode: PluginVolumeViewMode = opts.mode ?? "MIP";
  let inverted = opts.invert === true;

  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < volume.data.length; i++) {
    const v = volume.data[i];
    if (!Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 0;
  }
  const fill = Number.isFinite(opts.background as number)
    ? (opts.background as number)
    : mode === "MINIP"
      ? max
      : min;
  const scalarData = new Float32Array(volume.data.length);
  for (let i = 0; i < volume.data.length; i++) {
    const v = volume.data[i];
    scalarData[i] = Number.isFinite(v) ? v : fill;
  }

  const volumeId = nextId(`pluginVolume:${pluginId}`);
  const voi = dataRange(min, max);
  const viewportId = nextId(`plugin-3d-${pluginId}`);
  const toolGroupId = nextId(`plugin-3d-tg-${pluginId}`);

  (volumeLoader.createLocalVolume as Any)(volumeId, {
    metadata: {
      BitsAllocated: 32,
      BitsStored: 32,
      SamplesPerPixel: 1,
      HighBit: 31,
      PhotometricInterpretation: "MONOCHROME2",
      PixelRepresentation: 1,
      Modality: "OT",
      ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
      PixelSpacing: [geom.spacing[1], geom.spacing[0]],
      Columns: geom.dims[0],
      Rows: geom.dims[1],
      // 値の幅が 1 以下でも潰さない（LINEAR_EXACT の範囲は中心 ± 幅/2）。
      voiLut: [{ windowCenter: (voi.upper + voi.lower) / 2, windowWidth: voi.upper - voi.lower, voiLUTFunction: "LINEAR_EXACT" }],
    },
    dimensions: geom.dims,
    spacing: geom.spacing,
    origin: geom.origin,
    direction: transposeDirection(geom.direction), // Cornerstone は先頭 3 つが i 軸
    scalarData,
  });

  const centroid = contentCentroid(scalarData, volume.dims, volume.indexToWorld, fill);
  await mount3D(
    engine,
    el as HTMLDivElement,
    viewportId,
    volumeId,
    mode,
    opts.preset,
    toolGroupId,
    centroid,
    inverted,
    false,
  );
  const stopResize = observeResize(el, engine);

  let destroyed = false;
  return {
    async setMode(next: PluginVolumeViewMode) {
      if (destroyed) return;
      // VR と MIP/MINIP はビューポートの型が違う。型をまたぐときにカメラを持ち越すと
      // 意味の違う値を入れることになるので、そのときだけ初期カメラへ戻す。
      const sameKind = (mode === "VR") === (next === "VR");
      mode = next;
      await mount3D(
        engine,
        el as HTMLDivElement,
        viewportId,
        volumeId,
        mode,
        opts.preset,
        toolGroupId,
        centroid,
        inverted,
        sameKind,
      );
    },
    async setInvert(next: boolean) {
      if (destroyed || inverted === next) return;
      inverted = next;
      // 背景色は `enableElement` の時にしか決められないので、立て直す。
      // 中身（ボリューム）はキャッシュに載ったままなので読み直しは起きない。
      await mount3D(
        engine,
        el as HTMLDivElement,
        viewportId,
        volumeId,
        mode,
        opts.preset,
        toolGroupId,
        centroid,
        inverted,
        true,
      );
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopResize();
      releaseTools(toolGroupId);
      try {
        engine.disableElement(viewportId);
      } catch {
        /* 既に外れていれば何もしない */
      }
      removeVolumeSafe(volumeId);
    },
  };
}

/** 診断用。メタデータが引けるかを見るだけ（プラグインからは使わない）。 */
export function hasImageMetadata(imageId: string): boolean {
  return Boolean(metaData.get("imagePlaneModule", imageId));
}
