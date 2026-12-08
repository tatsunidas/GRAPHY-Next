// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PointClient, PointContext, RefPoint } from "../viewer/pointBridge";
import { RefPointSection } from "./RefPointSection";
import { useRefPoints } from "./useRefPoints";

vi.mock("../i18n/i18n", () => ({ useI18n: () => ({ t: (k: string) => k }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx: PointContext = { patientKey: "P", forUid: "1.2", studyUid: "s", seriesUid: "r", c: 0, t: 0 };

function fake(points: RefPoint[] | null) {
  return {
    list: vi.fn(async () => (points ? { windowId: "w", points } : null)),
    add: vi.fn(async () => ({ ok: true as const, uid: "n", label: "P2" })),
    remove: vi.fn(async () => true),
    rename: vi.fn(async () => true),
    goto: vi.fn(),
    subscribe: () => () => {},
  } satisfies PointClient;
}

function Harness({ client }: { client: PointClient }) {
  const refPoints = useRefPoints(ctx, client);
  return <RefPointSection refPoints={refPoints} active={false} onToggle={() => {}} />;
}

let cleanup = () => {};
afterEach(() => cleanup());
async function mount(client: PointClient) {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  await act(async () => root.render(<Harness client={client} />));
  cleanup = () => {
    act(() => root.unmount());
    el.remove();
  };
  const q = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  return { q, click: (id: string) => act(async () => q(id)!.click()) };
}

describe("RefPointSection", () => {
  it("2D 窓が無ければ理由を出す", async () => {
    const { q } = await mount(fake(null));
    expect(q("viewer3d-point-note")?.textContent).toBe("refPoint.no2d");
  });

  it("行のクリックで 2D へ移動を頼み、削除も頼む", async () => {
    const client = fake([{ uid: "a", label: "P1", lps: [1, 2, 3], visible: true, locked: false }]);
    const { q, click } = await mount(client);
    expect(q("viewer3d-point-note")).toBeNull();
    await click("viewer3d-point-go");
    expect(client.goto).toHaveBeenCalledWith(ctx, [1, 2, 3], "a");
    await click("viewer3d-point-delete");
    expect(client.remove).toHaveBeenCalledWith("w", ctx, "a");
  });
});
