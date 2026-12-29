// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReportWithAuthor } from "./reportDefaults";

function backend(settings: Record<string, string>) {
  const puts: unknown[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
    if (String(url).includes("/api/settings")) return json(settings);
    if (init?.method === "PUT") puts.push(JSON.parse(String(init.body)));
    return json({ id: "r1", participants: init?.method === "PUT" ? [{ name: "User A" }] : [] });
  });
  return puts;
}
afterEach(() => vi.unstubAllGlobals());

const req = { patientId: "p", studyInstanceUid: "1.2" };

describe("createReportWithAuthor", () => {
  it("利用者を著者の 1 行目に入れる", async () => {
    const puts = backend({ "operator.name": " User A ", "operator.role": "PHYSICIAN", "operator.affiliation": "Lab" });
    const r = await createReportWithAuthor(req);
    expect(puts).toEqual([{ participants: [{ name: "User A", staffRole: "PHYSICIAN", participationType: "AUTHOR", organization: "Lab" }] }]);
    expect(r.participants).toHaveLength(1);
  });
  it.each([
    ["名前なし", { "operator.role": "PHYSICIAN" }],
    ["役割が未指定", { "operator.name": "User A" }],
  ])("足さない: %s", async (_n, settings) => {
    const puts = backend(settings as Record<string, string>);
    await createReportWithAuthor(req);
    expect(puts).toEqual([]);
  });
});
