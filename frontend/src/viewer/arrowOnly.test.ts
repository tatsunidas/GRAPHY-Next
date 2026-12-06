import { beforeEach, describe, expect, it, vi } from "vitest";

const prompt = vi.fn();
vi.mock("./textAnnotationPrompt", () => ({ promptAnnotationText: (...a: unknown[]) => prompt(...a) }));

import { installArrowOnly } from "./textAnnotationTools";
import { ARROW_ONLY_MARK } from "./roiKind";
import { buildAnnotationData, buildSaveFile, parseSaveFile, toSavedRoi, type AnnotationLike, type RoiSaveContext } from "./roiPersistence";

const flush = () => new Promise((r) => setTimeout(r, 0));
const IMAGE_ID = "wadouri:x";
const ctx: RoiSaveContext = { sopOf: () => "1.2.3", metaOf: () => undefined, ct: { c: 0, t: 0, studyUid: "1", seriesUid: "2" } };
const arrow = (text: string | undefined, tool = "ArrowAnnotate"): AnnotationLike => ({
  annotationUID: "u1",
  metadata: { toolName: tool, referencedImageId: IMAGE_ID },
  data: { text, handles: { points: [[0, 0, 0], [10, 5, 0]] } },
});

function fakeTool() {
  const ann = { data: { text: undefined as string | undefined, label: undefined as string | undefined }, invalidated: false };
  const instance = {
    configuration: { getTextCallback: undefined as unknown as (d: (t: string) => void) => void },
    editData: { annotation: ann, viewportIdsToRender: [] as string[] },
  };
  installArrowOnly(instance);
  return { instance, ann };
}

beforeEach(() => prompt.mockReset());

describe("installArrowOnly（矢印: 空で決定したら矢だけ残す）", () => {
  it("取り消し・Esc（null）は done('')＝上流が矢を消す", async () => {
    const { instance } = fakeTool();
    const done = vi.fn();
    prompt.mockResolvedValueOnce(null);
    instance.configuration.getTextCallback(done);
    await flush();
    expect(done).toHaveBeenCalledWith("");
  });

  it("文字ありはそのまま渡す。入力欄には矢印用の説明を出す", async () => {
    const { instance } = fakeTool();
    const done = vi.fn();
    prompt.mockResolvedValueOnce("病変");
    instance.configuration.getTextCallback(done);
    await flush();
    expect(done).toHaveBeenCalledWith("病変");
    expect(prompt).toHaveBeenCalledWith("", { hintKey: "textAnnotation.hint.arrow" });
  });

  it("空で決定: 上流を通す目印を渡し、そのあと矢の文字を空へ戻す（editData が捨てられた後でも）", async () => {
    const { instance, ann } = fakeTool();
    const done = vi.fn((t: string) => {
      ann.data.text = t; // 上流が文字を入れる
      ann.data.label = t;
    });
    prompt.mockResolvedValueOnce("");
    instance.configuration.getTextCallback(done);
    (instance as { editData: unknown }).editData = null; // 上流は呼んだ直後に editData を捨てる
    await flush();
    expect(done).toHaveBeenCalledWith(ARROW_ONLY_MARK);
    expect(done.mock.calls[0][0]).not.toBe("");
    expect(ann.data.text).toBe("");
    expect(ann.data.label).toBe("");
    expect(ann.invalidated).toBe(true);
  });
});

describe("矢印の保存・復元", () => {
  it("文字なしの矢は保存される（text は付かない）。目印は残らない", () => {
    expect(toSavedRoi(arrow(""), ctx)).toMatchObject({ tool: "ArrowAnnotate", points: [[0, 0, 0], [10, 5, 0]] });
    expect(toSavedRoi(arrow(""), ctx)!.text).toBeUndefined();
    expect(toSavedRoi(arrow(undefined), ctx)).not.toBeNull();
    expect(toSavedRoi(arrow(ARROW_ONLY_MARK), ctx)!.text).toBeUndefined();
  });
  it("文字ありの矢は文字つきで保存され、日本語も往復する", () => {
    const s = toSavedRoi(arrow("病変 🔍"), ctx)!;
    expect(s.text).toBe("病変 🔍");
    const d = buildAnnotationData(s) as { text?: string; handles: { textBox: unknown } };
    expect(d.text).toBe("病変 🔍");
    expect(d.handles.textBox).toBeTruthy();
  });
  it("文字なしの矢の復元: text は無いが textBox の入れ物はある（あとで文字を足しても描画が落ちない）", () => {
    const s = toSavedRoi(arrow(""), ctx)!;
    const d = buildAnnotationData(s) as { text?: string; handles: { textBox: unknown } };
    expect(d.text).toBeUndefined();
    expect(d.handles.textBox).toBeTruthy();
  });
  it("負例: Label は文字が空なら従来どおり保存しない（004 の仕様）", () => {
    expect(toSavedRoi(arrow("", "Label"), ctx)).toBeNull();
    expect(toSavedRoi(arrow("  ", "Label"), ctx)).toBeNull();
    expect(toSavedRoi(arrow("所見", "Label"), ctx)!.text).toBe("所見");
  });
  it("保存ファイルの読み込み（parseRoiFile）でも文字なしの矢が落ちない", () => {
    const s = toSavedRoi(arrow(""), ctx)!;
    const parsed = parseSaveFile(JSON.stringify(buildSaveFile([s])));
    expect(parsed.rois).toHaveLength(1);
    expect(parsed.rois[0].text).toBeUndefined();
  });
});
