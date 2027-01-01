/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 画素の間隔を利用者に入力してもらうダイアログ（React の外から呼ぶので DOM で組む）。
 * 欄は空で始める（1 を入れておくと、そのまま通してしまう）。「直す…」からは保存した値を入れて開く。
 */
import { tOutsideReact } from "../i18n/i18n";
import { formatSpacingMm, parseSpacingMm, type PixelSpacingMm } from "./volumeEligibility";

export interface SpacingDialogOptions {
  /** 位置の情報から読んだスライス間隔（mm）。読めなければ null。 */
  sliceSpacing: number | null;
  /** 直すときの今の値。 */
  initial?: PixelSpacingMm | null;
  /** どのシリーズか（複数のシリーズを読むときに区別する）。 */
  seriesLabel?: string;
}

let queue: Promise<unknown> = Promise.resolve();

/** やめる・Esc は null。同時に呼ばれたら 1 つずつ出す。 */
export function promptPixelSpacing(opts: SpacingDialogOptions): Promise<PixelSpacingMm | null> {
  const next = queue.then(() => show(opts));
  queue = next.catch(() => undefined);
  return next;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, css: string, text?: string, testid?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  e.style.cssText = css;
  if (text !== undefined) e.textContent = text;
  if (testid) e.setAttribute("data-testid", testid);
  return e;
}

function show(opts: SpacingDialogOptions): Promise<PixelSpacingMm | null> {
  return new Promise((resolve) => {
    const t = (k: string) => tOutsideReact(k);
    const back = el("div", "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;", undefined, "spacing-dialog");
    const box = el("div", "background:#fff;color:#222;border-radius:8px;padding:16px 18px;width:460px;max-width:94vw;max-height:94vh;overflow:auto;box-shadow:0 8px 28px rgba(0,0,0,.35);font:13px/1.6 system-ui,sans-serif;");
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    const title = el("div", "font-weight:600;font-size:15px;margin-bottom:6px;", t("volumeSpacing.dialog.title"), "spacing-dialog-title");
    box.append(title);
    if (opts.seriesLabel) box.append(el("div", "color:#667;margin-bottom:4px;", opts.seriesLabel, "spacing-dialog-series"));
    box.append(el("div", "margin-bottom:10px;", t("volumeSpacing.dialog.text")));

    const field = (label: string, testid: string, initial: number | undefined) => {
      const row = el("label", "display:flex;align-items:center;gap:8px;margin-bottom:6px;");
      row.append(el("span", "width:130px;", label));
      const input = el("input", "width:110px;font:14px system-ui,sans-serif;padding:5px;border:1px solid #cdd5de;border-radius:5px;", undefined, testid);
      input.type = "text";
      input.inputMode = "decimal";
      input.autocomplete = "off";
      input.value = initial === undefined ? "" : formatSpacingMm(initial);
      row.append(input, el("span", "color:#667;", t("volumeSpacing.dialog.unit")));
      box.append(row);
      return input;
    };
    const col = field(t("volumeSpacing.dialog.col"), "spacing-col", opts.initial?.col);
    const row = field(t("volumeSpacing.dialog.row"), "spacing-row", opts.initial?.row);

    const slice = el("div", "display:flex;align-items:center;gap:8px;margin-bottom:10px;");
    slice.append(
      el("span", "width:130px;", t("volumeSpacing.dialog.slice")),
      el("span", "width:122px;font-size:14px;", opts.sliceSpacing === null ? "—" : formatSpacingMm(opts.sliceSpacing), "spacing-slice"),
      el("span", "color:#667;", t("volumeSpacing.dialog.sliceUnit")),
    );
    box.append(slice);
    box.append(el("div", "color:#556;font-size:12px;", t("volumeSpacing.dialog.note1")));
    box.append(el("div", "color:#556;font-size:12px;margin-bottom:12px;", t("volumeSpacing.dialog.note2")));

    const buttons = el("div", "display:flex;justify-content:flex-end;gap:8px;");
    const button = (label: string, testid: string, primary: boolean) => {
      const b = el("button", `border:1px solid ${primary ? "#ff6900" : "#cdd5de"};background:${primary ? "#ff6900" : "#fff"};color:${primary ? "#fff" : "#333"};border-radius:5px;padding:5px 18px;cursor:pointer;font-size:13px;`, label, testid);
      b.type = "button";
      return b;
    };
    const cancel = button(t("volumeSpacing.dialog.cancel"), "spacing-cancel", false);
    const ok = button(t("volumeSpacing.dialog.open"), "spacing-open", true);
    buttons.append(cancel, ok);
    box.append(buttons);
    back.append(box);

    const value = (): PixelSpacingMm | null => {
      const c = parseSpacingMm(col.value);
      const r = parseSpacingMm(row.value);
      return c === null || r === null ? null : { row: r, col: c };
    };
    const sync = () => {
      ok.disabled = value() === null;
      ok.style.opacity = ok.disabled ? "0.45" : "1";
      ok.style.cursor = ok.disabled ? "default" : "pointer";
    };
    col.addEventListener("input", sync);
    row.addEventListener("input", sync);

    const close = (v: PixelSpacingMm | null) => {
      back.remove();
      resolve(v);
    };
    ok.addEventListener("click", () => {
      const v = value();
      if (v) close(v);
    });
    cancel.addEventListener("click", () => close(null));
    // 画面のショートカットに文字入力を奪わせない。
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close(null);
      else if (e.key === "Enter" && !e.isComposing && e.target !== cancel) {
        e.preventDefault();
        const v = value();
        if (v) close(v);
      }
    });
    sync();
    document.body.append(back);
    col.focus();
  });
}
