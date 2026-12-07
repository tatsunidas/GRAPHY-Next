import { describe, expect, it, vi } from "vitest";
import { guardWadouriLoader, type WadouriLoader } from "./xaLoaderGuardCore";

const XA = "wadouri:http://h/api/instances/sop/file&frame=1";
const PLAIN = "wadouri:http://h/api/instances/sop/file";
const mk = () => {
  const cancel = vi.fn();
  const orig: WadouriLoader = vi.fn(() => ({ promise: Promise.resolve("img"), cancelFn: cancel }));
  return { orig, cancel };
};

describe("guardWadouriLoader", () => {
  it("frame= が無い imageId は、待たずにそのまま元のローダーへ", async () => {
    const { orig } = mk();
    const prewarm = vi.fn(async () => undefined);
    const g = guardWadouriLoader(orig, () => false, prewarm);
    await g(PLAIN, { a: 1 }).promise;
    expect(prewarm).not.toHaveBeenCalled();
    expect(orig).toHaveBeenCalledWith(PLAIN, { a: 1 });
  });
  it("dataSet がキャッシュ済みなら待たずに委譲", async () => {
    const { orig } = mk();
    const prewarm = vi.fn(async () => undefined);
    await guardWadouriLoader(orig, () => true, prewarm)(XA).promise;
    expect(prewarm).not.toHaveBeenCalled();
    expect(orig).toHaveBeenCalledTimes(1);
  });
  it("未キャッシュなら、プリウォームが終わってから元のローダーを呼ぶ（先に呼ばない）", async () => {
    const { orig } = mk();
    let release!: () => void;
    const prewarm = vi.fn(() => new Promise<void>((r) => (release = r)));
    const out = guardWadouriLoader(orig, () => false, prewarm)(XA);
    await Promise.resolve();
    expect(orig).not.toHaveBeenCalled();
    release();
    expect(await out.promise).toBe("img");
    expect(orig).toHaveBeenCalledTimes(1);
  });
  it("プリウォームが失敗しても、元のローダーへ委譲する（何も映らなくしない）", async () => {
    const { orig } = mk();
    const out = guardWadouriLoader(orig, () => false, async () => { throw new Error("x"); })(XA);
    expect(await out.promise).toBe("img");
    expect(orig).toHaveBeenCalledTimes(1);
  });
  it("cancelFn は、元のローダーを呼んだ後なら透過し、その前なら何もしない", async () => {
    const { orig, cancel } = mk();
    const out = guardWadouriLoader(orig, () => false, async () => undefined)(XA);
    out.cancelFn?.();
    expect(cancel).not.toHaveBeenCalled();
    await out.promise;
    out.cancelFn?.();
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
