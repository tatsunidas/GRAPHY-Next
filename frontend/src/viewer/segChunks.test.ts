import { describe, expect, it } from "vitest";
import { estimateSegmentBytes, fitMaskNumbers, planSegChunks, SEG_CHUNK_BYTES } from "./segChunks";

// 実測: 全身 SEG（82 セグメント・2799 フレーム・512×512）の JSON が 979 MB ＝ 1 フレームあたり約 350 KB
describe("estimateSegmentBytes", () => {
  it("512×512 の 1 フレームは Base64 で約 350 KB（実測の 979 MB ÷ 2799 フレームと 1% 以内で合う）", () => {
    const perFrame = estimateSegmentBytes(512, 512, 1);
    expect(perFrame).toBeGreaterThan(349_000);
    expect(perFrame).toBeLessThan(351_000);
    const whole = estimateSegmentBytes(512, 512, 2799);
    expect(Math.abs(whole - 978_777_303) / 978_777_303).toBeLessThan(0.01);
  });
});

describe("planSegChunks", () => {
  it("全身 SEG（82 セグメント・2799 フレーム）は 1 要求が上限に収まるよう複数に分かれ、全セグメントが 1 回ずつ入る", () => {
    const headers = Array.from({ length: 82 }, (_, i) => ({ number: i + 1, frameCount: i % 3 === 0 ? 0 : 34 }));
    const plan = planSegChunks(headers, 512, 512);
    const nums = plan.chunks.flat();
    expect(plan.oversize).toBeNull();
    expect(plan.chunks.length).toBeGreaterThan(1);
    expect(new Set(nums).size).toBe(nums.length);
    expect(nums).toEqual(headers.filter((h) => h.frameCount > 0).map((h) => h.number)); // 昇順・欠けなし
    for (const c of plan.chunks) {
      const bytes = c.reduce((s, n) => s + estimateSegmentBytes(512, 512, headers[n - 1]!.frameCount), 0);
      expect(bytes).toBeLessThanOrEqual(SEG_CHUNK_BYTES);
    }
  });
  it("上限ちょうどは 1 チャンクに入り、1 つ足すと分かれる", () => {
    const per = estimateSegmentBytes(8, 8, 10);
    const headers = [{ number: 1, frameCount: 10 }, { number: 2, frameCount: 10 }];
    expect(planSegChunks(headers, 8, 8, per * 2).chunks).toEqual([[1, 2]]);
    expect(planSegChunks(headers, 8, 8, per * 2 - 1).chunks).toEqual([[1], [2]]);
  });
  it("1 セグメントだけで上限を超えるものは oversize として返し、チャンクには入れない", () => {
    const plan = planSegChunks([{ number: 3, frameCount: 5000 }, { number: 4, frameCount: 1 }], 512, 512);
    expect(plan.oversize?.number).toBe(3);
    expect(plan.chunks.flat()).toEqual([4]);
  });
  it("空・フレーム 0 のみなら何も無い", () => {
    expect(planSegChunks([], 512, 512).chunks).toEqual([]);
    expect(planSegChunks([{ number: 1, frameCount: 0 }], 512, 512).chunks).toEqual([]);
  });
});

describe("区域番号を画面の塗りに入る値にする", () => {
  it("255 以下の番号は変えず、超える番号だけを空いている番号にする（8 bit へそのまま書くと 300 は 44 になる）", () => {
    const out = fitMaskNumbers([{ number: 1, label: "a" }, { number: 3, label: "b" }, { number: 300, label: "c" }, { number: 513, label: "d" }]);
    expect(out.map((s) => [s.number, s.label])).toEqual([[1, "a"], [3, "b"], [2, "c"], [4, "d"]]);
  });
  it("255 以下だけなら同じ番号のまま", () => {
    const segs = [{ number: 2 }, { number: 255 }];
    expect(fitMaskNumbers(segs)).toEqual(segs);
  });
  it("1 回の読み込みは 255 区域まで", () => {
    const headers = Array.from({ length: 300 }, (_, i) => ({ number: i + 1, frameCount: 1 }));
    expect(planSegChunks(headers, 4, 4).chunks.map((c) => c.length)).toEqual([255, 45]);
  });
});
