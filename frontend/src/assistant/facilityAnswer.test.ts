import { describe, expect, it } from "vitest";
import { sanitizeFacilityConfig } from "../mainscreen/resourcePanelView";
import { assistantDocFiles, searchDocs, splitDocs, tokenize } from "./docsIndex";
import { answerFacility, contentQuery, FACILITY_MIN_COVERAGE, FACILITY_MIN_SCORE } from "./facilityAnswer";
import { facilityChunks } from "./facilityDocs";
import { FACILITY_ASKS, FACILITY_FIXTURE, FACILITY_NONE } from "./facilityFixture";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const config = sanitizeFacilityConfig(FACILITY_FIXTURE);
const chunks = facilityChunks(config);

describe("facilityDocs", () => {
  it("makes one chunk per item, walking nested groups, with the group path in the heading", () => {
    expect(config).not.toBeNull();
    expect(chunks.length).toBe(19);
    const head = chunks.find((c) => c.item.id === "mri-head")!;
    expect(head.heading).toBe("撮影プロトコル › MRI › 頭部 MRI の撮影プロトコル");
    expect(head.path).toEqual(["撮影プロトコル", "MRI"]);
    expect(head.text).toContain("拡散強調像");
    expect(facilityChunks(null)).toEqual([]);
  });
  it("a link without a note or body still has a searchable chunk (title in the heading)", () => {
    const c = facilityChunks({ title: null, updatedAt: null, contact: null, groups: [{ id: "g", title: "G", groups: [], items: [{ id: "i", type: "link", title: "電話帳", url: "https://a.example.org/x", note: null, body: null }] }] });
    expect(c).toHaveLength(1);
    expect(c[0].heading).toBe("G › 電話帳");
  });
});

describe("answerFacility（評価）", () => {
  it("recall: the right item is in the top 3 for every question in the set, and report the numbers", () => {
    const rows = FACILITY_ASKS.map((a) => {
      const ans = answerFacility(chunks, a.q);
      const ids = ans.kind === "hits" ? ans.hits.map((h) => h.item.id) : [];
      return { q: a.q, want: a.id, rank: ids.indexOf(a.id) };
    });
    const top3 = rows.filter((r) => r.rank >= 0).length;
    const top1 = rows.filter((r) => r.rank === 0).length;
    console.log(`facility recall: top1 ${top1}/${rows.length}, top3 ${top3}/${rows.length}`);
    expect(rows.filter((r) => r.rank < 0).map((r) => r.q)).toEqual([]);
    expect(top1 / rows.length).toBeGreaterThanOrEqual(0.9);
  });
  it("none: a question with no word in the material returns none (required for every one)", () => {
    for (const q of FACILITY_NONE) expect(answerFacility(chunks, q), q).toEqual({ kind: "none" });
  });
  it("none: an empty configuration returns none (no chunk, no model call)", () => {
    expect(answerFacility([], "当直の連絡先は？")).toEqual({ kind: "none" });
  });
  it("the coverage rule is what keeps the none questions out (negative: without it, searchDocs alone answers some of them)", () => {
    const plain = FACILITY_NONE.filter((q) => q).filter((q) => searchDocs(chunks, q, { k: 3, maxChars: 1500, minScore: FACILITY_MIN_SCORE }).length > 0);
    console.log(`none questions that searchDocs alone would answer (the coverage rule removes them): ${plain.length}/${FACILITY_NONE.length - 1}`);
    expect(plain.length).toBeGreaterThan(0); // 先に: 弾く対象が実在する（この規則が空振りでない）
    for (const q of plain) expect(answerFacility(chunks, q).kind).toBe("none");
  });
  it("the coverage threshold sits in the middle of the gap between the two sets (margin, not a fitted edge)", () => {
    const cov = (q: string) => {
      const toks = Array.from(new Set(tokenize(contentQuery(q))));
      const hs = searchDocs(chunks, contentQuery(q), { k: 99, maxChars: 1500, minScore: FACILITY_MIN_SCORE }) as unknown as typeof chunks;
      return Math.max(0, ...hs.map((h) => { const s = new Set([...tokenize(h.text), ...tokenize(h.heading)]); return toks.filter((t) => s.has(t)).length / toks.length; }));
    };
    const askMin = Math.min(...FACILITY_ASKS.map((a) => cov(a.q)));
    const noneMax = Math.max(...FACILITY_NONE.filter((q) => q).map(cov));
    console.log(`coverage: asks min ${askMin.toFixed(2)}, none max ${noneMax.toFixed(2)}, threshold ${FACILITY_MIN_COVERAGE}`);
    expect(noneMax).toBeLessThan(FACILITY_MIN_COVERAGE);
    expect(askMin).toBeGreaterThan(FACILITY_MIN_COVERAGE);
  });
  it("held-out questions (not used to choose the rule): longer sentences, partial-word overlaps", () => {
    const asks: [string, string][] = [
      ["MRI 検査の前にペースメーカーの確認が必要ですか", "mri-safety"],
      ["子どもに鎮静をかけて MRI を撮りたいので手順を教えてください", "sedation"],
      ["PACS やレポートが使えなくなったら誰に連絡すればいい", "it-help"],
      ["腎臓が悪い人に造影剤を使うときの注意", "contrast-renal"],
      ["気胸が見つかった場合の連絡方法", "critical-findings"],
    ];
    const none = ["エレベーターの点検はいつですか", "駐車場の利用料金を教えてください", "新しいレストランのメニュー", "ビューアの使い方とレベル調整", "カードキーの再発行"];
    const got = asks.map(([q, id]) => { const a = answerFacility(chunks, q); return a.kind === "hits" && a.hits.some((h) => h.item.id === id); });
    console.log(`held-out recall: ${got.filter(Boolean).length}/${asks.length}; none answered: ${none.filter((q) => answerFacility(chunks, q).kind === "hits").length}/${none.length}`);
    expect(none.filter((q) => answerFacility(chunks, q).kind === "hits")).toEqual([]);
    console.log(`held-out missed: ${asks.filter((_, i) => !got[i]).map(([q]) => q).join(" / ")}`);
    // 未保証: 長い文・言い換え（「腎臓」と「腎機能」など）は外すことがある。外した場合は「該当なし」（誤った項目を出さない側）になる。
    expect(got.filter(Boolean).length).toBeGreaterThanOrEqual(3);
  });
  it("is independent of the product manual: facility questions get nothing from it, and manual questions get nothing from the facility", () => {
    const dir = join(__dirname, "../../../docs");
    const manual = splitDocs(assistantDocFiles(Object.fromEntries(readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => [f, readFileSync(join(dir, f), "utf8")]))));
    expect(manual.length).toBeGreaterThan(0);
    expect(manual.some((c) => c.file === "facility")).toBe(false);
    expect(chunks.every((c) => c.file === "facility")).toBe(true);
    expect(answerFacility(chunks, "2D ビューアでウィンドウ幅とレベルを調整するには")).toEqual({ kind: "none" });
    expect(searchDocs(manual, "造影剤アレルギーの対応は？", { k: 3, maxChars: 1500, minScore: 2 }).some((h) => /造影剤アレルギー/.test(h.heading))).toBe(false);
  });
});
