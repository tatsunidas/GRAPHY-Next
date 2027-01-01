import { describe, expect, it, vi, afterAll } from "vitest";
import { cache, metaData, StackViewport } from "@cornerstonejs/core";
import { installOverlayMatch } from "./overlayMatch";

type Proto = {
  matchImagesForOverlay: (current: string, overlay: string) => string | undefined;
  isReferenceViewable: (...args: unknown[]) => unknown;
};
const proto = StackViewport.prototype as unknown as Proto;

const IOP = [1, 0, 0, 0, 1, 0];
const planes: Record<string, object> = {};
const sources: Record<string, string> = {};
const add = (id: string, extra: object = {}, source?: string) => {
  planes[id] = { rows: 8, columns: 8, ...extra };
  if (source) sources[id] = source;
};
add("us:1");
add("us:2");
add("lm:us1", {}, "us:1");
add("lm:us2", {}, "us:2");
add("ct:1", { imageOrientationPatient: IOP, imagePositionPatient: [0, 0, 0] });
add("ct:2", { imageOrientationPatient: IOP, imagePositionPatient: [0, 0, 0] });
add("lm:ct1", { imageOrientationPatient: IOP, imagePositionPatient: [0, 0, 0] }, "ct:1");
add("plain");

const provider = (type: string, id: unknown) => (type === "imagePlaneModule" ? planes[id as string] : undefined);
metaData.addProvider(provider, 100_000);
const getImage = vi.spyOn(cache, "getImage").mockImplementation(
  (id) => (sources[id] ? { referencedImageId: sources[id] } : undefined) as never,
);
afterAll(() => {
  metaData.removeProvider(provider);
  getImage.mockRestore();
});

const match = (current: string, overlay: string) => proto.matchImagesForOverlay.call({}, current, overlay);

describe("installOverlayMatch", () => {
  it("部品は、向きの無い画像を行数・列数だけで一致とみなす（直っていたらこの差し替えを外す）", () => {
    expect(match("us:2", "lm:us1")).toBe("us:2");
    expect(proto.isReferenceViewable.toString()).toContain("this.matchImagesForOverlay(");
  });

  it("向きの無い画像では、元のフレームとだけ一致する", () => {
    installOverlayMatch();
    installOverlayMatch();
    expect(match("us:1", "lm:us1")).toBe("us:1");
    expect(match("us:2", "lm:us2")).toBe("us:2");
    expect(match("us:2", "lm:us1")).toBeUndefined();
    expect(match("us:1", "lm:us2")).toBeUndefined();
  });

  it("向きのある画像と、元画像を持たない重ね画像は、部品の判定のまま", () => {
    installOverlayMatch();
    expect(match("ct:2", "lm:ct1")).toBe("ct:2");
    expect(match("us:2", "plain")).toBe("us:2");
  });
});
