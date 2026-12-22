import { afterEach, describe, expect, it } from "vitest";
import { getRoiDefaultName, setRoiDefaultName } from "./roiDefaultName";

afterEach(() => setRoiDefaultName(""));

describe("roiDefaultName", () => {
  it("既定は空（従来どおり）", () => expect(getRoiDefaultName()).toBe(""));
  it("前後の空白を除く", () => {
    setRoiDefaultName("  腫瘍 ");
    expect(getRoiDefaultName()).toBe("腫瘍");
  });
  it("文字列でない値（未設定）は空にする（負例）", () => {
    setRoiDefaultName("腫瘍");
    setRoiDefaultName(undefined);
    expect(getRoiDefaultName()).toBe("");
  });
});
