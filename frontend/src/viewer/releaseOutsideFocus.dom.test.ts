// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { releaseOutsideFocus } from "./roiInteriorGrab";

afterEach(() => { document.body.innerHTML = ""; });

function setup(outside: string, inside = "") {
  document.body.innerHTML = `${outside}<div id="vp">${inside}</div>`;
  return document.getElementById("vp")!;
}
const focus = (sel: string) => {
  const el = document.querySelector<HTMLElement>(sel)!;
  el.focus();
  expect(document.activeElement).toBe(el);
  return el;
};

describe("releaseOutsideFocus", () => {
  it.each([
    ['<input id="x" type="text">'],
    ['<input id="x" type="number">'],
    ['<textarea id="x"></textarea>'],
    ['<select id="x"><option>a</option></select>'],
  ])("画像の外の %s の焦点を外す", (html) => {
    const vp = setup(html);
    focus("#x");
    releaseOutsideFocus(vp);
    expect(document.activeElement).toBe(document.body);
  });

  it.each([['<button id="x">b</button>'], ['<input id="x" type="range">']])("%s の焦点は変えない", (html) => {
    const vp = setup(html);
    const el = focus("#x");
    releaseOutsideFocus(vp);
    expect(document.activeElement).toBe(el);
  });

  it("画像の上に重ねた入力欄の焦点は変えない", () => {
    const vp = setup("", '<input id="x" type="text">');
    const el = focus("#x");
    releaseOutsideFocus(vp);
    expect(document.activeElement).toBe(el);
  });
});
