import { describe, expect, it } from "vitest";
import { ageAt, filtersToMatchKeys, fmtDate, qrFindStudiesMerged, retrieveOutcome, storedStatusOf } from "./qrUtil";

describe("storedStatusOf", () => {
  it("期待件数が不明（0以下）なら保存の有無だけで判定する", () => {
    expect(storedStatusOf(5, 0)).toBe("full");
    expect(storedStatusOf(0, 0)).toBe("unknown");
    expect(storedStatusOf(0, -1)).toBe("unknown");
  });

  it("保存件数と期待件数を比べて判定する", () => {
    expect(storedStatusOf(0, 10)).toBe("none");
    expect(storedStatusOf(3, 10)).toBe("partial");
    expect(storedStatusOf(10, 10)).toBe("full");
    expect(storedStatusOf(12, 10)).toBe("full");
  });
});

describe("ageAt", () => {
  it("誕生日を過ぎていればその年の満年齢", () => {
    expect(ageAt("20260727", "19800101")).toBe(46);
  });

  it("誕生日前なら 1 引く", () => {
    expect(ageAt("20260727", "19801231")).toBe(45);
  });

  it("誕生日当日は加算済みとして扱う", () => {
    expect(ageAt("20260727", "19800727")).toBe(46);
  });

  it("区切り文字が入っていても解釈する", () => {
    expect(ageAt("2026-07-27", "1980-01-01")).toBe(46);
  });

  it("欠損・桁不足は null", () => {
    expect(ageAt(null, "19800101")).toBeNull();
    expect(ageAt("20260727", null)).toBeNull();
    expect(ageAt("2026", "19800101")).toBeNull();
  });

  it("負の年齢（生年月日が検査日より後）は null", () => {
    expect(ageAt("19700101", "19800101")).toBeNull();
  });
});

describe("fmtDate", () => {
  it("YYYYMMDD をハイフン区切りにする", () => {
    expect(fmtDate("20260727")).toBe("2026-07-27");
  });

  it("空・欠損は空文字", () => {
    expect(fmtDate("")).toBe("");
    expect(fmtDate(null)).toBe("");
    expect(fmtDate(undefined)).toBe("");
  });

  it("桁不足はそのまま返す", () => {
    expect(fmtDate("2026")).toBe("2026");
  });
});

describe("filtersToMatchKeys", () => {
  it("null は空オブジェクト", () => {
    expect(filtersToMatchKeys(null)).toEqual({});
  });

  it("患者 ID / 氏名は部分一致ワイルドカードを付ける", () => {
    expect(filtersToMatchKeys({ patientId: "abc", patientName: "YAMADA" })).toEqual({
      PatientID: "*abc*",
      PatientName: "*YAMADA*",
    });
  });

  it("matchKeys のモダリティは 1 値だけ（複数は qrFindStudiesMerged が値ごとに問う）", () => {
    expect(filtersToMatchKeys({ modality: "CT,MR" }).ModalitiesInStudy).toBe("CT");
    expect(filtersToMatchKeys({ modality: " ct , MR " }).ModalitiesInStudy).toBe("CT");
    expect(filtersToMatchKeys({ modality: " , " }).ModalitiesInStudy).toBeUndefined();
  });

  it("複数選択は値ごとに C-FIND し、StudyInstanceUID で束ねる（OR）", async () => {
    const data: Record<string, { studyInstanceUid: string }[]> = {
      CT: [{ studyInstanceUid: "1" }, { studyInstanceUid: "3" }],
      MR: [{ studyInstanceUid: "2" }, { studyInstanceUid: "3" }],
      PT: [{ studyInstanceUid: "5" }],
    };
    const sent: string[] = [];
    const rows = await qrFindStudiesMerged({ modality: "CT,MR,PT" }, undefined, async (k) => {
      sent.push(k.ModalitiesInStudy);
      return data[k.ModalitiesInStudy];
    });
    expect(sent).toEqual(["CT", "MR", "PT"]);
    expect(rows.map((r) => r.studyInstanceUid)).toEqual(["1", "3", "2", "5"]);
  });

  it("性別・生年月日は matchKeys に入り、相手が無視して返した行は本体側で外す", async () => {
    const f = { patientSex: "F", patientBirthDate: "19800101-19991231" } as const;
    expect(filtersToMatchKeys(f)).toMatchObject({ PatientSex: "F", PatientBirthDate: "19800101-19991231" });
    const rows = await qrFindStudiesMerged(f, undefined, async () => [
      { studyInstanceUid: "1", patientSex: "F", patientBirthDate: "19800615" },
      { studyInstanceUid: "2", patientSex: "M", patientBirthDate: "19800615" },
      { studyInstanceUid: "3", patientSex: "F", patientBirthDate: "20010101" },
      { studyInstanceUid: "4", patientSex: null, patientBirthDate: null },
    ]);
    expect(rows.map((r) => r.studyInstanceUid)).toEqual(["1", "4"]);
  });

  it("1 値・未選択は 1 回だけ問う", async () => {
    let n = 0;
    await qrFindStudiesMerged({ modality: "CT" }, undefined, async () => (n++, []));
    await qrFindStudiesMerged({ modality: "" }, undefined, async (k) => {
      n++;
      expect(k.ModalitiesInStudy).toBeUndefined();
      return [];
    });
    expect(n).toBe(2);
  });

  it("上限を超える選択は 1 回も送らずに拒否する（黙って切らない）", async () => {
    let n = 0;
    const nine = "A,B,C,D,E,F,G,H,I";
    await expect(qrFindStudiesMerged({ modality: nine }, undefined, async () => (n++, []))).rejects.toThrow(/modality-limit:9:8/);
    expect(n).toBe(0);
  });

  it("アクセッション番号はワイルドカードを付けずそのまま", () => {
    expect(filtersToMatchKeys({ accessionNumber: "A1" }).AccessionNumber).toBe("A1");
  });

  it("日付は DICOM の範囲表記に変換する", () => {
    expect(
      filtersToMatchKeys({ studyDateFrom: "20260701", studyDateTo: "20260731" }).StudyDate,
    ).toBe("20260701-20260731");
    expect(filtersToMatchKeys({ studyDateFrom: "20260701" }).StudyDate).toBe("20260701-");
    expect(filtersToMatchKeys({ studyDateTo: "20260731" }).StudyDate).toBe("-20260731");
  });

  it("同日指定は範囲ではなく単日にする", () => {
    expect(
      filtersToMatchKeys({ studyDateFrom: "20260701", studyDateTo: "20260701" }).StudyDate,
    ).toBe("20260701");
  });

  it("日付未指定なら StudyDate キー自体を作らない", () => {
    expect(filtersToMatchKeys({ patientId: "abc" })).not.toHaveProperty("StudyDate");
  });
});

describe("retrieveOutcome", () => {
  const s = (failed: number | null, warning: number | null) => ({ remaining: 0, completed: 3, failed, warning, failedSopUids: [] });
  it("失敗があれば partial、警告だけなら warning（一部失敗と言わない）", () => {
    expect(retrieveOutcome(s(1, 2))).toBe("partial");
    expect(retrieveOutcome(s(0, 2))).toBe("warning");
    expect(retrieveOutcome(s(0, 0))).toBe("ok");
  });
  it("件数が不明なら unknown（0 件と読まない）", () => {
    expect(retrieveOutcome(null)).toBe("unknown");
    expect(retrieveOutcome(undefined)).toBe("unknown");
    expect(retrieveOutcome(s(null, null))).toBe("unknown");
  });
});
