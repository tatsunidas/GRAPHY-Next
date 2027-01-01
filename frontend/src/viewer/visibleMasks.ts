/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * この窓のビューアに表示している塗りを、ほかの窓（MPR・Slicer）へ渡す形にする（読むだけ）。
 * 「表示している」は、塗りの参照元の画像を出しているタイルがあり、そのタイルで塗りと番号が表示になっていること。
 */
import { cache, eventTarget, getRenderingEngines } from "@cornerstonejs/core";
import { segmentation as csSeg, Enums as csToolsEnums } from "@cornerstonejs/tools";
import { frameNumberOfImageId } from "./imageId";
import { segmentRoiLabel } from "./maskBridgeCore";
import { phasePlaneSets, phaseStacksOfMask } from "./maskPhases";
import { cropLabels, type LabelPlane, type SharedMask, type SharedSegment } from "./mprMaskGeometry";
import { getRoiMaskMeta } from "./roiMaskStore";
import { sopOfImageId } from "./sopOfImageId";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

/** 元画像を突き合わせる鍵（SOP とフレーム番号）。 */
export function imageKey(imageId: string): string | null {
  const sop = sopOfImageId(imageId);
  return sop ? `${sop}#${frameNumberOfImageId(imageId) ?? 1}` : null;
}

/** 受け渡す塗りの合計の上限（バイト）。超えるときは渡さず、理由を出す。 */
export const MAX_SHARED_BYTES = 256 * 1024 * 1024;

const revisions = new Map<string, number>();
let watching = false;

/** 塗りの中身が変わった回数を数える（変わっていなければ、画素を送り直さない）。 */
export function watchMaskRevisions(): void {
  if (watching) return;
  watching = true;
  const events = csToolsEnums?.Events as AnyObj;
  for (const name of [events?.SEGMENTATION_DATA_MODIFIED, events?.SEGMENTATION_MODIFIED]) {
    if (!name) continue;
    eventTarget.addEventListener(name, ((e: AnyObj) => {
      const id = e?.detail?.segmentationId as string | undefined;
      if (id) revisions.set(id, (revisions.get(id) ?? 0) + 1);
    }) as EventListener);
  }
}

function viewportById(id: string): AnyObj | undefined {
  for (const engine of getRenderingEngines() ?? []) {
    const vp = (engine as AnyObj).getViewport?.(id);
    if (vp) return vp;
  }
  return undefined;
}

interface Found {
  segmentationId: string;
  viewportId: string;
  sets: Array<{ labelmapIds: ReadonlyArray<string>; keys: string[][] }>;
}

function findVisible(wanted: ReadonlySet<string>): Found[] {
  const out: Found[] = [];
  let all: AnyObj[] = [];
  try {
    all = ((csSeg.state as AnyObj).getSegmentations?.() ?? []) as AnyObj[];
  } catch {
    return out;
  }
  const type = csToolsEnums.SegmentationRepresentations.Labelmap;
  for (const s of all) {
    const segmentationId = String(s.segmentationId);
    const current = s.representationData?.Labelmap?.imageIds as string[] | undefined;
    if (!current?.length) continue;
    const stacks = phaseStacksOfMask(segmentationId);
    const raw = phasePlaneSets(segmentationId) ?? [{ labelmapIds: current, sourceIds: undefined }];
    const shared = !!stacks && (getRoiMaskMeta(segmentationId)?.phase ?? "shared") === "shared";
    const sets = raw.map((set) => {
      const keys = set.labelmapIds.map((lm, z) => {
        const source = set.sourceIds?.[z] ?? ((cache.getImage(lm) as AnyObj)?.referencedImageId as string | undefined);
        const ids = shared ? stacks!.map((st) => st[z]) : source ? [source] : [];
        return ids.map((id) => imageKey(id)).filter((k): k is string => !!k && wanted.has(k));
      });
      return { labelmapIds: set.labelmapIds, keys };
    });
    if (!sets.some((set) => set.keys.some((k) => k.length))) continue;

    // 参照元（どの時相でも）を出していて、塗りが表示になっているタイル
    const sources = new Set<string>();
    for (const ids of stacks ?? []) for (const id of ids) sources.add(imageKey(id) ?? "");
    for (const set of raw) {
      set.labelmapIds.forEach((lm, z) => {
        const id = set.sourceIds?.[z] ?? ((cache.getImage(lm) as AnyObj)?.referencedImageId as string | undefined);
        if (id) sources.add(imageKey(id) ?? "");
      });
    }
    const viewportIds = ((csSeg.state as AnyObj).getViewportIdsWithSegmentation?.(segmentationId) ?? []) as string[];
    const viewportId = viewportIds.find((vpId) => {
      try {
        const shown = (viewportById(vpId)?.getImageIds?.() ?? []) as string[];
        if (!shown.some((id) => sources.has(imageKey(id) ?? "-"))) return false;
        return (csSeg.config.visibility as AnyObj).getSegmentationRepresentationVisibility(vpId, { segmentationId, type }) !== false;
      } catch {
        return false;
      }
    });
    if (viewportId) out.push({ segmentationId, viewportId, sets });
  }
  return out;
}

function styleOf(f: Found, value: number): { visible: boolean; color: [number, number, number] } {
  const spec = { segmentationId: f.segmentationId, type: csToolsEnums.SegmentationRepresentations.Labelmap };
  let visible = true;
  let color: [number, number, number] = [255, 255, 255];
  try {
    visible = (csSeg.config.visibility as AnyObj).getSegmentIndexVisibility(f.viewportId, spec, value) !== false;
    const c = (csSeg.config.color as AnyObj).getSegmentIndexColor(f.viewportId, f.segmentationId, value) as number[] | undefined;
    if (c && c.length >= 3) color = [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])];
  } catch {
    /* 引けなければ白 */
  }
  return { visible, color };
}

/**
 * 表示中の塗りの印（画素は読まない）と、画素を読んで組み立てる関数。印が同じなら中身も同じ。
 * `wanted` は受け手の断面の元画像の鍵。
 */
export function visibleMasks(wanted: ReadonlySet<string>): { signature: string; build(): { masks: SharedMask[]; tooLarge: boolean } } {
  const found = findVisible(wanted);
  const parts = found.map((f) => {
    const meta = getRoiMaskMeta(f.segmentationId);
    const numbers = meta?.segments?.length ? meta.segments : [1];
    return JSON.stringify([
      f.segmentationId,
      revisions.get(f.segmentationId) ?? 0,
      numbers.map((n) => [n, styleOf(f, n), segmentRoiLabel(meta, n, numbers.length === 1)]),
      f.sets.map((s) => [s.labelmapIds.length, s.labelmapIds[0], s.keys.reduce((n, k) => n + k.length, 0)]),
    ]);
  });
  return {
    signature: parts.join("\n"),
    build() {
      let bytes = 0;
      const masks: SharedMask[] = [];
      for (const f of found) {
        const meta = getRoiMaskMeta(f.segmentationId);
        const single = (meta?.segments?.length ?? 1) === 1;
        const styles = new Map<number, ReturnType<typeof styleOf>>();
        const style = (v: number) => {
          let s = styles.get(v);
          if (!s) styles.set(v, (s = styleOf(f, v)));
          return s;
        };
        const drawn = new Set<number>();
        const planes: LabelPlane[] = [];
        for (const set of f.sets) {
          for (let z = 0; z < set.labelmapIds.length; z++) {
            if (!set.keys[z].length) continue;
            const image = cache.getImage(set.labelmapIds[z]) as AnyObj;
            const vm = image?.voxelManager;
            const rows = Number(image?.rows), cols = Number(image?.columns);
            if (!vm || !rows || !cols) continue;
            const data = vm.getScalarData() as ArrayLike<number>;
            const crop = cropLabels(data, cols, rows, (v) => style(v).visible);
            if (!crop) continue;
            bytes += crop.data.byteLength;
            if (bytes > MAX_SHARED_BYTES) return { masks: [], tooLarge: true };
            for (const v of crop.data) if (v) drawn.add(v);
            planes.push({ ...crop, rows, cols, keys: set.keys[z] });
          }
        }
        if (!planes.length) continue;
        const segments: SharedSegment[] = [...drawn].sort((a, b) => a - b).map((value) => ({
          value,
          color: style(value).color,
          label: segmentRoiLabel(meta, value, single),
        }));
        masks.push({ id: meta?.persistUid ?? "", segments, planes });
      }
      return { masks, tooLarge: false };
    },
  };
}
