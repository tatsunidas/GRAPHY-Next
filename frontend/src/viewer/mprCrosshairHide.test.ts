import { describe, expect, it, vi } from "vitest";
import { CrosshairsTool } from "@cornerstonejs/tools";
import { hideableCrosshairs, setMprCrosshairLinesHidden } from "./mpr";

describe("十字線の線を消している間の当たり判定", () => {
  it("消している間は線も丸も掴まない。上流の判定は呼び続ける。出せば元に戻る", () => {
    const annotation = { data: { handles: { activeOperation: 1 as number | null }, activeViewportIds: ["a"] } };
    const near = vi.fn(() => true);
    const tool = { _pointNearTool: near as (...a: unknown[]) => boolean, getHandleNearImagePoint: (() => "handle") as (...a: unknown[]) => unknown };
    hideableCrosshairs(tool);
    expect([tool._pointNearTool(null, annotation), tool.getHandleNearImagePoint()]).toEqual([true, "handle"]);
    expect(annotation.data.handles.activeOperation).toBe(1);
    setMprCrosshairLinesHidden("no-such-group", [], true);
    expect([tool._pointNearTool(null, annotation), tool.getHandleNearImagePoint()]).toEqual([false, undefined]);
    expect(near).toHaveBeenCalledTimes(2);
    expect([annotation.data.handles.activeOperation, annotation.data.activeViewportIds]).toEqual([null, []]);
    setMprCrosshairLinesHidden("no-such-group", [], false);
    expect(tool._pointNearTool(null, annotation)).toBe(true);
  });
  it("差し替える先が上流に在る", () => {
    const real = new CrosshairsTool() as unknown as Record<string, unknown>;
    expect(typeof real._pointNearTool).toBe("function");
    expect(typeof real.getHandleNearImagePoint).toBe("function");
    expect(() => hideableCrosshairs({})).toThrow();
  });
});
