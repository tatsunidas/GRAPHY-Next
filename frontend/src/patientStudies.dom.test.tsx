// @vitest-environment jsdom
/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 患者を 1 人に決めて検査を引く画面に、別の患者の検査が混ざらないこと。
// 偽物の本体は、実物と同じく患者 ID・氏名を「大文字・小文字を区別しない部分一致」で返す（P1 の検索に P10 と p1 も出る）。
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "./i18n/i18n";
import type { Study } from "./api";
import { DbAdminDialog } from "./dbadmin/DbAdminDialog";
import { ExportDialog } from "./mainscreen/ExportDialog";
import { SendDialog } from "./mainscreen/SendDialog";
import { fetchStudiesOfNameWithoutId, fetchStudiesOfPatient } from "./patientStudies";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const study = (uid: string, patientId: string, patientName: string) => ({
  studyInstanceUid: uid, patientId, patientName, studyDate: "20261130", studyDescription: `desc-${uid}`,
  modality: "CT", numberOfInstances: 1,
});
const STUDIES = [study("one", "P1", "One"), study("ten", "P10", "Ten"), study("lower", "p1", "Lower")];
/** ID が空の患者（匿名化などで消えた）。氏名は部分一致で重なる。 */
const NO_ID = [study("anon", "", "Sam"), study("anon2", "", "Samuel"), study("named", "P2", "Sam")];
/** 本体が持っている検査（テストごとに差し替える）。 */
let stored = STUDIES;

const json = (body: unknown, code = 200) =>
  new Response(JSON.stringify(body), { status: code, headers: { "content-type": "application/json" } });
const contains = (v: string | null, q: string | null) => !q || (v ?? "").toLowerCase().includes(q.toLowerCase());

function fakeHost(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://x");
  if (init?.method === "DELETE") return Promise.resolve(json({ deletedInstances: 0, failedFiles: 2 }));
  if (url.pathname === "/api/studies")
    return Promise.resolve(json(stored.filter((s) =>
      contains(s.patientId, url.searchParams.get("patientId")) && contains(s.patientName, url.searchParams.get("patientName"))
      && !(url.searchParams.get("missingPatientInfo") === "true" && s.patientId && s.patientName))));
  if (url.pathname === "/api/patients")
    return Promise.resolve(json([{ patientId: "P1", patientName: "One", patientBirthDate: "19700101", patientSex: "F",
      numberOfStudies: 1, numberOfInstances: 1 }]));
  if (/\/series$/.test(url.pathname)) return Promise.resolve(json([]));
  if (url.pathname === "/api/settings") return Promise.resolve(json({}));
  if (url.pathname === "/api/dbadmin/retention/holds") return Promise.resolve(json([]));
  return Promise.resolve(json([]));
}

let host: HTMLElement;
let root: Root;
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const render = async (el: ReactElement) => {
  await act(async () => { root.render(createElement(I18nProvider, null, el)); });
  await flush();
};
const click = async (selector: string) => {
  const target = host.querySelector<HTMLElement>(selector);
  expect(target, selector).not.toBeNull();
  await act(async () => { target!.click(); });
  await flush();
};
/** 画面に出ている検査（説明の文字で見分ける）。 */
const shown = () => STUDIES.map((s) => s.studyInstanceUid).filter((u) => host.textContent!.includes(`desc-${u}`));

beforeEach(() => {
  stored = STUDIES;
  vi.stubGlobal("fetch", fakeHost);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("患者を 1 人に決めた画面は、ID が完全に同じ検査だけを出す", () => {
  it("DB テーブル管理の患者タブ（P10 の検査の編集に P1 の生年月日が入らない）", async () => {
    await render(createElement(DbAdminDialog, { open: true, onClose: () => {} }));
    const box = host.querySelector<HTMLInputElement>('[data-testid="dbadmin-search-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "P1");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[data-testid="dbadmin-search-button"]');
    await click('[data-testid="dbadmin-patient-expand-P1"]');
    expect(host.querySelector('[data-testid="dbadmin-study-edit-one"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="dbadmin-study-edit-ten"]')).toBeNull();
    expect(host.querySelector('[data-testid="dbadmin-study-edit-lower"]')).toBeNull();
  });

  it("1 件の削除でファイルが残ったら、件数を知らせる", async () => {
    vi.stubGlobal("confirm", () => true);
    await render(createElement(DbAdminDialog, { open: true, onClose: () => {} }));
    const box = host.querySelector<HTMLInputElement>('[data-testid="dbadmin-search-input"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(box, "P1");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click('[data-testid="dbadmin-search-button"]');
    await click('[data-testid="dbadmin-patient-expand-P1"]');
    const del = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Delete");
    expect(del.length).toBeGreaterThanOrEqual(2); // 患者の行と検査の行
    await act(async () => { del[del.length - 1].click(); });
    await flush();
    expect(host.textContent).toContain("2 image files could not be deleted");
  });

  it("書き出し", async () => {
    await render(createElement(ExportDialog, { open: true, onClose: () => {}, studies: [STUDIES[0] as unknown as Study] }));
    expect(shown()).toEqual(["one"]);
  });

  it("送信", async () => {
    await render(createElement(SendDialog, { open: true, onClose: () => {}, studies: [STUDIES[0] as unknown as Study] }));
    expect(shown()).toEqual(["one"]);
  });
});

describe("患者の検査の引き方", () => {
  const uids = async (p: Promise<Study[]>) => (await p).map((s) => s.studyInstanceUid);

  it("大文字・小文字が違う ID は別の患者", async () => {
    expect(await uids(fetchStudiesOfPatient("P1"))).toEqual(["one"]);
    expect(await uids(fetchStudiesOfPatient("p1"))).toEqual(["lower"]);
  });

  it("ID が空の患者は ID が空の検査だけ。氏名で引くときは氏名も完全に同じものだけ", async () => {
    stored = NO_ID;
    expect(await uids(fetchStudiesOfPatient(""))).toEqual(["anon", "anon2"]);
    expect(await uids(fetchStudiesOfNameWithoutId("Sam"))).toEqual(["anon"]);
  });
});
