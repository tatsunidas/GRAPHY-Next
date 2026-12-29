/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import type { TagDumpRow } from "../api";
import type { AiResult, LedgerModel } from "./api";
import { ledgerStatus, referencedSeriesUids, resultsToCsv } from "./reviewLogic";

const model = (over: Partial<LedgerModel>): LedgerModel =>
  ({ pluginId: "p", modelId: "m", name: "A", version: "1", status: "CONFIRMED", weightsSha256: null, ...over }) as LedgerModel;
const algo = { type: "AUTOMATIC", name: "A", version: "1", weightsSha256: null };

describe("ledgerStatus", () => {
  it("名前と版で引く。無ければ null", () => {
    expect(ledgerStatus(algo, [model({})])).toBe("CONFIRMED");
    expect(ledgerStatus(algo, [model({ version: "2" })])).toBeNull();
  });
  it("重みが違う・判断が割れるときは、確認済みにしない", () => {
    expect(ledgerStatus({ ...algo, weightsSha256: "ab" }, [model({ weightsSha256: "cd" })])).toBe("UNCONFIRMED");
    expect(ledgerStatus({ ...algo, weightsSha256: "AB" }, [model({ weightsSha256: "ab" })])).toBe("CONFIRMED");
    expect(ledgerStatus(algo, [model({}), model({ pluginId: "q", status: "UNCONFIRMED" })])).toBe("UNCONFIRMED");
    expect(ledgerStatus(algo, [model({}), model({ pluginId: "q", status: "NONCOMMERCIAL" })])).toBe("NONCOMMERCIAL");
  });
});

describe("referencedSeriesUids", () => {
  const row = (depth: number, tag: string, value = ""): TagDumpRow => ({ depth, tag, name: "", vr: "", value });
  it("ReferencedSeriesSequence の中の SeriesInstanceUID だけを拾う", () => {
    const rows = [
      row(0, "(0020,000E)", "1.1"),
      row(0, "(0008,1115)"),
      row(1, "(0020,000E)", "1.2"),
      row(0, "(5200,9229)"),
      row(1, "(0020,000E)", "1.3"),
    ];
    expect(referencedSeriesUids(rows)).toEqual(["1.2"]);
  });
});

describe("resultsToCsv", () => {
  const r: AiResult = {
    studyInstanceUid: "1.2", seriesInstanceUid: "1.2.3", sopInstanceUid: null, kind: "DERIVED", modality: "CT",
    seriesDescription: "=cmd", instanceCount: 1, savedAt: 1, algorithms: [algo], status: "REJECTED",
    latest: { operatorName: "Op", recordedAt: "2026-01-01T00:00:00Z", comment: 'a,"b"' } as never,
  };
  it("取り消しで未確認に戻った行には、決めた人とコメントを出さない", () => {
    const csv = resultsToCsv([{ ...r, status: "UNREVIEWED" }], new Map(), [], { header: ["h"], status: (s) => s, kind: (k) => k, license: (s) => s ?? "none", notComputable: "n/a", basis: (b) => b });
    expect(csv).not.toContain("Op");
    expect(csv).not.toContain('a,""b');
  });
  it("引用符で囲み、式に読まれる文字は無効にする", () => {
    const csv = resultsToCsv([r], new Map(), [], { header: ["h"], status: (s) => s, kind: (k) => k, license: (s) => s ?? "none", notComputable: "n/a", basis: (b) => b });
    const line = csv.split("\r\n")[1];
    expect(line).toContain("'=cmd");
    expect(line).toContain('"a,""b"""');
    expect(line.startsWith("REJECTED,DERIVED,")).toBe(true);
    expect(line).toContain("none");
  });
  it("修正量は、直して採用した版との差を出し、無ければ保存までの差。記録が無ければ空のまま", () => {
    const labels = { header: ["h"], status: (s: string) => s, kind: (k: string) => k, license: () => "", notComputable: "n/a", basis: (b: string) => b };
    const m = { reason: null, labels: [{ label: "liver", beforeMl: 1, afterMl: 0.9, addedMl: 0.1, removedMl: 0.2, beforeVoxels: 0, afterVoxels: 0, addedVoxels: 0, removedVoxels: 0, dice: null }] };
    const line = (x: AiResult) => resultsToCsv([x], new Map(), [], labels).split("\r\n")[1];
    expect(line({ ...r, latest: { ...r.latest!, revision: m } })).toContain("1.000,0.900,0.100,0.200,n/a,review");
    expect(line({ ...r, status: "UNREVIEWED", latest: null, savedRevision: { recordedAt: "", revision: m } })).toContain("n/a,save");
    expect(line(r)).not.toContain("n/a");
    expect(line({ ...r, latest: { ...r.latest!, revision: { reason: "offGrid", labels: [] } } })).toContain(",,,,n/a,review");
  });
});
