import { describe, expect, it, vi } from "vitest";

import type { TagDumpRow } from "../api";
import { readTags, selectTags } from "./pluginTagsApi";

vi.mock("../api", () => ({ fetchInstanceTags: vi.fn(async () => []) }));

const row = (tag: string, name: string, vr: string, value: string, depth = 0): TagDumpRow => ({ depth, tag, name, vr, value });

const rows = [
  row("(0008,0050)", "AccessionNumber", "SH", "ACC1"),
  row("(0008,0060)", "Modality", "CS", "CT"),
  row("(0008,0080)", "InstitutionName", "LO", "Hospital"),
  row("(0008,0090)", "ReferringPhysicianName", "PN", "Doc^A"),
  row("(0010,0020)", "PatientID", "LO", "P1"),
  row("(0018,0050)", "SliceThickness", "DS", "1.25"),
  row("(0019,100C)", "", "IS", "1000"),
  row("(0028,0030)", "PixelSpacing", "DS", "0.5\\0.5"),
  row("(0040,0275)", "RequestAttributesSequence", "SQ", ""),
  row("(0008,1140)", "ReferencedImageSequence", "SQ", ""),
  row("(0008,0060)", "Modality", "CS", "NESTED", 2),
];

describe("selectTags", () => {
  it("番号・括弧つき・キーワードのどれでも、求めた名前で返す", () => {
    const r = selectTags(rows, ["Modality", "00180050", "(0028,0030)", "KVP"]);
    expect(r.values).toEqual({
      Modality: { vr: "CS", value: "CT" },
      "00180050": { vr: "DS", value: "1.25" },
      "(0028,0030)": { vr: "DS", value: "0.5\\0.5" },
    });
    expect(r.missing).toEqual(["KVP"]);
    expect(r.refused).toEqual([]);
  });

  it("心位相は機能グループの中にあっても、値が 1 通りなら返す", () => {
    const nested = (v: string) => row("(0020,9241)", "NominalPercentageOfCardiacPhase", "FD", v, 4);
    expect(selectTags([nested("75"), nested("75")], ["NominalPercentageOfCardiacPhase"]).values).toEqual({
      NominalPercentageOfCardiacPhase: { vr: "FD", value: "75" },
    });
    expect(selectTags([nested("0"), nested("10")], ["00209241"]).missing).toEqual(["00209241"]);
  });

  it("患者と施設を特定できる属性・人名・私用の属性は返さない", () => {
    const asked = [
      "PatientID", "00100010", "AccessionNumber", "InstitutionName", "ReferringPhysicianName", "0019100C",
      "RequestAttributesSequence",
    ];
    const r = selectTags(rows, asked);
    expect(r.values).toEqual({});
    expect(r.refused).toEqual(asked);
  });

  it("シーケンスは返さない", () => {
    expect(selectTags(rows, ["ReferencedImageSequence"]).refused).toEqual(["ReferencedImageSequence"]);
  });
});

describe("readTags", () => {
  const q = { studyInstanceUID: "1.2", seriesInstanceUID: "1.3", sopInstanceUID: "1.4", tags: ["Modality"] };

  it("UID と属性の数を確かめる", async () => {
    await expect(readTags({ ...q, sopInstanceUID: "../x" })).rejects.toThrow("UID");
    await expect(readTags({ ...q, tags: [] })).rejects.toThrow("tags");
    await expect(readTags({ ...q, tags: new Array(65).fill("Modality") })).rejects.toThrow("tags");
    await expect(readTags(q)).resolves.toEqual({ values: {}, missing: ["Modality"], refused: [] });
  });
});
