/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D（VR）の見え方のプリセット: 色・不透明度（LUT）と陰影（Cinematic の全項目）。純関数だけ（保存は `preset3dStore.ts`）。
 * 向き・ズーム・切り抜きは含めない。患者の情報は持たない（名前とグループは利用者の入力）。
 */
import { parseUserLut, serializeUserLut, type UserLut } from "../viewer/lutProfile";
import { newPresetId, parseCinematicPreset } from "../viewer/cinematicPreset";
import type { VtkCinematicParams } from "../viewer/vtkVolumeView";

export const PRESET3D_NAME_MAX = 60;
export const PRESET3D_GROUP_MAX = 40;
/** 設定ストアの値の列の上限。 */
export const PRESET3D_MAX_CHARS = 4000;
export const PRESET3D_MAX_COUNT = 100;
export const PRESET3D_FILE_MAX_BYTES = 1_000_000;
export const PRESET3D_FILE_FORMAT = "graphy-3d-preset";

export interface Preset3d {
  id: string;
  name: string;
  /** 空文字はグループなし。 */
  group: string;
  /** 保存したときのモダリティ（分からなければ空文字）。 */
  modality: string;
  lut: UserLut;
  cine: VtkCinematicParams;
}

export type Preset3dBody = Omit<Preset3d, "id">;

export function normalizeName3d(name: string): string | null {
  const n = name.trim();
  return n.length >= 1 && n.length <= PRESET3D_NAME_MAX ? n : null;
}

export function normalizeGroup3d(group: string): string | null {
  const g = group.trim();
  return g.length <= PRESET3D_GROUP_MAX ? g : null;
}

const toObject = (p: Preset3d) => ({
  v: 1,
  id: p.id,
  name: p.name,
  group: p.group,
  modality: p.modality,
  // LUT の名前は元の LUT のもの（利用者が付けた別の名前のことがある）を残さず、プリセット名にする
  lut: JSON.parse(serializeUserLut({ ...p.lut, name: p.name })) as unknown,
  cine: p.cine,
});

export function serializePreset3d(p: Preset3d): string {
  const text = JSON.stringify(toObject(p));
  if (text.length > PRESET3D_MAX_CHARS) throw new Error("3d preset too large");
  // 書いたものが読めないなら保存しない（保存した後で一覧から消えないように）
  if (!parsePreset3d(text)) throw new Error("3d preset unreadable");
  return text;
}

function fromObject(o: unknown, id: string): Preset3d | null {
  if (typeof o !== "object" || o === null) return null;
  const j = o as Record<string, unknown>;
  if (typeof j.name !== "string" || typeof j.group !== "string" || typeof j.modality !== "string") return null;
  const name = normalizeName3d(j.name);
  const group = normalizeGroup3d(j.group);
  if (name === null || group === null || j.modality.length > 16) return null;
  const lut = parseUserLut(JSON.stringify(j.lut ?? null));
  // 陰影の項目の検査は、陰影のプリセットと同じもの
  const cine = parseCinematicPreset(JSON.stringify({ v: 1, id: "check", name: "check", params: j.cine ?? null }));
  if (!lut || !cine) return null;
  return { id, name, group, modality: j.modality, lut, cine: cine.params };
}

export function parsePreset3d(text: string): Preset3d | null {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  const j = o as Record<string, unknown> | null;
  if (!j || j.v !== 1 || typeof j.id !== "string" || !/^[a-z0-9]{4,24}$/.test(j.id)) return null;
  return fromObject(j, j.id);
}

export function buildPresetFile(list: Preset3d[]): string {
  const presets = list.map((p) => {
    const { v: _v, id: _id, ...body } = toObject(p);
    return body;
  });
  return JSON.stringify({ format: PRESET3D_FILE_FORMAT, version: 1, presets }, null, 2);
}

export type PresetFileError = "too-large" | "not-json" | "format" | "version" | "empty" | "too-many" | "invalid";

/** ファイルを読む。1 件でも読めなければ全体を拒否する（一部だけ入ると、何が抜けたか分からない）。 */
export function parsePresetFile(text: string): { ok: true; presets: Preset3dBody[] } | { ok: false; reason: PresetFileError } {
  const fail = (reason: PresetFileError) => ({ ok: false as const, reason });
  if (text.length > PRESET3D_FILE_MAX_BYTES) return fail("too-large");
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch {
    return fail("not-json");
  }
  const j = o as Record<string, unknown> | null;
  if (!j || j.format !== PRESET3D_FILE_FORMAT) return fail("format");
  if (j.version !== 1) return fail("version");
  if (!Array.isArray(j.presets) || j.presets.length === 0) return fail("empty");
  if (j.presets.length > PRESET3D_MAX_COUNT) return fail("too-many");
  const presets: Preset3dBody[] = [];
  for (const q of j.presets) {
    const p = fromObject(q, "check");
    if (!p) return fail("invalid");
    const { id: _id, ...body } = p;
    presets.push(body);
  }
  return { ok: true, presets };
}

/** 使われている名前なら「名前 (2)」…にする。 */
export function uniqueName3d(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = name.slice(0, PRESET3D_NAME_MAX - suffix.length).trimEnd() + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

/** 読み込んだものを足す形にする（ID は新しく振り、同じ名前は上書きしない）。上限を超えるなら null。 */
export function planImport(existing: Preset3d[], incoming: Preset3dBody[]): Preset3d[] | null {
  if (existing.length + incoming.length > PRESET3D_MAX_COUNT) return null;
  const taken = new Set(existing.map((p) => p.name));
  return incoming.map((body) => {
    const name = uniqueName3d(body.name, taken);
    taken.add(name);
    return { ...body, name, id: newPresetId() };
  });
}

const byName = (a: Preset3d, b: Preset3d) => a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** 選択欄の並び: 今のモダリティのものをグループごと（グループなしが先頭）、違うモダリティは other。 */
export function arrangePresets3d(
  items: Preset3d[],
  modality: string | null,
): { groups: { group: string; items: Preset3d[] }[]; other: Preset3d[] } {
  const same = (p: Preset3d) => !p.modality || !modality || p.modality === modality;
  const map = new Map<string, Preset3d[]>();
  for (const p of items.filter(same).sort(byName)) map.set(p.group, [...(map.get(p.group) ?? []), p]);
  const groups = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([group, list]) => ({ group, items: list }));
  return { groups, other: items.filter((p) => !same(p)).sort(byName) };
}
