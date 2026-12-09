/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * テキスト注釈（Label＝文字だけ／ArrowAnnotate＝矢印付き）のツール設定と編集。
 *
 * <p>上流は文字を `prompt()` で受けるが Electron は `prompt()` を持たないので、`getTextCallback` /
 * `changeTextCallback` を本体の入力欄（{@link promptAnnotationText}）へ差し替える。
 * 上流の「文字が空なら作らない」の経路に合わせ、取り消しも空も `done("")` で返す。
 *
 * <p>🔴 `LabelTool` は上流に編集の経路が無い（`changeTextCallback` は未使用・`doubleClickCallback` 無し）ので、
 * {@link installLabelEdit} がインスタンスへ `doubleClickCallback` を差し込む（`roiInteriorGrab` と同じ流儀）。
 * `@cornerstonejs/tools` を上げたら `textAnnotationTools.test.ts` と実機スパイク `textAnnotationCheck.ts` を回す。
 */
import { ArrowAnnotateTool, LabelTool, annotation as csAnnotation } from "@cornerstonejs/tools";
import { triggerAnnotationRenderForViewportIds } from "@cornerstonejs/tools/utilities";
import { promptAnnotationText } from "./textAnnotationPrompt";
import { ARROW_ONLY_MARK } from "./roiKind";
import { getRoiMaskMeta } from "./roiMaskStore";
import { getRoiStatsDisplay, nameToShow } from "./roiStatsDisplay";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 文字を持つ注釈ツール名（小文字で比べる）。 */
const TEXT_TOOLS = new Set([LabelTool.toolName.toLowerCase(), ArrowAnnotateTool.toolName.toLowerCase()]);

export function isTextAnnotationTool(toolName: string | undefined): boolean {
  return TEXT_TOOLS.has((toolName ?? "").toLowerCase());
}

/** `addTool(name, config)` に渡す設定。入力欄で文字を受ける。 */
export function textAnnotationConfig(): Record<string, unknown> {
  return {
    getTextCallback: (done: (t: string) => void) => {
      void promptAnnotationText("").then((v) => done(v ?? ""));
    },
    changeTextCallback: (data: Any, _evt: unknown, done: (t: string) => void) => {
      const cur = String(data?.data?.text ?? "");
      // 取り消しは今の文字のまま（空で確定したときだけ消す）。
      void promptAnnotationText(cur).then((v) => done(v === null ? cur : v));
    },
  };
}

/**
 * Label の編集（ダブルクリック）。位置の近くの注釈を探し、入力欄で文字を変える。空で確定したら消す。
 * 取り消しでは何も変えない。
 */
export function installLabelEdit(instance: Any): void {
  if (!instance || instance.__graphyLabelEdit) return;
  instance.__graphyLabelEdit = true;
  const edit = (evt: Any) => {
    const detail = evt?.detail;
    const element = detail?.element as HTMLElement | undefined;
    const canvas = detail?.currentPoints?.canvas;
    const viewportId = detail?.viewportId as string | undefined;
    if (!element || !canvas) return;
    let annotations: Any[] = [];
    try {
      annotations = (csAnnotation.state as Any).getAnnotations(instance.getToolName(), element) ?? [];
      annotations = instance.filterInteractableAnnotationsForElement?.(element, annotations) ?? annotations;
    } catch {
      return;
    }
    const hit = annotations.find((a) => {
      try {
        return instance.isPointNearTool(element, a, canvas, 6);
      } catch {
        return false;
      }
    });
    if (!hit) return;
    const before = String(hit.data?.text ?? "");
    void promptAnnotationText(before).then((v) => {
      if (v === null || v === before) return;
      if (v === "") {
        try {
          (csAnnotation.state as Any).removeAnnotation(hit.annotationUID);
        } catch {
          /* 既に消えている */
        }
      } else {
        hit.data.text = v;
        hit.data.label = v;
        hit.invalidated = true;
      }
      try {
        if (viewportId) triggerAnnotationRenderForViewportIds([viewportId]);
      } catch {
        /* 再描画に失敗しても文字は変わっている */
      }
    });
  };
  instance.doubleClickCallback = edit;
  // タッチのダブルタップ。
  const tap = instance.touchTapCallback;
  instance.touchTapCallback = (evt: Any) => {
    if (evt?.detail?.taps === 2) edit(evt);
    else if (typeof tap === "function") tap.call(instance, evt);
  };
}

/**
 * 矢印注釈を「文字を空で決定したら矢だけ残す」にする。取り消し・Esc は従来どおり矢ごと消す。
 *
 * <p>上流の `_endCallback` は `getTextCallback` が空を返すと矢を消す（描画は文字が空でも矢を描く）。
 * 空の決定のときだけ、上流の `!text` を通す目印（{@link ARROW_ONLY_MARK}）を渡し、すぐ空へ戻す。
 * 🔴 `_endCallback` は `getTextCallback` を呼んだ直後に `editData` を捨てる（入力欄は非同期）ので、
 * 矢は**呼ばれた瞬間に**控える。`@cornerstonejs/tools` を上げたら `textAnnotationTools.test.ts` と実機スパイクを回す。
 */

export function installArrowOnly(instance: Any): void {
  if (!instance || instance.__graphyArrowOnly) return;
  instance.__graphyArrowOnly = true;
  instance.configuration.getTextCallback = (done: (t: string) => void) => {
    const ann = instance.editData?.annotation as Any;
    const viewportIds = (instance.editData?.viewportIdsToRender ?? []) as string[];
    void promptAnnotationText("", { hintKey: "textAnnotation.hint.arrow" }).then((v) => {
      if (v === null) return done(""); // 取り消し・Esc: 上流が矢を消す
      if (v !== "" || !ann) return done(v ?? "");
      done(ARROW_ONLY_MARK); // 空の決定: 上流の「文字が空なら消す」を通し、すぐ空へ戻す（同期）
      if (ann.data) {
        ann.data.text = "";
        ann.data.label = "";
      }
      ann.invalidated = true;
      try {
        triggerAnnotationRenderForViewportIds(viewportIds);
      } catch {
        /* 再描画に失敗しても文字は空に戻っている */
      }
    });
  };
}

/**
 * 文字なしの矢に ROI 名を出す（「ROI 名を表示」ON か「名前のみ」のとき。名前が空なら何も出さない。文字ありの矢は文字だけ）。
 *
 * <p>上流の矢印は `data.text` があるときだけ文字ボックスを描く。描画の直前に、文字が空の矢の `data.text` へ名前を一時的に入れ、
 * 描き終えたら**同期で必ず空へ戻す**（`try/finally`）。保存・ROI マネージャ・コピーは描画の外で `data.text` を読むので、名前は漏れない。
 * `@cornerstonejs/tools` を上げたら `textAnnotationTools.test.ts` と実機スパイクを回す。
 */
export function installArrowName(instance: Any): void {
  if (!instance || instance.__graphyArrowName || typeof instance.renderAnnotation !== "function") return;
  instance.__graphyArrowName = true;
  const orig = instance.renderAnnotation as (...a: unknown[]) => unknown;
  instance.renderAnnotation = (enabledElement: Any, svgDrawingHelper: unknown) => {
    const touched: Array<{ data: Any }> = [];
    try {
      const display = getRoiStatsDisplay();
      if (display.placement === "beside") {
        const element = enabledElement?.viewport?.element as HTMLElement | undefined;
        const anns = (element ? (csAnnotation.state as Any).getAnnotations(instance.getToolName(), element) : []) as Any[];
        for (const a of anns ?? []) {
          if (!a?.data || a.data.text) continue; // 文字ありの矢は文字だけ
          const name = nameToShow(display, getRoiMaskMeta(a.annotationUID)?.label);
          if (!name) continue;
          a.data.text = name;
          touched.push(a);
        }
      }
    } catch {
      /* 名前が取れなくても矢は描く */
    }
    try {
      return orig.call(instance, enabledElement, svgDrawingHelper);
    } finally {
      for (const a of touched) a.data.text = "";
    }
  };
}
