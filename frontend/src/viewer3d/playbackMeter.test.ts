import { describe, expect, it } from "vitest";
import { isLate, MIN_GAP_MS, nextDelayMs, PlaybackMeter } from "./playbackMeter";

describe("nextDelayMs", () => {
  it("切替が速ければ周期の残りだけ待つ。ちょうど・遅ければ最小の間（描画に譲る）だけ空けて続ける", () => {
    expect(nextDelayMs(10, 30)).toBe(70);
    expect(nextDelayMs(10, 100)).toBe(MIN_GAP_MS);
    expect(nextDelayMs(10, 450)).toBe(MIN_GAP_MS);
  });
});

describe("PlaybackMeter", () => {
  it("4 回の間隔がそろうまでは null。一定間隔なら fps が出る", () => {
    const m = new PlaybackMeter();
    for (let i = 0; i < 4; i++) m.record(i * 200);
    expect(m.fps()).toBeNull();
    m.record(800);
    expect(m.fps()).toBeCloseTo(5, 5);
  });
  it("直近 6 回の間隔だけを見るので、速さが変わると追従する", () => {
    const m = new PlaybackMeter();
    let t = 0;
    for (let i = 0; i < 8; i++) m.record((t += 500)); // 2 fps
    expect(m.fps()).toBeCloseTo(2, 5);
    for (let i = 0; i < 8; i++) m.record((t += 100)); // 10 fps
    expect(m.fps()).toBeCloseTo(10, 5);
  });
});

describe("isLate", () => {
  it("設定の 85% 未満のときだけ遅れ。測れていない（null）ときは遅れとしない", () => {
    expect(isLate(null, 10)).toBe(false);
    expect(isLate(8.6, 10)).toBe(false);
    expect(isLate(8.4, 10)).toBe(true);
    expect(isLate(2, 10)).toBe(true);
  });
});
