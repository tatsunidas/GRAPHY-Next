/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { emptyConditions } from "./emptyConditions";

const t = (k: string) => `[${k}]`;

describe("0 件のときの検索条件", () => {
  it("条件が無い一覧と、UID を名指しした一覧は null", () => {
    expect(emptyConditions({}, "20270101", t)).toBeNull();
    expect(emptyConditions({ studyInstanceUid: "1.2" }, "20270101", t)).toBeNull();
    expect(emptyConditions({ patientIdMatch: "exact", excludeHidden: true }, "20270101", t)).toBeNull();
  });

  it("使っている条件をすべて並べる", () => {
    const r = emptyConditions({
      studyDateFrom: "20270101", studyDateTo: "20270101", modality: "CT,MR", patientId: "A", patientIdMatch: "prefix",
      patientName: "B", fuzzyName: true, accessionNumber: "C", patientSex: "F", patientBirthDate: "19800615",
      missingPatientInfo: true,
    }, "20270101", t)!;
    expect(r.hasPeriod).toBe(true);
    expect(r.lines).toEqual([
      "[main.search.studyDate]: 2027-01-01 〜 2027-01-01[study.empty.today]",
      "[field.patientId]: A（[patientMatch.hint.prefix]）",
      "[field.patientName]: B[study.empty.fuzzy]",
      "[field.modality]: CT, MR",
      "[main.search.accession]: C",
      "[main.search.sex]: F",
      "[main.search.birth]: 19800615",
      "[dbadmin.search.onlyMissing]",
    ]);
  });

  it("期間は片側だけでもよく、無ければ hasPeriod が false", () => {
    expect(emptyConditions({ studyDateTo: "20261231" }, "20270101", t)!.lines).toEqual(["[main.search.studyDate]: 〜 2026-12-31"]);
    expect(emptyConditions({ modality: "CT" }, "20270101", t)!.hasPeriod).toBe(false);
  });
});
