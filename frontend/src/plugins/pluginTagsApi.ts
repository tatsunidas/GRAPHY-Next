/**
 * `host.readTags`: 1 枚の画像から、指定した DICOM の属性だけを読む。
 */
import { fetchInstanceTags, type TagDumpRow } from "../api";
import { cardiacPercent } from "../viewer/temporalConcat";
import type { PluginTagQuery, PluginTagResult } from "./pluginTypes";

/** 1 回に指定できる属性の数。 */
export const MAX_READ_TAGS = 64;

const UID_RE = /^[0-9.]{1,64}$/;

/** 患者や施設を特定できる属性。患者の群・受診の群・依頼の群と、番号・施設の属性、私用の群。 */
const DENIED_GROUPS = new Set([0x0010, 0x0032, 0x0038, 0x0040]);
const DENIED_TAGS = new Set([
  "00080050", // Accession Number
  "00080080", // Institution Name
  "00080081", // Institution Address
  "00080082", // Institution Code Sequence
  "00081040", // Institutional Department Name
  "00081041", // Institutional Department Type Code Sequence
  "00200010", // Study ID
]);

/** "(0008,0060)"・"00080060"・キーワードを、8 桁の 16 進かキーワードにそろえる。形が違えば null。 */
function normalize(tag: string): string | null {
  const hex = /^\(?([0-9a-fA-F]{4}),?([0-9a-fA-F]{4})\)?$/.exec(tag);
  if (hex) return (hex[1] + hex[2]).toUpperCase();
  return /^[A-Za-z][A-Za-z0-9]*$/.test(tag) ? tag : null;
}

export function isDeniedTag(hex8: string, vr: string): boolean {
  const group = parseInt(hex8.slice(0, 4), 16);
  return group % 2 === 1 || DENIED_GROUPS.has(group) || DENIED_TAGS.has(hex8) || vr === "PN";
}

/** ダンプの行から、求められた属性（トップレベルだけ）を取り出す。 */
export function selectTags(rows: TagDumpRow[], tags: string[]): PluginTagResult {
  const top = new Map<string, { hex: string; row: TagDumpRow }>();
  for (const row of rows) {
    if (row.depth !== 0) continue;
    const hex = normalize(row.tag);
    if (!hex) continue;
    top.set(hex, { hex, row });
    if (row.name) top.set(row.name, { hex, row });
  }
  // 心位相は Enhanced の画像では機能グループの中にあるので、値が 1 通りなら返す
  const rr = cardiacPercent(rows);
  if (rr !== null && !top.has("00209241")) {
    const row = { depth: 0, tag: "(0020,9241)", name: "NominalPercentageOfCardiacPhase", vr: "FD", value: String(rr) };
    top.set("00209241", { hex: "00209241", row });
    top.set(row.name, { hex: "00209241", row });
  }
  const out: PluginTagResult = { values: {}, missing: [], refused: [] };
  for (const asked of tags) {
    const key = normalize(asked);
    const hit = key === null ? undefined : top.get(key);
    // 画像に無い属性でも、番号で求められた対象外は「断った」と返す
    if (key !== null && /^[0-9A-F]{8}$/.test(hit?.hex ?? key) && isDeniedTag(hit?.hex ?? key, hit?.row.vr ?? "")) {
      out.refused.push(asked);
    } else if (!hit) {
      out.missing.push(asked);
    } else if (hit.row.vr === "SQ") {
      out.refused.push(asked);
    } else {
      out.values[asked] = { vr: hit.row.vr, value: hit.row.value };
    }
  }
  return out;
}

export async function readTags(query: PluginTagQuery): Promise<PluginTagResult> {
  const { studyInstanceUID, seriesInstanceUID, sopInstanceUID, tags } = query ?? ({} as PluginTagQuery);
  if (![studyInstanceUID, seriesInstanceUID, sopInstanceUID].every((u) => typeof u === "string" && UID_RE.test(u))) {
    throw new Error("readTags: invalid UID");
  }
  if (!Array.isArray(tags) || tags.length === 0 || tags.length > MAX_READ_TAGS || !tags.every((t) => typeof t === "string")) {
    throw new Error(`readTags: tags must be 1 to ${MAX_READ_TAGS} strings`);
  }
  return selectTags(await fetchInstanceTags(studyInstanceUID, seriesInstanceUID, sopInstanceUID), tags);
}
