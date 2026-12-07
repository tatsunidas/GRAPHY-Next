/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 図形 ROI（円・楕円・矩形・閉じた輪郭）の塗りつぶし。
 *
 * 上流は注釈の塗りの不透明度を常に 0 で返し、円・楕円・矩形は塗りを描画に渡さないので、注釈ごとのスタイルに
 * `fillOpacity` を書いても何も塗られない。そこで、上流が描き終えるたび（`ANNOTATION_RENDERED`）に、塗る指定のある
 * ROI の SVG の図形へ塗りを付け直す（上流は描くたびに属性を戻すので、指定を外せば次の描画で透明に戻る）。
 * ⚠ 上流の内部（SVG ノードの控え `state.svgNodeCache` とキーの形 `<uid>::<図形>::<番号>`）に依存する。
 */
import { annotation as csAnnotation, Enums as csToolsEnums, state as csToolsState } from "@cornerstonejs/tools";

/** 塗る対象の図形の種類（ハンドル・文字・引き出し線は塗らない）。 */
const SHAPES = new Set(["circle", "ellipse", "rect", "path"]);

/** SVG ノードの控えのキーから、塗る図形ならその注釈の uid を返す。 */
export function fillTargetUid(cacheKey: string): string | null {
  const [uid, type, node] = cacheKey.split("::");
  if (!uid || !SHAPES.has(type ?? "") || node?.endsWith("-center")) return null;
  return uid;
}

export function roiFillOpacity(uid: string): number {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = Number((csAnnotation.config.style as any).getAnnotationToolStyles?.(uid)?.fillOpacity ?? 0);
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch {
    return 0;
  }
}

function paint(): void {
  const cache = (csToolsState as unknown as { svgNodeCache?: Record<string, Record<string, { domRef?: Element }>> }).svgNodeCache ?? {};
  for (const nodes of Object.values(cache)) {
    for (const [key, entry] of Object.entries(nodes)) {
      const uid = fillTargetUid(key);
      const el = entry.domRef;
      if (!uid || !el) continue;
      const opacity = roiFillOpacity(uid);
      if (opacity <= 0) continue;
      el.setAttribute("fill", el.getAttribute("stroke") ?? "currentColor");
      el.setAttribute("fill-opacity", String(opacity));
    }
  }
}

let installed = false;
/** 描画完了のたびに塗りを付け直す（1 回だけ登録）。イベントは各タイルの要素に出てバブルしないので、捕捉段階で受ける。 */
export function installRoiFill(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener(csToolsEnums.Events.ANNOTATION_RENDERED, paint, true);
}
