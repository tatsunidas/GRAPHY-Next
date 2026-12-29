// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 画像生成と音声ファイルの DOM の煙テスト。本体の口は偽物を渡す。
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const resolved = { ok: true, label: "P", model: "m", hasApiKey: true, thisPc: false, endpointHost: "h.example", providerId: "p", kind: "openai" };
const bridge = {
  aiResolve: vi.fn(async () => resolved),
  aiImageGenerate: vi.fn(async () => ({ ok: true as const, image: { base64: "R0VO", mimeType: "image/png" }, provenance: { providerId: "p", kind: "openai", model: "gen-m", endpointHost: "h.example" } })),
  aiTranscribe: vi.fn(async () => ({ ok: true as const, text: " 所見です " })),
};
vi.mock("../desktopBridge", () => ({ desktop: () => bridge }));
vi.mock("./imageGen", async (orig) => ({ ...(await orig<Record<string, unknown>>()), annotateGenerated: async () => "data:image/png;base64,QU5O" }));

import { ImageGenPanel } from "./ImageGenPanel";
import { AudioFileChip, audioMime, formatDuration } from "./AudioFileChip";
import { generatedMeta } from "./imageGen";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const t = (k: string) => k;
let host: HTMLElement;
let root: Root;
const q = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const render = async (el: React.ReactElement) => { await act(async () => root.render(el)); await flush(); };
const click = async (id: string) => { await act(async () => q(id)!.click()); await flush(); await flush(); };
const image = (origin: "file" | "display") => ({ base64: "QUJD", mimeType: "image/png", url: "data:image/png;base64,QUJD", origin, ...(origin === "display" ? { source: { studyUid: "1.2", seriesUid: "1.3", sopUid: "1.4", sopClassUid: "1.5", frame: 2 } } : {}) });

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  bridge.aiImageGenerate.mockClear();
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("画像を作る", () => {
  it("指示が無い・2 枚あるときは押せない", async () => {
    await render(createElement(ImageGenPanel, { images: [image("file")], instruction: " ", busy: false, t }));
    expect((q("assistant-imagegen-run") as HTMLButtonElement).disabled).toBe(true);
    await render(createElement(ImageGenPanel, { images: [image("file"), image("file")], instruction: "x", busy: false, t }));
    expect((q("assistant-imagegen-run") as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.aiImageGenerate).not.toHaveBeenCalled();
  });

  it("出所を添えて呼び、注意書きつきの画像を出す。ファイルが元なら DICOM 保存は押せない。添付を外しても結果は残る", async () => {
    await render(createElement(ImageGenPanel, { images: [image("file")], instruction: "描き直して", busy: false, t }));
    await click("assistant-imagegen-run");
    expect(bridge.aiImageGenerate).toHaveBeenCalledWith({ prompt: "描き直して", imageBase64: "QUJD", origin: "file" });
    expect(q("assistant-imagegen-image")!.getAttribute("src")).toBe("data:image/png;base64,QU5O");
    expect((q("assistant-imagegen-dicom") as HTMLButtonElement).disabled).toBe(true);
    await render(createElement(ImageGenPanel, { images: [], instruction: "", busy: false, t }));
    expect(q("assistant-imagegen-result")).not.toBeNull();
    await click("assistant-imagegen-discard");
    expect(q("assistant-imagegen")).toBeNull();
  });

  it("元が表示中の画像なら DICOM 保存が押せる。来歴は元の画像の参照と指示", async () => {
    await render(createElement(ImageGenPanel, { images: [image("display")], instruction: "p", busy: false, t }));
    await click("assistant-imagegen-run");
    expect((q("assistant-imagegen-dicom") as HTMLButtonElement).disabled).toBe(false);
    const meta = generatedMeta(image("display").source!, { providerId: "p", kind: "openai", model: "gen-m", endpointHost: "h.example" }, new Date("2026-12-29T00:00:00Z"), "p".repeat(2000));
    expect(meta).toMatchObject({ studyInstanceUid: "1.2", sourceSopClassUid: "1.5", sourceSopInstanceUid: "1.4", sourceFrameNumber: 2, containsPatientText: false });
    expect(meta.derivationDescription).toContain("model=gen-m");
    expect(meta.derivationDescription.length).toBeLessThanOrEqual(1024);
  });
});

describe("音声ファイル", () => {
  it("送り先を出し、［文字にする］で結果を入力へ渡す（自動では呼ばない）", async () => {
    const onText = vi.fn();
    const onClose = vi.fn();
    await render(createElement(AudioFileChip, { pick: { file: new File(["x"], "memo.wav") }, t, onText, onClose }));
    expect(bridge.aiTranscribe).not.toHaveBeenCalled();
    expect(q("assistant-audio-dest")!.textContent).toBe("assistant.audio.dest");
    await click("assistant-audio-run");
    await vi.waitFor(() => expect(onText).toHaveBeenCalledWith("所見です"));
    expect(bridge.aiTranscribe).toHaveBeenCalledWith({ audio: { base64: "eA==", mimeType: "audio/wav" } });
    expect(onClose).toHaveBeenCalled();
  });

  it("MIME は拡張子を優先し、長さは分:秒", () => {
    expect(audioMime("a.M4A", "audio/x-m4a")).toBe("audio/mp4");
    expect(formatDuration(42.4)).toBe("0:42");
  });
});
