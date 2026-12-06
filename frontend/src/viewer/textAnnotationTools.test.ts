/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const prompt = vi.fn();
vi.mock("./textAnnotationPrompt", () => ({ promptAnnotationText: (...a: unknown[]) => prompt(...a) }));

import { isTextAnnotationTool, textAnnotationConfig } from "./textAnnotationTools";

type Cfg = {
  getTextCallback: (done: (t: string) => void) => void;
  changeTextCallback: (data: unknown, evt: unknown, done: (t: string) => void) => void;
};
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => prompt.mockReset());

describe("textAnnotationConfig", () => {
  it("新規: 入力した文字を done に渡す。取り消しは空文字（上流の「作らない」経路）", async () => {
    const cfg = textAnnotationConfig() as unknown as Cfg;
    const done = vi.fn();
    prompt.mockResolvedValueOnce("所見");
    cfg.getTextCallback(done);
    await flush();
    expect(done).toHaveBeenLastCalledWith("所見");
    prompt.mockResolvedValueOnce(null);
    cfg.getTextCallback(done);
    await flush();
    expect(done).toHaveBeenLastCalledWith("");
  });

  it("編集: 初期値は今の文字。取り消しは今の文字のまま、空で確定は空文字", async () => {
    const cfg = textAnnotationConfig() as unknown as Cfg;
    const done = vi.fn();
    prompt.mockResolvedValueOnce(null);
    cfg.changeTextCallback({ data: { text: "前" } }, {}, done);
    await flush();
    expect(prompt).toHaveBeenLastCalledWith("前");
    expect(done).toHaveBeenLastCalledWith("前");
    prompt.mockResolvedValueOnce("");
    cfg.changeTextCallback({ data: { text: "前" } }, {}, done);
    await flush();
    expect(done).toHaveBeenLastCalledWith("");
  });

  it("文字ツールの判定", () => {
    expect(isTextAnnotationTool("Label")).toBe(true);
    expect(isTextAnnotationTool("ArrowAnnotate")).toBe(true);
    expect(isTextAnnotationTool("Length")).toBe(false);
    expect(isTextAnnotationTool(undefined)).toBe(false);
  });
});
