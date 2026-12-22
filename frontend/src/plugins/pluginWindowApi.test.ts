// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeAllPluginWindows, openPluginWindow, openPluginWindowCount } from "./pluginWindowApi";

const win = () => document.querySelector<HTMLElement>(".graphy-plugin-window")!;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { value: 1600, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 900, configurable: true });
});
afterEach(() => closeAllPluginWindows());

describe("プラグイン窓の最大化・最小化", () => {
  it("最大化で画面いっぱいになり、解除で元の位置と大きさに戻る。状態の変化が通知される", () => {
    const h = openPluginWindow({ id: "p", name: "P" }, { title: "T", width: 800, height: 500 });
    const before = { l: win().style.left, t: win().style.top, w: win().style.width, h: win().style.height };
    const seen: boolean[] = [];
    h.onMaximizedChange(seen.push.bind(seen));
    h.maximize();
    expect(h.maximized).toBe(true);
    expect([win().style.left, win().style.top, win().style.width, win().style.height]).toEqual(["8px", "8px", "1584px", "884px"]);
    expect(win().getAttribute("data-maximized")).toBe("true");
    h.maximize(); // 二重に呼んでも、保存した元の位置を壊さない
    h.restore();
    expect(h.maximized).toBe(false);
    expect({ l: win().style.left, t: win().style.top, w: win().style.width, h: win().style.height }).toEqual(before);
    expect(seen).toEqual([true, false]);
  });

  it("タイトルバーの □ とダブルクリックで切り替わる（利用者の操作でも通知される）", () => {
    const h = openPluginWindow({ id: "p", name: "P" }, { title: "T" });
    const seen: boolean[] = [];
    h.onMaximizedChange(seen.push.bind(seen));
    q("plugin-window-maximize").click();
    expect(h.maximized).toBe(true);
    win().querySelector(".graphy-plugin-window__bar")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(h.maximized).toBe(false);
    expect(seen).toEqual([true, false]);
    // ボタン上のダブルクリックは切り替えない
    q("plugin-window-maximize").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(h.maximized).toBe(false);
  });

  it("最大化中はドラッグで動かない。表示サイズの変更に追従する", () => {
    const h = openPluginWindow({ id: "p", name: "P" });
    h.maximize();
    const bar = win().querySelector(".graphy-plugin-window__bar")!;
    bar.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 100, clientY: 20 }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400, clientY: 300 }));
    expect(win().style.left).toBe("8px");
    Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
    window.dispatchEvent(new Event("resize"));
    expect(win().style.width).toBe("1184px");
  });

  it("最小化で窓が隠れ札が出る。札を押すと戻る。最小化中も DOM は残る", () => {
    const h = openPluginWindow({ id: "p", name: "P" }, { title: "解析窓" });
    const body = h.container;
    const mark = document.createElement("i");
    body.appendChild(mark);
    h.minimize();
    expect(h.minimized).toBe(true);
    expect(win().style.display).toBe("none");
    expect(q("plugin-window-chip").textContent).toBe("解析窓");
    expect(body.contains(mark)).toBe(true);
    q("plugin-window-chip").click();
    expect(h.minimized).toBe(false);
    expect(win().style.display).toBe("");
    expect(document.querySelector(".graphy-plugin-window-tray")).toBeNull();
  });

  it("最小化中に最大化・focus すると先に戻る。最小化中の窓を閉じると札も消える。複数の札が並ぶ", () => {
    const a = openPluginWindow({ id: "a", name: "A" }, { title: "A" });
    const b = openPluginWindow({ id: "b", name: "B" }, { title: "B" });
    a.minimize();
    b.minimize();
    expect(document.querySelectorAll('[data-testid="plugin-window-chip"]').length).toBe(2);
    a.maximize();
    expect(a.minimized).toBe(false);
    expect(a.maximized).toBe(true);
    b.close();
    expect(document.querySelector(".graphy-plugin-window-tray")).toBeNull();
    expect(openPluginWindowCount()).toBe(1);
    a.minimize();
    a.focus();
    expect(a.minimized).toBe(false);
  });

  it("負例: 通常の窓の restore() は何もしない。閉じた窓への操作は何も起きない。閉じる確認は従来どおり", () => {
    const h = openPluginWindow({ id: "p", name: "P" }, { width: 700, height: 400 });
    const w0 = win().style.width;
    const fn = vi.fn();
    h.onMaximizedChange(fn);
    h.restore();
    expect(fn).not.toHaveBeenCalled();
    expect(win().style.width).toBe(w0);
    h.setCloseGuard(() => "処理中です");
    q("plugin-window-maximize").click();
    win().querySelector<HTMLElement>(".graphy-plugin-window__close")!.click();
    expect(q("plugin-window-close-guard")).toBeTruthy(); // 最大化中でも確認が出る
    q("plugin-window-close-guard-close").click();
    expect(h.closed).toBe(true);
    h.maximize();
    h.minimize();
    expect(document.querySelector(".graphy-plugin-window-tray")).toBeNull();
  });
});
