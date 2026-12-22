// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@cornerstonejs/core", () => ({
  imageLoader: { loadAndCacheImage: vi.fn(async () => ({ color: false, columns: 2, rows: 2, getPixelData: () => new Int16Array([0, 100, 200, 300]), windowCenter: 150, windowWidth: 300 })) },
  utilities: { loadImageToCanvas: vi.fn(async () => undefined) },
}));
vi.mock("./cornerstoneSetup", () => ({ ensureCornerstoneInitialized: async () => undefined }));
vi.mock("./pixelCalibration", () => ({ getModalityCalibration: () => ({ scale: 1, offset: 0 }) }));

import { imageLoader } from "@cornerstonejs/core";
import { I18nProvider } from "../i18n/i18n";
import { FourDNavigator } from "./FourDNavigator";
import type { SeriesLayout } from "./seriesLayout";

const layout: SeriesLayout = {
  nZ: 3,
  nC: 2,
  nT: 2,
  tLabels: ["動脈相", "門脈相"],
  zStack: (c, t) => [0, 1, 2].map((z) => `c${c}t${t}z${z}`),
  hasImage: (_c, t, z) => !(t === 1 && z === 2),
};

// jsdom には canvas が無いので、描画の呼び出しだけ受ける偽物にする。
HTMLCanvasElement.prototype.getContext = (() => ({ putImageData: () => undefined, fillRect: () => undefined, drawImage: () => undefined, fillStyle: "" })) as never;
(globalThis as { ImageData?: unknown }).ImageData = class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} };

let host: HTMLDivElement | null = null;
afterEach(() => {
  host?.remove();
  host = null;
});

function mount(props: Partial<Parameters<typeof FourDNavigator>[0]> = {}) {
  host = document.createElement("div");
  document.body.appendChild(host);
  const onPick = vi.fn();
  const onPickRow = vi.fn();
  const onCChange = vi.fn();
  act(() => {
    createRoot(host!).render(
      <I18nProvider>
        <FourDNavigator layout={layout} c={0} curZ={0} curT={0} onCChange={onCChange} onPick={onPick} onPickRow={onPickRow} {...props} />
      </I18nProvider>,
    );
  });
  return { onPick, onPickRow, onCChange };
}

describe("FourDNavigator（DOM）", () => {
  it("行・列・欠けを出し、押すと (z, t) を返す", () => {
    const { onPick, onPickRow, onCChange } = mount();
    expect(host!.querySelectorAll('[data-testid="fourd-cell"]')).toHaveLength(6);
    const missing = host!.querySelectorAll('[data-testid="fourd-cell"][data-missing="1"]');
    expect(missing).toHaveLength(1);
    expect((missing[0] as HTMLElement).dataset.t).toBe("1");
    expect((missing[0] as HTMLElement).dataset.z).toBe("2");
    expect([...host!.querySelectorAll('[data-testid="fourd-row-label"]')].map((e) => e.textContent)).toEqual(["T1動脈相", "T2門脈相"]);

    act(() => (host!.querySelector('[data-testid="fourd-cell"][data-t="1"][data-z="1"]') as HTMLElement).click());
    expect(onPick).toHaveBeenCalledWith(1, 1);
    act(() => (host!.querySelector('[data-testid="fourd-row-label"][data-t="1"]') as HTMLElement).click());
    expect(onPickRow).toHaveBeenCalledWith(1);

    const sel = host!.querySelector('[data-testid="fourd-c-select"]') as HTMLSelectElement;
    expect(sel.options).toHaveLength(2);
    act(() => {
      sel.value = "1";
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onCChange).toHaveBeenCalledWith(1);
  });

  it("C を切り替えると、同じ位置のセルも新しい画像を読み直す", async () => {
    const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    const root = (() => { host = document.createElement("div"); document.body.appendChild(host); return createRoot(host); })();
    const render = (c: number) =>
      act(() => {
        root.render(
          <I18nProvider>
            <FourDNavigator layout={layout} c={c} curZ={0} curT={0} onCChange={() => undefined} onPick={() => undefined} onPickRow={() => undefined} />
          </I18nProvider>,
        );
      });
    render(0);
    await flush();
    const load = imageLoader.loadAndCacheImage as unknown as { mock: { calls: string[][] } };
    expect(load.mock.calls.some((a) => a[0] === "c0t0z0")).toBe(true);
    expect(load.mock.calls.some((a) => a[0] === "c1t0z0")).toBe(false);
    render(1);
    await flush();
    expect(load.mock.calls.some((a) => a[0] === "c1t0z0")).toBe(true);
  });

  it("刻みで列が減る。C が 1 つなら C 欄を出さない", () => {
    mount({ layout: { ...layout, nC: 1 } });
    expect(host!.querySelector('[data-testid="fourd-c-select"]')).toBeNull();
    const step = host!.querySelector('[data-testid="fourd-step-select"]') as HTMLSelectElement;
    act(() => {
      step.value = "2";
      step.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host!.querySelectorAll('[data-testid="fourd-cell"]')).toHaveLength(4);
  });
});
