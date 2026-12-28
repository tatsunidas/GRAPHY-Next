// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const httpGet = vi.fn();
const httpSend = vi.fn();
vi.mock("../http", async (orig) => ({
  ...(await orig<typeof import("../http")>()),
  httpGet: (...a: unknown[]) => httpGet(...a),
  httpSend: (...a: unknown[]) => httpSend(...a),
}));

import { HttpError } from "../http";
import {
  __resetNetGrants, __setNetImportConfirm, deletePluginSecret, findSeries, findStudies, getPluginSettings, netDiscardDownload,
  netDownload, netImportDownload, netRequest, pluginSecretStatus, setPluginSecret, setPluginSettings,
} from "./pluginNetApi";
import type { PluginManifest } from "./pluginTypes";

const HUB: PluginManifest = {
  id: "vis-hub", name: "Open Data Hub", version: "1.0.0", permissions: ["network"],
  network: { hosts: ["zenodo.org"], secrets: [{ name: "key", host: "zenodo.org", scheme: "bearer" }] },
};
const PLAIN: PluginManifest = { id: "vis-plain", name: "Plain", version: "1.0.0" };

const job = (state: string, more: Record<string, unknown> = {}) => ({
  jobId: "J1", state, receivedBytes: 0, totalBytes: -1, filename: null, kind: null, sha256: null, md5: null, importResult: null, error: null, ...more,
});
function calledOnceWith(fn: ReturnType<typeof vi.fn>, ...args: unknown[]): void {
  expect(fn).toHaveBeenCalledTimes(1);
  expect(fn).toHaveBeenCalledWith(...args);
}
const consentRequired = () => new HttpError("403", 403, { error: "network-consent-required" });

const desktopApi = {
  pluginNetConsent: vi.fn(),
  pluginNetGrant: vi.fn(),
  pluginSecretSet: vi.fn(),
  pluginSecretStatus: vi.fn(),
  pluginSecretClear: vi.fn(),
};

beforeEach(() => {
  httpGet.mockReset();
  httpSend.mockReset();
  for (const f of Object.values(desktopApi)) f.mockReset();
  (window as unknown as { graphyDesktop?: unknown }).graphyDesktop = desktopApi;
  __resetNetGrants();
  __setNetImportConfirm(async () => true);
  vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 50 });
});

afterEach(() => {
  vi.useRealTimers();
  __setNetImportConfirm(null);
  delete (window as unknown as { graphyDesktop?: unknown }).graphyDesktop;
  document.body.innerHTML = "";
});

describe("host.net.request", () => {
  it("宣言の無いプラグインは、backend にも main にも何も送らない（負例）", async () => {
    expect(await netRequest(PLAIN, { url: "https://zenodo.org/api/records" })).toEqual({ ok: false, error: "network-not-declared" });
    const noPermission = { ...HUB, permissions: [] };
    expect(await netRequest(noPermission, { url: "https://zenodo.org/api/records" })).toEqual({ ok: false, error: "network-not-declared" });
    expect(httpSend).not.toHaveBeenCalled();
    expect(desktopApi.pluginNetConsent).not.toHaveBeenCalled();
  });

  it("URL はプラグイン id に固定した口へ送り、応答を値で返す", async () => {
    httpSend.mockResolvedValueOnce({ status: 200, contentType: "application/json", body: "{}" });
    const r = await netRequest(HUB, { url: "https://zenodo.org/api/records?q=ct", accept: "application/json" });
    expect(r).toEqual({ ok: true, status: 200, contentType: "application/json", body: "{}" });
    expect(httpSend).toHaveBeenCalledWith("/api/plugins/vis-hub/net/request", "POST", { url: "https://zenodo.org/api/records?q=ct", accept: "application/json" });
    expect(desktopApi.pluginNetConsent).not.toHaveBeenCalled();
  });

  it("同意がまだなら main の確認を 1 回出して、許されたらやり直す", async () => {
    httpSend.mockRejectedValueOnce(consentRequired()).mockResolvedValueOnce({ status: 200, contentType: null, body: "ok" });
    desktopApi.pluginNetConsent.mockResolvedValueOnce({ ok: true });
    expect(await netRequest(HUB, { url: "https://zenodo.org/x" })).toMatchObject({ ok: true, body: "ok" });
    calledOnceWith(desktopApi.pluginNetConsent, "vis-hub");
    expect(httpSend).toHaveBeenCalledTimes(2);
  });

  it("利用者が取り消したら、やり直さない（負例）", async () => {
    httpSend.mockRejectedValueOnce(consentRequired());
    desktopApi.pluginNetConsent.mockResolvedValueOnce({ ok: false, canceled: true });
    expect(await netRequest(HUB, { url: "https://zenodo.org/x" })).toEqual({ ok: false, cancelled: true, error: "consent-denied" });
    expect(httpSend).toHaveBeenCalledTimes(1);
  });

  it("本体が断った理由は message に入る。デスクトップ版以外は desktop-only", async () => {
    httpSend.mockRejectedValueOnce(new HttpError("400", 400, { error: "このプラグインが宣言していない通信先です: evil.example.com" }));
    expect(await netRequest(HUB, { url: "https://evil.example.com/" })).toEqual({
      ok: false, error: "refused", message: "このプラグインが宣言していない通信先です: evil.example.com",
    });
    httpSend.mockRejectedValueOnce(new HttpError("501", 501, { error: "desktop-only" }));
    expect(await netRequest(HUB, { url: "https://zenodo.org/" })).toEqual({ ok: false, error: "desktop-only" });
  });

  it("秘密は名前だけを渡す。main から札を受け取り、値は扱わない。札は使い回す", async () => {
    desktopApi.pluginNetGrant.mockResolvedValue({ ok: true, grantId: "G1" });
    httpSend.mockResolvedValue({ status: 200, contentType: null, body: "" });
    await netRequest(HUB, { url: "https://zenodo.org/a", secret: "key" });
    await netRequest(HUB, { url: "https://zenodo.org/b", secret: "key" });
    calledOnceWith(desktopApi.pluginNetGrant, "vis-hub", "key");
    expect(httpSend.mock.calls[0][2]).toEqual({ url: "https://zenodo.org/a", grantId: "G1" });
  });

  it("秘密が未設定なら、通信しない（負例）", async () => {
    desktopApi.pluginNetGrant.mockResolvedValueOnce({ ok: false, reason: "secret-not-set" });
    expect(await netRequest(HUB, { url: "https://zenodo.org/a", secret: "key" })).toEqual({ ok: false, error: "secret-not-set" });
    expect(httpSend).not.toHaveBeenCalled();
  });
});

describe("host.net.download / importDownload", () => {
  it("取得: 進み具合を通知し、札・大きさ・チェックサム・種類を返す（パスは無い）", async () => {
    httpSend.mockResolvedValueOnce(job("QUEUED"));
    httpGet
      .mockResolvedValueOnce(job("DOWNLOADING", { receivedBytes: 500, totalBytes: 2000 }))
      .mockResolvedValueOnce(job("DOWNLOADED", { receivedBytes: 2000, totalBytes: 2000, filename: "data.zip", kind: "zip", sha256: "ab", md5: "cd" }));
    const seen: number[] = [];
    const r = await netDownload(HUB, { url: "https://zenodo.org/f.zip", expect: { md5: "cd" } }, { onProgress: (p) => seen.push(p.receivedBytes) });
    expect(r).toEqual({ ok: true, downloadId: "J1", filename: "data.zip", kind: "zip", bytes: 2000, sha256: "ab", md5: "cd" });
    expect(seen).toEqual([500, 2000]);
    expect(httpSend).toHaveBeenCalledWith("/api/plugins/vis-hub/net/downloads", "POST", { url: "https://zenodo.org/f.zip", expect: { md5: "cd" } });
  });

  it("取得の失敗（チェックサム違いなど）は理由つきの値。中止は cancelled", async () => {
    httpSend.mockResolvedValueOnce(job("QUEUED"));
    httpGet.mockResolvedValueOnce(job("FAILED", { error: "チェックサムが期待と違います" }));
    expect(await netDownload(HUB, { url: "https://zenodo.org/f.zip" })).toEqual({ ok: false, error: "failed", message: "チェックサムが期待と違います" });

    httpSend.mockResolvedValueOnce(job("QUEUED")).mockResolvedValueOnce(undefined);
    httpGet.mockResolvedValueOnce(job("CANCELLED"));
    const ctl = new AbortController();
    ctl.abort();
    expect(await netDownload(HUB, { url: "https://zenodo.org/f.zip" }, { signal: ctl.signal })).toEqual({ ok: false, cancelled: true, error: "cancelled" });
    expect(httpSend).toHaveBeenLastCalledWith("/api/plugins/vis-hub/net/downloads/J1", "DELETE");
  });

  it("取り込み: 本体の確認に、プラグイン名・ファイル・ラベルを出してから取り込み、UID を返す", async () => {
    const shown: unknown[] = [];
    __setNetImportConfirm(async (l) => (shown.push(l), true));
    httpGet
      .mockResolvedValueOnce(job("DOWNLOADED", { receivedBytes: 2000, filename: "data.zip", kind: "zip" }))
      .mockResolvedValueOnce(job("IMPORTING"))
      .mockResolvedValueOnce(job("DONE", { importResult: { imported: 3, skipped: 0, failed: 0, errors: [], studyInstanceUids: ["1.2.3"], seriesInstanceUids: ["1.2.3.1", "1.2.3.2"] } }));
    httpSend.mockResolvedValueOnce(job("IMPORTING"));
    const r = await netImportDownload(HUB, "J1", { label: "CT ファントム" });
    expect(r).toEqual({ ok: true, imported: 3, skipped: 0, failed: 0, errors: [], studyInstanceUIDs: ["1.2.3"], seriesInstanceUIDs: ["1.2.3.1", "1.2.3.2"] });
    expect(shown).toEqual([{ pluginName: "Open Data Hub", filename: "data.zip", bytes: 2000, label: "CT ファントム" }]);
    calledOnceWith(httpSend, "/api/plugins/vis-hub/net/downloads/J1/import", "POST", {});
  });

  it("取り込み: 確認で取り消したら取り込まず、取得したものを消す（負例）", async () => {
    __setNetImportConfirm(async () => false);
    httpGet.mockResolvedValueOnce(job("DOWNLOADED", { receivedBytes: 2000, filename: "data.zip", kind: "zip" }));
    httpSend.mockResolvedValueOnce(undefined);
    expect(await netImportDownload(HUB, "J1")).toEqual({ ok: false, cancelled: true, error: "cancelled" });
    calledOnceWith(httpSend, "/api/plugins/vis-hub/net/downloads/J1", "DELETE");
  });

  it("取り込み: DICOM でも ZIP でもないもの・取得が済んでいないものは、確認も出さない（負例）", async () => {
    const confirm = vi.fn(async () => true);
    __setNetImportConfirm(confirm);
    httpGet.mockResolvedValueOnce(job("DOWNLOADED", { kind: "other", filename: "notes.txt" }));
    expect(await netImportDownload(HUB, "J1")).toMatchObject({ ok: false, error: "refused" });
    httpGet.mockResolvedValueOnce(job("DOWNLOADING", { kind: null }));
    expect(await netImportDownload(HUB, "J1")).toMatchObject({ ok: false, error: "refused" });
    expect(confirm).not.toHaveBeenCalled();
    expect(httpSend).not.toHaveBeenCalled();
  });

  it("既定の確認ダイアログ: 中身が出て、取り消しで閉じる（既定のまま通す経路）", async () => {
    __setNetImportConfirm(null);
    httpGet.mockResolvedValueOnce(job("DOWNLOADED", { receivedBytes: 1536, filename: "data.zip", kind: "zip" }));
    httpSend.mockResolvedValueOnce(undefined);
    const p = netImportDownload(HUB, "J1", { label: "CT ファントム" });
    await vi.waitFor(() => expect(document.querySelector('[data-testid="plugin-net-import-consent"]')).not.toBeNull());
    const text = document.querySelector('[data-testid="plugin-net-import-consent"]')!.textContent ?? "";
    expect(text).toContain("Open Data Hub");
    expect(text).toContain("CT ファントム");
    expect(text).toContain("data.zip");
    expect(text).toContain("1.5 KB");
    (document.querySelector('[data-testid="plugin-net-import-consent-cancel"]') as HTMLButtonElement).click();
    expect(await p).toMatchObject({ ok: false, cancelled: true });
    expect(document.querySelector('[data-testid="plugin-net-import-consent"]')).toBeNull();
  });

  it("破棄は DELETE を送る", async () => {
    httpSend.mockResolvedValueOnce(undefined);
    await netDiscardDownload(HUB, "J1");
    calledOnceWith(httpSend, "/api/plugins/vis-hub/net/downloads/J1", "DELETE");
  });
});

describe("host.db.findStudies / host.settings / host.secrets", () => {
  it("照会: UID の形と件数を確かめてから送る", async () => {
    httpSend.mockResolvedValueOnce({ studies: [{ studyInstanceUID: "1.2.3", present: true, series: 2, instances: 3 }] });
    expect(await findStudies("vis-hub", { studyInstanceUIDs: ["1.2.3"] })).toEqual([{ studyInstanceUID: "1.2.3", present: true, series: 2, instances: 3 }]);
    calledOnceWith(httpSend, "/api/plugins/vis-hub/studies/lookup", "POST", { studyInstanceUIDs: ["1.2.3"] });
    httpSend.mockClear();
    expect(await findStudies("vis-hub", { studyInstanceUIDs: ["1.2.3' or 1=1"] })).toEqual([]);
    expect(await findStudies("vis-hub", { studyInstanceUIDs: [] })).toEqual([]);
    expect(await findStudies("vis-hub", { studyInstanceUIDs: Array.from({ length: 501 }, (_, i) => `1.2.${i}`) })).toEqual([]);
    expect(httpSend).not.toHaveBeenCalled();
  });

  it("シリーズの照会: UID の形と件数を確かめてから送る。失敗は空", async () => {
    httpSend.mockResolvedValueOnce({ series: [{ seriesInstanceUID: "1.2.3.1", present: true, instances: 2 }, { seriesInstanceUID: "1.2.3.2", present: false, instances: 0 }] });
    expect(await findSeries("vis-hub", { seriesInstanceUIDs: ["1.2.3.1", "1.2.3.2"] })).toEqual([
      { seriesInstanceUID: "1.2.3.1", present: true, instances: 2 },
      { seriesInstanceUID: "1.2.3.2", present: false, instances: 0 },
    ]);
    calledOnceWith(httpSend, "/api/plugins/vis-hub/series/lookup", "POST", { seriesInstanceUIDs: ["1.2.3.1", "1.2.3.2"] });
    httpSend.mockClear();
    expect(await findSeries("vis-hub", { seriesInstanceUIDs: ["1.2.3' or 1=1"] })).toEqual([]);
    expect(await findSeries("vis-hub", { seriesInstanceUIDs: [] })).toEqual([]);
    expect(await findSeries("vis-hub", { seriesInstanceUIDs: Array.from({ length: 501 }, (_, i) => `1.2.${i}`) })).toEqual([]);
    expect(httpSend).not.toHaveBeenCalled();
    httpSend.mockRejectedValueOnce(new Error("501"));
    expect(await findSeries("vis-hub", { seriesInstanceUIDs: ["1.2.3.1"] })).toEqual([]);
  });

  it("設定: オブジェクトだけを書ける。読めなければ空", async () => {
    httpGet.mockResolvedValueOnce({ a: 1 });
    expect(await getPluginSettings("vis-hub")).toEqual({ a: 1 });
    httpGet.mockRejectedValueOnce(new Error("x"));
    expect(await getPluginSettings("vis-hub")).toEqual({});
    httpSend.mockResolvedValueOnce({});
    expect(await setPluginSettings("vis-hub", { a: 2 })).toEqual({ ok: true });
    calledOnceWith(httpSend, "/api/plugins/vis-hub/settings", "PUT", { a: 2 });
    expect(await setPluginSettings("vis-hub", [1] as unknown as Record<string, unknown>)).toEqual({ ok: false, error: "settings-must-be-object" });
    httpSend.mockRejectedValueOnce(new HttpError("400", 400, { error: "settings-too-large" }));
    expect(await setPluginSettings("vis-hub", { a: 3 })).toEqual({ ok: false, error: "settings-too-large" });
  });

  it("秘密: main に預けるだけで、状態は有無だけ。入れ替えたら札を取り直す", async () => {
    desktopApi.pluginSecretSet.mockResolvedValue({ ok: true, persisted: true });
    desktopApi.pluginSecretStatus.mockResolvedValue({ hasValue: true, persisted: true, encryptionAvailable: true });
    desktopApi.pluginSecretClear.mockResolvedValue(true);
    desktopApi.pluginNetGrant.mockResolvedValueOnce({ ok: true, grantId: "G1" }).mockResolvedValueOnce({ ok: true, grantId: "G2" });
    httpSend.mockResolvedValue({ status: 200, contentType: null, body: "" });

    await netRequest(HUB, { url: "https://zenodo.org/a", secret: "key" });
    expect(await setPluginSecret("vis-hub", "key", "new-value")).toEqual({ ok: true, persisted: true });
    await netRequest(HUB, { url: "https://zenodo.org/a", secret: "key" });
    expect(httpSend.mock.calls.map((c) => (c[2] as { grantId: string }).grantId)).toEqual(["G1", "G2"]);
    expect(await pluginSecretStatus("vis-hub", "key")).toEqual({ hasValue: true, persisted: true });
    expect(await deletePluginSecret("vis-hub", "key")).toBe(true);
    // backend へ送った本文のどこにも、秘密の値は無い
    expect(JSON.stringify(httpSend.mock.calls)).not.toContain("new-value");
  });

  it("秘密: デスクトップ版以外では保存できない", async () => {
    delete (window as unknown as { graphyDesktop?: unknown }).graphyDesktop;
    expect(await setPluginSecret("vis-hub", "key", "v")).toEqual({ ok: false, persisted: false, error: "desktop-only" });
    expect(await pluginSecretStatus("vis-hub", "key")).toEqual({ hasValue: false, persisted: false });
    expect(await deletePluginSecret("vis-hub", "key")).toBe(false);
  });
});
