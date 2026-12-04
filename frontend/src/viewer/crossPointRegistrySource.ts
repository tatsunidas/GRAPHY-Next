/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ポイント段 2 — 並んでいるタイルから、使える位置合わせ変換の表を作る。
 *
 * 供給元は 2 つ（どちらも保存済みのものだけ。画面に出ているだけの未保存の状態は使わない）:
 * - 位置合わせの記録（患者ごと・シリーズの組・指紋つき）。指紋が合わないものは使わない（stale）。
 *   変換は Fusion の復元と同じ合成順（自動結果 → 手動調整）。手動調整の回転中心は **moving シリーズの中心**。
 * - DICOM の空間登録オブジェクト（SRO。座標系の組・シリーズ UID を持たない）。
 *
 * `buildRegistry` は純関数（通信しない）で、`refreshRegistryFor` が通信して `replaceRegistry` に渡す。
 */
import { fetchSeriesLayout, type SeriesLayoutDto } from "../api";
import {
  composeTransforms,
  manualAdjustToTransform,
  type Vec3,
} from "./regTransform";
import { registrationToTransform } from "./regResult";
import {
  fingerprintFromLayout,
  findRecord,
  type RegistrationDocument,
  type SeriesRef,
} from "./registrationRecord";
import { loadRegistrations } from "./registrationPersistence";
import { listSro, sroToRegistrationResult, type ParsedSro } from "./sro";
import { replaceRegistry, type RegEntry, type StalePair } from "./crossPointRegistry";

/** 表の材料にするタイル 1 枚。 */
export interface RegTile {
  readonly studyUid: string;
  readonly seriesUid: string;
  /** 患者の鍵。 */
  readonly group: string;
  readonly forUid: string;
  readonly fingerprint: string;
  /** シリーズ（ボリューム）の中心（患者座標 mm）。手動調整の回転中心。不明は null。 */
  readonly center: Vec3 | null;
}

/** シリーズ幾何の DTO から、中心（回転中心）を求める。Fusion と同じく、画像の中心 × スライス範囲の中央。 */
export function seriesCenterFromDto(dto: SeriesLayoutDto): Vec3 | null {
  const iop = dto.imageOrientationPatient;
  const z = dto.zSpatial;
  if (!iop || !z || z.length === 0 || !(dto.pixelSpacingCol > 0) || !(dto.pixelSpacingRow > 0)) return null;
  const a = z[0].imagePositionPatient;
  const b = z[z.length - 1].imagePositionPatient;
  const halfU = ((dto.imageWidth - 1) / 2) * dto.pixelSpacingCol;
  const halfV = ((dto.imageHeight - 1) / 2) * dto.pixelSpacingRow;
  return [
    (a[0] + b[0]) / 2 + halfU * iop[0] + halfV * iop[3],
    (a[1] + b[1]) / 2 + halfU * iop[1] + halfV * iop[4],
    (a[2] + b[2]) / 2 + halfU * iop[2] + halfV * iop[5],
  ];
}

export function regTileFromDto(
  studyUid: string,
  seriesUid: string,
  group: string,
  forUid: string,
  dto: SeriesLayoutDto,
): RegTile {
  return {
    studyUid,
    seriesUid,
    group,
    forUid,
    fingerprint: fingerprintFromLayout(seriesUid, dto),
    center: seriesCenterFromDto(dto),
  };
}

function refOf(t: RegTile): SeriesRef {
  return { studyInstanceUid: t.studyUid, seriesInstanceUid: t.seriesUid, c: 0, t: 0, fingerprint: t.fingerprint };
}

/** 純関数: タイル・記録文書（患者ごと）・SRO から、表と使えなかった組を作る。 */
export function buildRegistry(
  tiles: readonly RegTile[],
  docs: ReadonlyMap<string, RegistrationDocument>,
  sros: readonly ParsedSro[],
): { entries: RegEntry[]; stale: StalePair[] } {
  const entries: RegEntry[] = [];
  const stale: StalePair[] = [];

  // 記録: 同じ患者の中の、シリーズの順序つきの組（fixed, moving）。
  for (const fixed of tiles) {
    for (const moving of tiles) {
      if (fixed === moving || fixed.seriesUid === moving.seriesUid) continue;
      if (fixed.group !== moving.group || !fixed.forUid || !moving.forUid || fixed.forUid === moving.forUid) continue;
      const found = findRecord(docs.get(fixed.group), refOf(fixed), refOf(moving));
      if (found.status === "stale") {
        stale.push({ fixedFor: fixed.forUid, movingFor: moving.forUid });
        continue;
      }
      if (found.status !== "ok") continue;
      const rec = found.record;
      // 手動調整の回転中心が分からないと、調整が入っている記録の変換は組めない。誤った点を出すより使わない。
      const needsCenter = !!rec.adjust && Object.values(rec.adjust).some((v) => v !== 0);
      if (needsCenter && !moving.center) continue;
      const reg = registrationToTransform(rec.registration);
      const manual = moving.center ? manualAdjustToTransform(rec.adjust, moving.center) : null;
      entries.push({
        fixedFor: fixed.forUid,
        movingFor: moving.forUid,
        transform: composeTransforms(reg, manual),
        source: "record",
        stamp: rec.savedAt,
      });
    }
  }

  // SRO: 座標系の組。いま並んでいるタイルの座標系に両端が揃うものだけ。
  const forsByGroup = new Map<string, Set<string>>();
  for (const t of tiles) {
    if (!t.forUid) continue;
    if (!forsByGroup.has(t.group)) forsByGroup.set(t.group, new Set());
    forsByGroup.get(t.group)!.add(t.forUid);
  }
  const allFors = new Set(tiles.map((t) => t.forUid).filter(Boolean));
  for (const s of sros) {
    if (!allFors.has(s.fixedFrameOfReferenceUid) || !allFors.has(s.movingFrameOfReferenceUid)) continue;
    const tr = registrationToTransform(sroToRegistrationResult(s));
    if (!tr) continue;
    entries.push({
      fixedFor: s.fixedFrameOfReferenceUid,
      movingFor: s.movingFrameOfReferenceUid,
      transform: tr,
      source: "sro",
      stamp: `${s.contentDate ?? ""}${s.contentTime ?? ""}`,
    });
  }
  return { entries, stale };
}

let generation = 0;

/**
 * 並んでいるタイルに対して表を作り直す（非同期・通信あり）。新しい呼び出しが始まったら古い結果は捨てる。
 * 通信の失敗は黙って「位置合わせなし」に落とす（点の表示自体は止めない）。
 */
export async function refreshRegistryFor(
  tiles: readonly { studyUid: string; seriesUid: string; group: string; forUid: string }[],
): Promise<void> {
  const gen = ++generation;
  const uniq = new Map<string, { studyUid: string; seriesUid: string; group: string; forUid: string }>();
  for (const t of tiles) if (t.forUid) uniq.set(`${t.seriesUid}`, t);
  const list = [...uniq.values()];
  if (list.length < 2) {
    replaceRegistry([], []);
    return;
  }
  const regTiles: RegTile[] = [];
  await Promise.all(
    list.map(async (t) => {
      try {
        const dto = await fetchSeriesLayout(t.studyUid, t.seriesUid);
        regTiles.push(regTileFromDto(t.studyUid, t.seriesUid, t.group, t.forUid, dto));
      } catch {
        /* 幾何が取れないタイルは表に載せない */
      }
    }),
  );
  const groups = [...new Set(regTiles.map((t) => t.group))];
  const docs = new Map<string, RegistrationDocument>();
  await Promise.all(
    groups.map(async (g) => {
      try {
        docs.set(g, (await loadRegistrations(g)).doc);
      } catch {
        /* 読めない患者は記録なし */
      }
    }),
  );
  const studies = [...new Set(regTiles.map((t) => t.studyUid))];
  const sros: ParsedSro[] = [];
  await Promise.all(
    studies.map(async (s) => {
      try {
        sros.push(...(await listSro(s)));
      } catch {
        /* SRO を読めないスタディは無し */
      }
    }),
  );
  if (gen !== generation) return;
  const built = buildRegistry(regTiles, docs, sros);
  replaceRegistry(built.entries, built.stale);
}
