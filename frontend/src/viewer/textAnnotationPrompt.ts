/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * テキスト注釈の文字を入力する小さなダイアログ。
 *
 * <p>上流の文字ツール（Label・ArrowAnnotate）は文字を `window.prompt()` で受けるが、**Electron は
 * `prompt()` を持たない**ので、デスクトップでは何も起きない。そのため本体の入力欄に差し替える
 * （{@link ./textAnnotationTools}）。DOM は 1 つだけ（開いている間の再入は前のものを取り消す）。
 *
 * <p>**1 行だけ**: 上流の文字ツールは文字を 1 行で描く（改行は空白に潰れる）ので、改行は入力させない
 * （貼り付けた改行は空白に置き換える）。
 *
 * 戻り値: 取り消し・Esc → `null`／決定 → 前後の空白を除いた文字（空白だけなら `""`）。
 */
import { tOutsideReact } from "../i18n/i18n";

const oneLine = (v: string): string => v.replace(/\s*[\r\n]+\s*/g, " ").trim();

let current: { close: (v: string | null) => void } | null = null;

/** `hintKey`: 下の説明文の i18n キー（既定は「空のまま確定すると注釈は作られません」）。矢印は「空のままなら矢だけ残る」を出す。 */
export function promptAnnotationText(initial = "", opts: { hintKey?: string } = {}): Promise<string | null> {
  // 2 つ同時には開かない（前のものは取り消す）。
  current?.close(null);
  return new Promise<string | null>((resolve) => {
    const t = (k: string) => tOutsideReact(k);
    const back = document.createElement("div");
    back.setAttribute("data-testid", "text-annotation-dialog");
    back.style.cssText =
      "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center;";
    const box = document.createElement("div");
    box.setAttribute("role", "dialog");
    box.style.cssText =
      "background:#fff;color:#222;border-radius:8px;padding:14px 16px;width:360px;max-width:92vw;box-shadow:0 8px 28px rgba(0,0,0,.35);font:13px sans-serif;";
    const title = document.createElement("div");
    title.textContent = t("textAnnotation.title");
    title.style.cssText = "font-weight:600;margin-bottom:8px;";
    const input = document.createElement("input");
    input.setAttribute("data-testid", "text-annotation-input");
    input.type = "text";
    input.value = initial;
    input.style.cssText = "width:100%;box-sizing:border-box;font:14px sans-serif;padding:6px;border:1px solid #cdd5de;border-radius:5px;";
    const hint = document.createElement("div");
    hint.textContent = t(opts.hintKey ?? "textAnnotation.hint");
    hint.style.cssText = "color:#667;font-size:11px;margin:4px 0 10px;";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;justify-content:flex-end;gap:8px;";
    const mk = (id: string, label: string, primary: boolean) => {
      const b = document.createElement("button");
      b.type = "button";
      b.setAttribute("data-testid", id);
      b.textContent = label;
      b.style.cssText =
        "border:1px solid " + (primary ? "#ff6900" : "#cdd5de") + ";background:" + (primary ? "#ff6900" : "#fff") +
        ";color:" + (primary ? "#fff" : "#333") + ";border-radius:5px;padding:4px 14px;cursor:pointer;font-size:13px;";
      return b;
    };
    const cancel = mk("text-annotation-cancel", t("textAnnotation.cancel"), false);
    const ok = mk("text-annotation-ok", t("textAnnotation.ok"), true);
    row.append(cancel, ok);
    box.append(title, input, hint, row);
    back.append(box);

    let done = false;
    const close = (v: string | null) => {
      if (done) return;
      done = true;
      back.remove();
      if (current && current.close === close) current = null;
      resolve(v);
    };
    current = { close };
    ok.addEventListener("click", () => close(oneLine(input.value)));
    cancel.addEventListener("click", () => close(null));
    back.addEventListener("mousedown", (e) => {
      if (e.target === back) close(null);
    });
    // ビューアのショートカット（Delete・数字キー・Mod+C など）に文字入力を奪わせない。
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        close(null);
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        close(oneLine(input.value));
      }
    });
    box.addEventListener("keyup", (e) => e.stopPropagation());
    document.body.append(back);
    input.focus();
    input.select();
  });
}
