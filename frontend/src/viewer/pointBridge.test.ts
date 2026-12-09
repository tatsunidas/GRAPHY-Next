import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanLabel, createPointClient, servePoints, type PointContext, type PointHost } from "./pointBridge";

const ctx: PointContext = { patientKey: "P", forUid: "1.2", studyUid: "s", seriesUid: "r", c: 0, t: 0 };
const host = (over: Partial<PointHost> = {}): PointHost => ({
  list: () => [],
  add: () => ({ ok: true, uid: "u", label: "P1" }),
  remove: () => true,
  rename: () => true,
  goto: () => {},
  ...over,
});
const tick = () => new Promise((r) => setTimeout(r, 50));

describe("pointBridge", () => {
  const closers: (() => void)[] = [];
  afterEach(() => closers.splice(0).forEach((c) => c()));
  const serve = (h: PointHost) => {
    const s = servePoints(h);
    closers.push(s.close);
    return s;
  };

  it("2D 窓が無ければ null、0 件でも答えれば空の一覧", async () => {
    const client = createPointClient(100);
    expect(await client.list(ctx)).toBeNull();
    serve(host());
    expect((await client.list(ctx))?.points).toEqual([]);
  });

  it("追加・削除・名前変更を頼める。壊れた値は 2D に届かない", async () => {
    const add = vi.fn(host().add);
    const rename = vi.fn(() => true);
    serve(host({ add, rename }));
    const client = createPointClient(100);
    const w = (await client.list(ctx))!.windowId;
    expect(await client.add(w, ctx, [1, 2, 3])).toMatchObject({ ok: true, label: "P1" });
    expect(await client.add(w, ctx, [1, NaN, 3])).toMatchObject({ ok: false });
    expect(add).toHaveBeenCalledTimes(1);
    expect(await client.rename(w, ctx, "u", "  x".repeat(100))).toBe(true);
    expect((rename.mock.calls[0] as unknown[])[2]).toHaveLength(64);
    expect(await client.rename(w, ctx, "u", "   ")).toBe(false);
    expect(await client.list({ ...ctx, forUid: "" })).toBeNull();
  });

  it("goto は 3D→2D と 2D→3D の向きだけに届き、2D 窓どうしでは動かさない", async () => {
    const a = vi.fn();
    const b = vi.fn();
    const first = serve(host({ goto: a }));
    serve(host({ goto: b }));
    const client = createPointClient(100);
    const seen: string[] = [];
    client.subscribe((e) => e.type === "goto" && seen.push(e.uid));
    client.goto(ctx, [0, 0, 0], "from3d");
    first.goto(ctx, [0, 0, 0], "from2d");
    await tick();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(["from2d"]);
  });

  it("名前の制御文字は除く", () => {
    expect(cleanLabel("a\nb\u0000")).toBe("a b");
    expect(cleanLabel(3)).toBe("");
  });
});
