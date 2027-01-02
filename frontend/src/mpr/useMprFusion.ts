/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D ビューアで重ねているシリーズを、MPR・Slicer の断面にも出すための状態。
 * ほかの窓へ一定の間隔で聞き、前景はこの窓で読む。値はモダリティ値で持ち、SUV は描く直前に 1 回だけ掛ける。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { imageLoader, metaData } from "@cornerstonejs/core";
import { fetchSeriesLayout } from "../api";
import { buildLayoutFromDto } from "../viewer/seriesLayout";
import type { ViewerMode } from "../viewer/imageId";
import { buildFgSkeleton, fusionTransform } from "../viewer/fusionGeometry";
import { fusionDefaultWindow, type FusionSlice } from "../viewer/fusionEngine";
import { fusionSignature, requestSharedFusion, type FusionReply, type SharedFusion } from "../viewer/fusionShare";
import { prepareSectionVolume, sampleForegroundSection, type SectionFusion, type SectionVolume } from "../viewer/mprFusionLayer";
import { getModalityCalibration } from "../viewer/pixelCalibration";
import { quantityOfImage } from "../viewer/pixelQuantitySource";
import { registrationToTransform } from "../viewer/regResult";
import { isZeroAdjust } from "../viewer/regTransform";
import { volumeSourcesOf } from "../viewer/volumeSources";
import { getAppliedVolumeMaxMb } from "../viewer/volumeMemory";
import { log } from "../log";

const POLL_MS = 700;
/** この回数続けて返事の無い窓の重ね合わせは消す（窓を閉じた）。 */
const MISSES = 3;

export type FusionProblem = "no-geometry" | "no-spacing" | "color" | "too-large" | "load";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = any;

export interface Foreground {
  source: SectionVolume;
  /** DICOM の単位（不明は空）。 */
  unit: string;
  frameOfReferenceUid: string;
  sampleImageId: string;
}

export class ForegroundError extends Error {
  constructor(public readonly problem: FusionProblem) {
    super(problem);
  }
}

/** 前景の全スライスを読み、患者座標で引ける形にする。 */
export async function loadForeground(shared: SharedFusion, mode: ViewerMode): Promise<Foreground> {
  const dto = await fetchSeriesLayout(shared.fgStudyUid, shared.fgSeriesUid);
  const layout = buildLayoutFromDto(dto, mode, shared.fgStudyUid, shared.fgSeriesUid);
  const skeleton = buildFgSkeleton(dto, shared.spacing);
  if (!layout || !skeleton) throw new ForegroundError("no-geometry");
  if (!dto.pixelSpacingCol && !shared.spacing?.col) throw new ForegroundError("no-spacing");
  const stack = layout.zStack(Math.min(Math.max(0, shared.c), layout.nC - 1), Math.min(Math.max(0, shared.t), layout.nT - 1));
  const entries = [...skeleton.zSpatialByZ.entries()].filter(([z]) => !!stack[z]);
  if (!entries.length) throw new ForegroundError("no-geometry");
  // 2 バイトの画素で持つ大きさの見込み
  const limit = getAppliedVolumeMaxMb() * 1024 * 1024;
  if (entries.length * skeleton.cols * skeleton.rows * 2 > limit) throw new ForegroundError("too-large");

  const slices: FusionSlice[] = new Array(entries.length);
  let next = 0, bytes = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let i = next++; i < entries.length; i = next++) {
      const [z, ipp] = entries[i];
      const image = (await imageLoader.loadAndCacheImage(stack[z])) as AnyObj;
      const pixels = image.getPixelData();
      if (image.color || pixels.length !== skeleton.cols * skeleton.rows) throw new ForegroundError("color");
      bytes += pixels.byteLength ?? 0;
      if (bytes > limit) throw new ForegroundError("too-large");
      // SUV は掛けない（描く直前に 1 回だけ掛ける）
      const cal = getModalityCalibration(image, stack[z], { suv: false });
      slices[i] = { ipp, pixels, slope: cal.scale, intercept: cal.offset };
    }
  }));
  const sampleImageId = stack[entries[0][0]];
  const source = prepareSectionVolume({
    iop: skeleton.iop,
    pixelSpacingCol: skeleton.pixelSpacingCol,
    pixelSpacingRow: skeleton.pixelSpacingRow,
    cols: skeleton.cols,
    rows: skeleton.rows,
    slices,
  })!;
  const plane = metaData.get("imagePlaneModule", sampleImageId) as AnyObj;
  return {
    source,
    unit: quantityOfImage(sampleImageId).unit,
    frameOfReferenceUid: String(plane?.frameOfReferenceUID ?? ""),
    sampleImageId,
  };
}

/** 位置が合っていると言えないとき true（座標系 UID が違う／無いのに、位置合わせが無い）。 */
export function positionsUnconfirmed(bgFrames: readonly string[], fgFrame: string, shared: SharedFusion): boolean {
  if (shared.registration || !isZeroAdjust(shared.adjust)) return false;
  return !fgFrame || bgFrames.length === 0 || bgFrames.some((f) => f !== fgFrame);
}

/** 受け取った内容と読んだ前景から、断面に当てるものを作る。 */
export function sectionFusionOf(shared: SharedFusion, fg: Foreground): SectionFusion {
  const skeleton = {
    iop: fg.source.volume.iop,
    pixelSpacingCol: fg.source.volume.pixelSpacingCol,
    pixelSpacingRow: fg.source.volume.pixelSpacingRow,
    cols: fg.source.volume.cols,
    rows: fg.source.volume.rows,
    zSpatialByZ: new Map(fg.source.volume.slices.map((s, i) => [i, s.ipp])),
  };
  const scale = shared.suv?.scale ?? 1;
  let window = shared.window;
  if (!window) {
    // 2D がまだ描いていない: 前景の中央の面で、2D と同じ規則の窓を決める
    const mid = fg.source.volume.slices[fg.source.volume.slices.length >> 1];
    const values = new Float32Array(mid.pixels.length);
    for (let i = 0; i < values.length; i++) values[i] = (mid.pixels[i] * mid.slope + mid.intercept) * scale;
    window = fusionDefaultWindow(metaData.get("voiLutModule", fg.sampleImageId) ?? {}, shared.suv ?? undefined, values);
  }
  return {
    source: fg.source,
    xf: fusionTransform(skeleton, shared.adjust, registrationToTransform(shared.registration)),
    scale,
    window,
    lut: shared.lut,
    tone: shared.tone,
    opacity: shared.opacity,
    blend: shared.blend,
  };
}

interface Held {
  reply: FusionReply & { fusion: SharedFusion };
  misses: number;
}

/** 返事を取り込み、いま使う内容（無ければ null）を返す。 */
export function mergeFusionReplies(held: Map<string, Held>, replies: readonly FusionReply[]): SharedFusion | null {
  const heard = new Set<string>();
  for (const r of replies) {
    heard.add(r.windowId);
    const cur = held.get(r.windowId);
    if (!r.signature) held.delete(r.windowId);
    else if (r.fusion) held.set(r.windowId, { reply: { ...r, fusion: r.fusion }, misses: 0 });
    else if (cur && cur.reply.signature === r.signature) cur.misses = 0;
  }
  for (const [id, h] of held) if (!heard.has(id) && ++h.misses >= MISSES) held.delete(id);
  let best: Held | null = null;
  for (const h of held.values()) if (!best || h.reply.changedAt > best.reply.changedAt) best = h;
  return best?.reply.fusion ?? null;
}

export interface FusionSections {
  /** いま描くもの（隠している・読めないときは null）。 */
  content: SectionFusion | null;
  /** ［表示］と関係なく、読めている前景（前景だけを見る表示用）。 */
  loaded: SectionFusion | null;
  /** 値と位置が変わると変わる印（色・濃さ・窓では変わらない）。 */
  geometryKey: string;
  /** 2D で重ねている内容（無ければ null）。 */
  shared: SharedFusion | null;
  unit: string;
  loading: boolean;
  problem: FusionProblem | null;
  unconfirmed: boolean;
  shown: boolean;
  toggle(): void;
  /** 患者座標の点の前景の値（表示の単位）。 */
  valueAt(world: ArrayLike<number>): number;
}

/** 背景のボリュームの元画像から、シリーズと座標系の UID を読む。 */
async function backgroundOf(volumeId: string): Promise<{ series: string[]; frames: string[] }> {
  const ids = volumeSourcesOf(volumeId) ?? [];
  await Promise.all(ids.filter((id) => !metaData.get("imagePlaneModule", id)).map((id) => imageLoader.loadAndCacheImage(id).catch(() => null)));
  const series = new Set<string>(), frames = new Set<string>();
  for (const id of ids) {
    const s = (metaData.get("generalSeriesModule", id) as AnyObj)?.seriesInstanceUID;
    if (s) series.add(String(s));
    frames.add(String((metaData.get("imagePlaneModule", id) as AnyObj)?.frameOfReferenceUID ?? ""));
  }
  return { series: [...series], frames: [...frames] };
}

export function useMprFusion(volumeId: string | null, mode: ViewerMode): FusionSections {
  const [shown, setShown] = useState(true);
  const [shared, setShared] = useState<SharedFusion | null>(null);
  const [fg, setFg] = useState<{ key: string; value: Foreground | null; problem: FusionProblem | null } | null>(null);
  const [bgFrames, setBgFrames] = useState<string[]>([]);
  const [content, setContent] = useState<{ fusion: SectionFusion; geometryKey: string } | null>(null);
  const held = useRef(new Map<string, Held>());

  useEffect(() => {
    held.current = new Map();
    setShared(null);
    if (!volumeId) return;
    let stopped = false;
    let timer = 0;
    let bg: Awaited<ReturnType<typeof backgroundOf>> | null = null;
    const poll = async () => {
      try {
        if (!bg) {
          bg = await backgroundOf(volumeId);
          if (!stopped) setBgFrames(bg.frames);
        }
        const have = Object.fromEntries([...held.current].map(([id, h]) => [id, h.reply.signature]));
        const replies = await requestSharedFusion(bg.series, have);
        if (!stopped) setShared(mergeFusionReplies(held.current, replies));
      } catch (e) {
        log.warn("fusion sharing failed", e);
      }
      if (!stopped) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [volumeId]);

  // 前景は、シリーズ・時相・手入力の間隔が変わったときだけ読み直す。
  const key = shared ? JSON.stringify([shared.fgStudyUid, shared.fgSeriesUid, shared.c, shared.t, shared.spacing]) : "";
  const sharedRef = useRef(shared);
  sharedRef.current = shared;
  useEffect(() => {
    const s = sharedRef.current;
    if (!key || !s) {
      setFg(null);
      return;
    }
    let stopped = false;
    loadForeground(s, mode)
      .then((value) => !stopped && setFg({ key, value, problem: null }))
      .catch((e) => {
        log.warn("fusion foreground", e);
        if (!stopped) setFg({ key, value: null, problem: e instanceof ForegroundError ? e.problem : "load" });
      });
    return () => {
      stopped = true;
    };
  }, [key, mode]);

  const loaded = fg && fg.key === key ? fg : null;
  useEffect(() => {
    setContent(shared && loaded?.value ? {
      fusion: sectionFusionOf(shared, loaded.value),
      geometryKey: key + fusionSignature({ ...shared, label: "", lut: null, opacity: 0, blend: "normal", window: null, tone: null }),
    } : null);
  }, [shared, loaded, key]);

  const toggle = useCallback(() => setShown((v) => !v), []);
  const contentRef = useRef(content?.fusion ?? null);
  contentRef.current = content?.fusion ?? null;
  const valueAt = useCallback((world: ArrayLike<number>) => {
    const f = contentRef.current;
    if (!f) return NaN;
    const section = { origin: [world[0], world[1], world[2]] as [number, number, number], du: [0, 0, 0] as [number, number, number], dv: [0, 0, 0] as [number, number, number] };
    return sampleForegroundSection(f.source, section, 1, 1, f.xf, f.scale)[0];
  }, []);

  return {
    content: shown ? content?.fusion ?? null : null,
    loaded: content?.fusion ?? null,
    geometryKey: content?.geometryKey ?? "",
    shared,
    unit: shared?.suv?.unit ?? loaded?.value?.unit ?? "",
    loading: !!shared && !loaded,
    problem: loaded?.problem ?? null,
    unconfirmed: !!shared && !!loaded?.value && positionsUnconfirmed(bgFrames, loaded.value.frameOfReferenceUid, shared),
    shown,
    toggle,
    valueAt,
  };
}
