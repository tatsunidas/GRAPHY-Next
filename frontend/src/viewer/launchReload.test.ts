/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { describe, expect, it } from "vitest";
import { launchReloadNeeded, type LaunchCtxLike } from "./launchReload";

const ctx = (over: Partial<LaunchCtxLike> = {}): LaunchCtxLike => ({
  study: { studyInstanceUid: "st" },
  series: { seriesInstanceUid: "A" },
  ...over,
});

describe("launchReloadNeeded", () => {
  it("does not reload when the same content is launched again", () => {
    expect(launchReloadNeeded(ctx(), ctx())).toBe(false);
    // メイン画面の起動（c・t なし）は、c=0・t=0 の起動と同じ内容
    expect(launchReloadNeeded(ctx({ c: 0, t: 0 }), ctx())).toBe(false);
  });
  it("reloads for another series, study, range, concat, c, t or phase", () => {
    const part = { study: { studyInstanceUid: "st" }, series: { seriesInstanceUid: "A" } };
    for (const next of [
      ctx({ series: { seriesInstanceUid: "B" } }),
      ctx({ study: { studyInstanceUid: "st2" } }),
      ctx({ series: undefined }),
      ctx({ range: { from: 1, to: 3 } }),
      ctx({ concat: { parts: [part, part] } }),
      ctx({ c: 1 }),
      ctx({ t: 1 }),
      ctx({ phase: { index: 0, total: 3 } }),
    ]) {
      expect(launchReloadNeeded(ctx(), next)).toBe(true);
    }
  });
  it("does nothing before anything is loaded or for a broken context", () => {
    expect(launchReloadNeeded(null, ctx())).toBe(false);
    expect(launchReloadNeeded(ctx(), null)).toBe(false);
    expect(launchReloadNeeded(ctx(), {})).toBe(false);
  });
});
