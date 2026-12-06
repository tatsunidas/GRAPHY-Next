/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { TagDictEntry } from "../api";
import { AGE_ENTRY, searchTags } from "./overlayTagSearch";

const e = (tag: string, keyword: string, vr = "LO"): TagDictEntry => ({ tag, keyword, vr });
// キーワード順（backend の /api/dicom/tags と同じ並び）
const dict: TagDictEntry[] = [
  e("00080060", "Modality", "CS"),
  e("00100010", "PatientName", "PN"),
  e("00180060", "KVP", "DS"),
  e("00181151", "XRayTubeCurrent", "IS"),
  e("00181152", "Exposure", "IS"),
  e("00189345", "CTDIvol", "FD"),
].sort((a, b) => a.keyword.localeCompare(b.keyword));

const tags = (q: string, limit = 50) => searchTags(dict, q, limit).items.map((x) => x.tag);

describe("searchTags", () => {
  it("名前の部分一致（大文字小文字を問わない）", () => {
    expect(tags("tubecur")).toEqual(["00181151"]);
    expect(tags("KVP")).toEqual(["00180060"]);
  });
  it("番号は 3 つの書き方のどれでも引ける", () => {
    expect(tags("0018,0060")).toEqual(["00180060"]);
    expect(tags("(0018,0060)")).toEqual(["00180060"]);
    expect(tags("00180060")).toEqual(["00180060"]);
  });
  it("順位: 番号の完全一致 → 名前の前方一致 → 部分一致", () => {
    const d = [e("00200010", "StudyID"), e("00080050", "AccessionNumber"), e("00200011", "SeriesNumber"), e("00200013", "InstanceNumber")];
    // "number": どれも名前に含むが、前方一致は無い → 辞書順のまま
    expect(searchTags(d, "number", 10).items.map((x) => x.tag)).toEqual(["00080050", "00200011", "00200013"]);
    // "series": SeriesNumber が前方一致
    expect(searchTags(d, "series", 10).items[0].tag).toBe("00200011");
    // 番号の完全一致が先頭（名前に "0010" を含むものより前）
    const d2 = [e("00080010", "ZZZ"), e("00200010", "AAA"), e("00100020", "Name0020")];
    expect(searchTags(d2, "0020,0010", 10).items[0].tag).toBe("00200010");
  });
  it("件数の上限と、総数", () => {
    const r = searchTags(dict, "", 2);
    expect(r.items).toHaveLength(2);
    expect(r.total).toBe(dict.length + 1); // AGE を含む
  });
  it("空の検索語は全件（先頭は AGE）", () => {
    expect(searchTags(dict, "", 100).items[0]).toBe(AGE_ENTRY);
  });
  it("AGE は検索語が当たるときだけ入る（負例: kvp では出ない）", () => {
    expect(tags("age")).toContain("AGE");
    expect(tags("kvp")).not.toContain("AGE");
  });
  it("該当なし", () => {
    expect(searchTags(dict, "zzzzzz", 10)).toEqual({ items: [], total: 0 });
  });
});
