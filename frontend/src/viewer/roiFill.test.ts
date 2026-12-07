import { describe, expect, it } from "vitest";
import { fillTargetUid } from "./roiFill";

describe("fillTargetUid", () => {
  it("円・楕円・矩形・輪郭の図形は塗る", () => {
    for (const k of ["u1::circle::0", "u1::ellipse::0", "u1::rect::0", "u1::path::0"]) expect(fillTargetUid(k)).toBe("u1");
  });
  it("ハンドル・文字・引き出し線・円の中心の点は塗らない（負例）", () => {
    for (const k of ["u1::handle::hg-0", "u1::text::0", "u1::link::1", "u1::line::0", "u1::circle::0-center", "bad"]) expect(fillTargetUid(k)).toBeNull();
  });
});
