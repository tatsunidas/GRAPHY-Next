/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 2D タイルの断面の向き切替（`reformat.ts`）を `SeriesViewer` へ差し込むフック。
 *
 * 要求された向き（`orientation`）と、実際に表示している向きは別物: ボリュームの構築は時間がかかるので、
 * 構築が済むまでは原画像を出し続け、済んだら断面へ差し替える（`shown`）。
 * 構築に失敗したら `onFailure` で呼び出し側が原画像へ戻す（黙って空の断面を出さない）。
 */
import { imageLoader, metaData } from "@cornerstonejs/core";
import { useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import type { SeriesLayoutDto } from "../api";
import { ensureCornerstoneInitialized } from "./cornerstoneSetup";
import { registerSegGeometryFromLayout } from "./segMetadata";
import {
  makeReformatGeom,
  purgeReformatSession,
  reformatAvailability,
  reformatImageId,
  registerReformatSession,
  type ReformatAvailability,
  type ReformatGeom,
  type ReformatOrientation,
} from "./reformat";
import {
  acquireReformatVolume,
  releaseReformatVolume,
  reformatVolumeKey,
  type ReformatBuildFailure,
} from "./reformatVolume";
import type { SeriesLayout } from "./seriesLayout";
import type { SeriesDisplay } from "./seriesRenderable";

export interface UseReformatTileArgs {
  /** 要求された向き。 */
  orientation: ReformatOrientation;
  seriesUid: string;
  mode: "standalone" | "web";
  display: SeriesDisplay;
  layout: SeriesLayout;
  cc: number;
  tc: number;
  /** 現在の (c, t) の native スタック（ブランクを含む）。 */
  zStack: string[];
  /** `zStack` の内容が変わったか（配列は毎回新しいので鍵で渡す）。 */
  zStackKey: string;
  /** 排他: ThickSlab が実際に効いている・Grid 表示・オーバーレイ（Fusion・フィルタ層・プラグイン）がある。 */
  thickSlab: boolean;
  grid: boolean;
  overlay: boolean;
  concat: boolean;
  range: boolean;
  virtualLayout: boolean;
  /** 構築時のメモリ予測に使うレイアウト DTO（無ければ予測せず、読み込み後の二段目だけで守る）。 */
  getLayoutDto: () => SeriesLayoutDto | null;
  /** 利用者の操作か（true なら予算超過で確認を出す。AI 経由は false＝確認を出せないので超過は拒否）。 */
  interactiveRef: MutableRefObject<boolean>;
  t18n: (key: string, params?: Record<string, string>) => string;
  /** 構築に失敗した（原画像へ戻すのは呼び出し側）。取り消し（cancelled）は呼ばない。 */
  onFailure: (reason: ReformatBuildFailure) => void;
}

export interface UseReformatTile {
  availability: ReformatAvailability;
  /** 構築中（原画像を出したまま）。 */
  loading: boolean;
  /** 断面を表示してよい状態（ボリュームと面の幾何が揃っている）。 */
  shown: boolean;
  geom: ReformatGeom | null;
  /** 断面の imageId（k 昇順）。`shown` のときだけ。 */
  imageIds: string[] | null;
  /** 断面の名前に使う、世代つきの鍵（表示状態を引き継がない判定に使う）。 */
  shownKey: string;
}

interface Built {
  key: string;
  vol: import("./reslice").ResliceVolume;
  serial: number;
  metaSourceId: string;
}

export function useReformatTile(a: UseReformatTileArgs): UseReformatTile {
  const { orientation, seriesUid, cc, tc, layout, zStackKey } = a;

  // 実画像のある native imageId（ブランクを除く）。
  const realIds = useMemo(
    () => a.zStack.filter((_id, z) => layout.hasImage?.(cc, tc, z) !== false),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layout, cc, tc, zStackKey],
  );
  const blankCount = a.zStack.length - realIds.length;
  const firstReal = realIds[0] ?? null;

  // 画素の形式（モダリティ・光度表現）は、画像を 1 枚読んでからでないと分からない。未取得は null＝無効。
  const [fmt, setFmt] = useState<{ modality: string | null; photometric: string | null; hasGeometry: boolean | null }>({ modality: null, photometric: null, hasGeometry: null });
  useEffect(() => {
    setFmt({ modality: null, photometric: null, hasGeometry: null });
    // 画像として表示しない系列（動画など）は読まない（画像として読むと、未捕捉の拒否が出る）。
    if (!firstReal || a.display !== "image") return;
    let cancelled = false;
    void (async () => {
      try {
        // ローダの登録（wadouri など）が済む前に読み込むと失敗し、形式が「不明」のまま無効になる。
        await ensureCornerstoneInitialized();
        await imageLoader.loadAndCacheImage(firstReal);
      } catch {
        /* 読めなければ不明のまま（無効） */
      }
      if (cancelled) return;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const gsm: any = metaData.get("generalSeriesModule", firstReal) ?? {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pix: any = metaData.get("imagePixelModule", firstReal) ?? {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pl: any = metaData.get("imagePlaneModule", firstReal) ?? {};
      const dtoIop = a.getLayoutDto()?.imageOrientationPatient;
      setFmt({
        modality: typeof gsm.modality === "string" ? gsm.modality : null,
        photometric: typeof pix.photometricInterpretation === "string" ? pix.photometricInterpretation : null,
        // 向きは Cornerstone 標準のメタデータか、レイアウト（バックエンド）のどちらかにあればよい（後者は構築前に登録する）。
        hasGeometry: (pl.imageOrientationPatient?.length ?? 0) >= 6 || (dtoIop?.length ?? 0) >= 6,
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [firstReal, seriesUid, a.display]);

  const availability = useMemo(
    () =>
      reformatAvailability({
        mode: a.mode,
        display: a.display,
        axes: layout.axes ?? null,
        stackAxis: layout.stackAxis ?? null,
        nC: layout.nC,
        nT: layout.nT,
        realSliceCount: realIds.length,
        blankCount,
        loaderFrames: layout.loaderFrames === true,
        modality: fmt.modality,
        photometric: fmt.photometric,
        hasGeometry: fmt.hasGeometry,
        concat: a.concat,
        range: a.range,
        virtualLayout: a.virtualLayout,
        thickSlab: a.thickSlab,
        grid: a.grid,
        fusion: a.overlay,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [a.mode, a.display, layout, realIds.length, blankCount, fmt, a.concat, a.range, a.virtualLayout, a.thickSlab, a.grid, a.overlay],
  );

  const want = orientation !== "native" && availability.ok;
  const [built, setBuilt] = useState<Built | null>(null);
  const [loading, setLoading] = useState(false);
  const onFailureRef = useRef(a.onFailure);
  onFailureRef.current = a.onFailure;

  useEffect(() => {
    if (!want) {
      setBuilt(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    let held = false;
    const key = reformatVolumeKey(seriesUid, cc, tc);
    setLoading(true);
    // Cornerstone 標準のメタデータに向き（IOP）が無い形式（Enhanced MR の 1 SOP＝1 フレームなど）は、ボリュームを作れない。
    // 向き・位置・間隔はバックエンドのレイアウトが持つので、足りないときだけ、それを imageId のメタデータとして登録してから作る
    // （常には登録しない: 向きのある通常の CT/MR の表示経路には触れない）。登録しても足りなければ「作れない」とする。
    const ensureGeometry = (): boolean => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const hasIop = (): boolean => (metaData.get("imagePlaneModule", realIds[0]) as any)?.imageOrientationPatient?.length >= 6;
      if (hasIop()) return true;
      registerSegGeometryFromLayout(a.getLayoutDto(), layout, seriesUid, fmt.modality);
      return hasIop();
    };
    const run = async () => {
      if (!ensureGeometry()) return { ok: false as const, reason: "failed" as const };
      return acquireReformatVolume(
        {
          key,
          imageIds: realIds,
          modality: fmt.modality,
          layoutDto: a.getLayoutDto(),
          interactive: a.interactiveRef.current,
          t18n: a.t18n,
        },
        () => cancelled,
      );
    };
    void run().then((r) => {
      if (cancelled) {
        if (r.ok) releaseReformatVolume(key); // 取り消された後に参照を得た分は即返す
        return;
      }
      setLoading(false);
      if (!r.ok) {
        if (r.reason !== "cancelled") onFailureRef.current(r.reason);
        return;
      }
      held = true;
      setBuilt({ key, vol: r.vol, serial: r.serial, metaSourceId: r.metaSourceId });
    });
    return () => {
      cancelled = true;
      if (held) releaseReformatVolume(key);
      setBuilt(null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [want, seriesUid, cc, tc, zStackKey, fmt.modality]);

  const geom = useMemo(
    () => (built && orientation !== "native" ? makeReformatGeom(built.vol, orientation) : null),
    [built, orientation],
  );
  const token = useMemo(
    () =>
      built && geom
        ? registerReformatSession({
            seriesUid,
            c: cc,
            t: tc,
            volumeSerial: built.serial,
            vol: built.vol,
            geom,
            metaSourceId: built.metaSourceId,
            sourceImageIds: realIds,
          })
        : null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [built, geom],
  );
  useEffect(() => {
    if (!token || !geom) return;
    const count = geom.count;
    return () => purgeReformatSession(token, count);
  }, [token, geom]);

  const imageIds = useMemo(
    () => (token && geom ? Array.from({ length: geom.count }, (_x, k) => reformatImageId(token, k)) : null),
    [token, geom],
  );
  const shown = want && imageIds != null && geom != null;
  return {
    availability,
    loading: want && loading,
    shown,
    geom: shown ? geom : null,
    imageIds: shown ? imageIds : null,
    shownKey: shown && token ? token : "native",
  };
}
