import { describe, expect, it } from "vitest";
import type { Vec3 } from "../viewer/reslice";
import { buildPathDoc, parsePathDoc, refuseReason } from "./pathFile";
import { addPath, appendPaths, initialPaths, loadPaths, setPathVisible, toSeeds, type PathSeed } from "./pathStore";

const A: Vec3[] = [[-12.25, 34.5, -210.125], [0.1 + 0.2, 1e-7, 3]];
const seeds: PathSeed[] = [
  { name: "気管", color: "#ff8a1f", visible: true, points: A },
  { name: "", color: "#35c8e8", visible: false, points: [] },
];
const target = { seriesUid: "1.2.3", frameOfReferenceUid: "1.2.9" };

describe("経路のファイル", () => {
  it("書き出して読み戻すと、名前（日本語）・色・表示・点が桁まで同じ", () => {
    // 文字列にして UTF-8 のバイト列を通す（ファイルに書くときと同じ道）
    const bytes = new TextEncoder().encode(JSON.stringify(buildPathDoc(seeds, target, new Date("2026-12-19T00:00:00Z"))));
    const r = parsePathDoc(new TextDecoder().decode(bytes));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.doc.paths).toEqual(seeds);
    expect(r.doc.seriesUid).toBe("1.2.3");
    expect(r.doc.frameOfReferenceUid).toBe("1.2.9");
    expect(r.doc.updatedAt).toBe("2026-12-19T00:00:00.000Z");
    expect(refuseReason(r.doc, target)).toBeNull();
  });

  it("別のシリーズ・別の座標系は断る。座標系が片方で不明なら照合しない", () => {
    const doc = buildPathDoc(seeds, target);
    expect(refuseReason(doc, { seriesUid: "1.2.4", frameOfReferenceUid: "1.2.9" })).toBe("series");
    expect(refuseReason(doc, { seriesUid: "1.2.3", frameOfReferenceUid: "1.2.10" })).toBe("frame");
    expect(refuseReason(doc, { seriesUid: "1.2.3", frameOfReferenceUid: null })).toBeNull();
    expect(refuseReason({ ...doc, frameOfReferenceUid: null }, target)).toBeNull();
  });

  it("形の違うものは、理由つきで断る（部分的には読まない）", () => {
    const good = buildPathDoc(seeds, target);
    const bad = (patch: object) => parsePathDoc(JSON.stringify({ ...good, ...patch }));
    expect(parsePathDoc("{not json")).toEqual({ ok: false, reason: "broken" });
    expect(parsePathDoc("[1,2]")).toEqual({ ok: false, reason: "kind" });
    expect(parsePathDoc("null")).toEqual({ ok: false, reason: "broken" });
    expect(bad({ kind: "something-else" })).toEqual({ ok: false, reason: "kind" });
    expect(bad({ schema: 2 })).toEqual({ ok: false, reason: "schema" });
    expect(bad({ paths: "x" })).toEqual({ ok: false, reason: "broken" });
    expect(bad({ paths: [{ ...seeds[0], points: [[1, 2]] }] })).toEqual({ ok: false, reason: "broken" });
    expect(bad({ paths: [{ ...seeds[0], points: [[1, 2, null]] }] })).toEqual({ ok: false, reason: "broken" }); // NaN は JSON で null になる
    expect(bad({ paths: [{ ...seeds[0], points: [[1, 2, "3"]] }] })).toEqual({ ok: false, reason: "broken" });
    expect(bad({ paths: [{ ...seeds[0], color: "red" }] })).toEqual({ ok: false, reason: "broken" });
  });
});

describe("経路の一式の出し入れ（ストア）", () => {
  it("toSeeds → loadPaths で、名前・色・表示・点が戻る。履歴と選択は持ち越さない", () => {
    let s = addPath(initialPaths(), A, "気管");
    s = setPathVisible(s, "p1", false);
    const back = loadPaths(toSeeds(s));
    expect(toSeeds(back)).toEqual(toSeeds(s));
    expect(back.activeId).toBe("p1");
    expect(back.paths.every((p) => p.undo.length === 0 && p.selected.length === 0)).toBe(true);
    expect(toSeeds(loadPaths([]))).toEqual(toSeeds(initialPaths()));
  });
  it("appendPaths は今の経路を変えずに足し、足した最初の 1 本が選択中になる", () => {
    const s0 = addPath(initialPaths(), A, "a");
    const s1 = appendPaths(s0, [seeds[0], { ...seeds[0], name: "b" }]);
    expect(s1.paths.slice(0, 2)).toEqual(s0.paths);
    expect(s1.paths.map((p) => p.name)).toEqual(["", "a", "気管", "b"]);
    expect(new Set(s1.paths.map((p) => p.id)).size).toBe(4);
    expect(s1.activeId).toBe(s1.paths[2].id);
    expect(appendPaths(s0, [])).toBe(s0);
  });
});
