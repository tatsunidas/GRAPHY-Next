/*
 * プラグインの外部通信（host.net）・取り込み済みの照会（host.findStudies）・設定・秘密の実機検証（通し）。
 *
 * 実行:
 *   cd automator && GRAPHY_PLUGINS_NET_TEST_LOOPBACK=true GRAPHY_NET_CHECK_ZIP=/path/to/dicom.zip \
 *     npx tsx src/spike/pluginNetCheck.ts
 *
 * 本物の Electron ＋ 本物の backend で、プラグインの ui.js が受け取る host から:
 *   1. 通信先の同意: 取り消すと何も通信しない／許すと通る（確認は 1 回だけ）
 *   2. 宣言外の通信先・宣言外へのリダイレクトは断る
 *   3. 秘密: 値は読み戻せず、宣言した相手への要求にだけ付く
 *   4. 取得 → 照合（チェックサム違いは失敗）→ 本体の確認 → 取り込み → 取り込んだ検査の UID が返る
 *   5. host.findStudies の有無・件数が、本体の一覧（/api/studies）と一致する。host.findSeries のシリーズごとの枚数が、
 *      本体のシリーズの一覧と一致し、シリーズを 1 本消すと、そのシリーズだけが無になる
 *   6. 一時ファイルが残らない／設定の読み書き／権限の無いプラグインは通らない
 *
 * 相手は、この検査が立てる手元の HTTP サーバー（127.0.0.1）。backend は検査用の設定
 * `graphy.plugins.net-test-loopback`（環境変数 GRAPHY_PLUGINS_NET_TEST_LOOPBACK=true）のときだけ、宣言された
 * ループバックへ出る。前提: backend jar（再ビルド済み）、DICOM を入れた ZIP（患者情報の無い合成データ。GRAPHY_NET_CHECK_ZIP）。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type net from "node:net";
import path from "node:path";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const { check, summary } = createChecker();

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "plugin-net-check");
const PLUGIN_ID = "plugin-net-check";
const DENIED_ID = "plugin-net-denied";

interface Hit {
  path: string;
  authorization: string | null;
  userAgent: string | null;
}

/** 手元の偽の配布元。受けた要求を覚えておく。 */
async function startFakeSource(zip: Buffer): Promise<{ server: http.Server; base: string; hits: Hit[] }> {
  const hits: Hit[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    hits.push({ path: url.pathname, authorization: req.headers.authorization ?? null, userAgent: req.headers["user-agent"] ?? null });
    if (url.pathname === "/api/records") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ hits: { total: 1, hits: [{ id: 1, title: "合成ファントム" }] } }));
    } else if (url.pathname === "/files/phantom.zip") {
      res.writeHead(200, { "Content-Type": "application/zip", "Content-Length": zip.length });
      res.end(zip);
    } else if (url.pathname === "/files/chunked.zip") {
      res.writeHead(200, { "Content-Type": "application/zip" }); // 長さを言わない配布元（chunked）
      res.end(zip);
    } else if (url.pathname === "/redirect-out") {
      res.writeHead(302, { Location: "https://undeclared.example.net/files/phantom.zip" });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  return { server, base: `http://127.0.0.1:${port}`, hits };
}

function installPlugin(id: string): void {
  const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
  fs.mkdirSync(dst, { recursive: true });
  for (const n of ["plugin.json", "ui.js"]) fs.copyFileSync(path.join(AUTOMATOR_ROOT, "plugins", id, n), path.join(dst, n));
}

/** 作業場所に残っている、取得物の一時ファイル（保管庫の場所は設定で変わりうるので、データ置き場の全体から探す）。 */
function workFiles(): string[] {
  const found: string[] = [];
  const walk = (d: string, depth: number) => {
    if (depth > 5 || !fs.existsSync(d)) return;
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name.startsWith("plugin-net-")) found.push(p);
    }
  };
  walk(DESKTOP_RUN_DATA_DIR, 0);
  return found;
}

async function main(): Promise<void> {
  const zipPath = process.env.GRAPHY_NET_CHECK_ZIP;
  if (!zipPath || !fs.existsSync(zipPath)) throw new Error("GRAPHY_NET_CHECK_ZIP（DICOM を入れた ZIP）を設定してください");
  if (process.env.GRAPHY_PLUGINS_NET_TEST_LOOPBACK !== "true") throw new Error("GRAPHY_PLUGINS_NET_TEST_LOOPBACK=true を設定してください");
  const zip = fs.readFileSync(zipPath);
  const sha256 = crypto.createHash("sha256").update(zip).digest("hex");
  const md5 = crypto.createHash("md5").update(zip).digest("hex");
  // 秘密の検査値は毎回作る（どこにも保存しない）
  const token = `net-check-${crypto.randomBytes(12).toString("hex")}`;

  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugin(PLUGIN_ID);
  installPlugin(DENIED_ID);
  const fake = await startFakeSource(zip);
  const { base: src, hits } = fake;

  const driver = new DesktopDriver();
  try {
    await driver.start();
    const page = driver.page;
    page.on("console", (m) => {
      if (m.type() === "error") console.log(`  [renderer error] ${m.text()}`);
    });
    await resetDb(driver.ports.http);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    const api = `http://localhost:${driver.ports.http}`;

    // 確認ダイアログ（main のネイティブ）を差し替える: 出た回数と中身を覚え、答えは __netAnswer で決める
    await driver.app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __netDialogs: unknown[]; __netAnswer: number };
      g.__netDialogs = [];
      g.__netAnswer = 1;
      dialog.showMessageBoxSync = ((...args: unknown[]) => {
        const opts = (args.length > 1 ? args[1] : args[0]) as { message?: string; detail?: string };
        g.__netDialogs.push({ message: opts.message, detail: opts.detail });
        return g.__netAnswer;
      }) as unknown as typeof dialog.showMessageBoxSync;
    });
    const dialogs = () =>
      driver.app.evaluate(() => (globalThis as unknown as { __netDialogs: { message: string; detail: string }[] }).__netDialogs);
    const answer = (n: number) =>
      driver.app.evaluate((_e, v) => {
        (globalThis as unknown as { __netAnswer: number }).__netAnswer = v;
      }, n);

    for (const id of [PLUGIN_ID, DENIED_ID]) {
      await page.getByTestId("mainscreen-menu-plugins").click();
      await page.getByTestId(`plugin-item-${id}`).click();
    }
    await page.waitForFunction(() => {
      const w = window as unknown as Record<string, unknown>;
      return !!w.__netHost && !!w.__netDeniedHost;
    });
    // プラグインが受け取った host を、画面の中で呼ぶ
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    // （関数の中に関数を書くときは文字列で渡す。tsx が差し込む補助関数 __name は画面の中に無い）
    const host = (fn: ((h: any, a: any) => Promise<unknown>) | string, arg?: unknown): Promise<any> =>
      page.evaluate(
        ([f, a]) => new Function("h", "a", `return (${f})(h, a)`)((window as unknown as { __netHost: unknown }).__netHost, a),
        [fn.toString(), arg] as const,
      );
    const studies = async () => (await (await fetch(`${api}/api/studies`)).json()) as { studyInstanceUid: string; numberOfInstances?: number }[];

    // --- 1. 通信先の同意 ---
    console.log("\n[1] 通信先の同意");
    const r0 = await host((h, a) => h.net.request({ url: `${a}/api/records?q=ct`, accept: "application/json" }), src);
    check(r0.ok === false && r0.cancelled === true && r0.error === "consent-denied", "確認で取り消すと consent-denied（cancelled）", r0);
    check(hits.length === 0, "🔴 取り消したら、配布元に 1 回も届かない", hits);
    const d1 = await dialogs();
    check(d1.length === 1, "確認ダイアログが 1 回出る", d1.length);
    check(
      String(d1[0]?.message).includes("Plugin Net Check") && String(d1[0]?.detail).includes("127.0.0.1") && String(d1[0]?.detail).includes("data.example.org"),
      "確認に、プラグイン名と宣言した通信先がすべて出る", d1[0],
    );

    await answer(0);
    const r1 = await host((h, a) => h.net.request({ url: `${a}/api/records?q=ct`, accept: "application/json" }), src);
    check(r1.ok === true && r1.status === 200 && JSON.parse(r1.body).hits.hits[0].title === "合成ファントム", "許すと、検索の応答（本文・状態）が返る", r1);
    check(hits.length === 1 && hits[0].path === "/api/records" && hits[0].authorization === null, "配布元に 1 回届く（秘密は付かない）", hits);
    check(String(hits[0]?.userAgent).startsWith("GRAPHY-Next"), "名乗る名前（User-Agent）が付く", hits[0]?.userAgent);
    await host((h, a) => h.net.request({ url: `${a}/api/records` }), src);
    check((await dialogs()).length === 2, "許した後は、確認を出し直さない", (await dialogs()).length);

    // --- 2. 宣言外 ---
    console.log("\n[2] 宣言外の通信先");
    const before2 = hits.length;
    const port = new URL(src).port;
    const rOut = await host((h, a) => h.net.request({ url: `http://localhost:${a}/api/records` }), port);
    check(rOut.ok === false && rOut.error === "refused" && String(rOut.message).includes("localhost"), "宣言に無いホストは断る（理由が返る）", rOut);
    const rPub = await host((h) => h.net.request({ url: "https://example.com/" }));
    check(rPub.ok === false && rPub.error === "refused", "宣言に無い公開のホストも断る", rPub);
    check(hits.length === before2, "🔴 断った要求は、配布元に届かない", hits.slice(before2));
    const rRedir = await host((h, a) => h.net.download({ url: `${a}/redirect-out` }), src);
    check(rRedir.ok === false && rRedir.error === "failed" && String(rRedir.message).includes("undeclared.example.net"), "宣言外へのリダイレクトは断る", rRedir);
    // 画面からの直接の要求: 通らないこと（404・4xx、またはブラウザが止める）を、1 本ずつ見る
    // （画面の中の関数に、関数を入れ子で書かない。tsx の補助関数 __name が画面に無い）
    const putFromPage = (url: string, body: unknown): Promise<number> =>
      page.evaluate(async (a) => {
        try {
          return (await fetch(a.url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(a.body) })).status;
        } catch {
          return -1; // ブラウザが止めた（CORS の事前確認で不許可）
        }
      }, { url, body });
    const viaFetch = {
      internal: await putFromPage(`${api}/api/internal/plugin-net/consent`, { pluginId: DENIED_ID, hosts: ["127.0.0.1"], allowed: true }),
      settings: await putFromPage(`${api}/api/settings`, { [`plugin.netConsent.${DENIED_ID}`]: "127.0.0.1" }),
    };
    check(viaFetch.internal === -1 || viaFetch.internal === 404, "🔴 画面（プラグイン）からは、内部の口に届かない", viaFetch);
    check(viaFetch.settings >= 400, "🔴 画面（プラグイン）からは、設定の口でも同意を書けない", viaFetch);
    const consentKeys = Object.keys((await (await fetch(`${api}/api/settings`)).json()) as Record<string, string>).filter((k) => k.startsWith("plugin.netConsent."));
    check(JSON.stringify(consentKeys) === JSON.stringify([`plugin.netConsent.${PLUGIN_ID}`]), "同意の記録は、許したプラグインの 1 件だけ", consentKeys);

    // --- 3. 権限の無いプラグイン ---
    console.log("\n[3] 権限の無いプラグイン");
    const before3 = hits.length;
    const denied = await page.evaluate(async (a) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const h = (window as unknown as { __netDeniedHost: any }).__netDeniedHost;
      const viaHost = await h.net.request({ url: `${a.src}/api/records` });
      const direct = await fetch(`${a.api}/api/plugins/${a.id}/net/request`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: `${a.src}/api/records` }),
      });
      return { viaHost, direct: direct.status };
    }, { api, src, id: DENIED_ID });
    check(denied.viaHost.ok === false && denied.viaHost.error === "network-not-declared", "権限の無いプラグインは network-not-declared", denied.viaHost);
    check(denied.direct === 403, "🔴 backend を直接呼んでも 403", denied.direct);
    check(hits.length === before3 && (await dialogs()).length === 2, "配布元にも届かず、確認も出ない", { hits: hits.length - before3, dialogs: (await dialogs()).length });

    // --- 4. 秘密 ---
    console.log("\n[4] 秘密（API キー）");
    const s0 = await host((h) => h.secrets.has("key"));
    check(s0.hasValue === false, "初めは未設定", s0);
    const rNoKey = await host((h, a) => h.net.request({ url: `${a}/api/records`, secret: "key" }), src);
    check(rNoKey.ok === false && rNoKey.error === "secret-not-set", "未設定の秘密を使う要求は通信しない", rNoKey);
    const sBad = await host((h) => h.secrets.set("other", "x"));
    check(sBad.ok === false && sBad.error === "secret-not-declared", "宣言に無い名前は保存できない", sBad);
    const sSet = await host((h, a) => h.secrets.set("key", a), token);
    check(sSet.ok === true, "宣言した名前は保存できる", sSet);
    const s1 = await host((h) => h.secrets.has("key"));
    check(s1.hasValue === true && !JSON.stringify([sSet, s1]).includes(token), "有無だけが分かり、値は返らない", s1);
    const generic = await page.evaluate(async (k) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = (window as unknown as { graphyDesktop: any }).graphyDesktop;
      return { status: await d.secretStatus(k), set: await d.secretSet(k, "overwritten"), clear: await d.secretClear(k) };
    }, `plugin.${PLUGIN_ID}.secret.key`);
    check(generic.status.hasValue === false && generic.set.ok === false && generic.clear === false, "🔴 一般の秘密の口からは、見えず・書けず・消せない", generic);
    const before4 = hits.length;
    const rKey = await host((h, a) => h.net.request({ url: `${a}/api/records`, secret: "key" }), src);
    check(rKey.ok === true && !JSON.stringify(rKey).includes(token), "秘密つきの要求が通り、応答に値は無い", { ok: rKey.ok });
    check(hits.length === before4 + 1 && hits[before4].authorization === `Bearer ${token}`, "宣言した相手に、秘密が付いて届く（保存した値のまま）");
    // 保存先は main の データ置き場（開発では main の作業フォルダ）。暗号化が使える環境では、ここに暗号文で入る
    const mainCwd = await driver.app.evaluate(() => process.cwd());
    const secretsFile = path.join(mainCwd, "secrets.enc.json");
    const onDisk = fs.existsSync(secretsFile) ? fs.readFileSync(secretsFile, "utf8") : "";
    if (sSet.persisted) {
      check(onDisk.includes(`plugin.${PLUGIN_ID}.secret.key`), "保存ファイルに、このプラグインの秘密の項目がある（検査の対象が実在する）", secretsFile);
      check(!onDisk.includes(token), "🔴 保存ファイルに平文の秘密が無い（暗号文で入る）");
    } else {
      console.log("  [未達] OS の保護領域が使えない環境（この起動中だけ保持）。保存ファイルの検査はしていない");
      check(!onDisk.includes(token), "🔴 保存ファイルに平文の秘密が無い（保存しない）");
    }
    const settingsText = JSON.stringify(await (await fetch(`${api}/api/settings`)).json());
    check(!settingsText.includes(token), "🔴 設定の一覧（/api/settings）に秘密が無い");
    check((await host((h) => h.secrets.delete("key"))) === true && (await host((h) => h.secrets.has("key"))).hasValue === false, "消せる");

    // --- 5. 取得・照合・取り込み ---
    console.log("\n[5] 取得・照合・取り込み");
    check((await studies()).length === 0, "初めは保管庫に検査が無い");
    const dBad = await host((h, a) => h.net.download({ url: `${a.src}/files/phantom.zip`, expect: { sha256: "0".repeat(64) } }), { src });
    check(dBad.ok === false && dBad.error === "failed" && String(dBad.message).includes("チェックサム"), "チェックサムが違えば失敗", dBad);
    check(workFiles().length === 0, "🔴 失敗した取得のファイルは残らない", workFiles());

    const progress = await host(`async (h, a) => {
      const seen = [];
      const r = await h.net.download(
        { url: a.src + "/files/phantom.zip", expect: { size: a.size, sha256: a.sha256, md5: a.md5 } },
        { onProgress: (p) => seen.push(p.receivedBytes) },
      );
      return { r, seen };
    }`, { src, size: zip.length, sha256, md5 });
    const d = progress.r;
    check(d.ok === true && d.kind === "zip" && d.bytes === zip.length && d.sha256 === sha256 && d.md5 === md5, "取得: 大きさ・チェックサム・種類が実物と一致", d);
    check(progress.seen.length > 0 && progress.seen[progress.seen.length - 1] === zip.length, "進み具合が届く", progress.seen.slice(-3));
    check(!JSON.stringify(d).includes(DESKTOP_RUN_DATA_DIR) && !/[\\/]/.test(String(d.downloadId)), "🔴 端末のパスは返らない", d);
    check(workFiles().length === 1, "取得したものは、取り込むまで作業場所に 1 つ", workFiles().length);
    check((await studies()).length === 0, "取得しただけでは取り込まれない");

    // 確認で取り消す
    const pCancel = host((h, a) => h.net.importDownload(a, { label: "合成ファントム（検査用）" }), d.downloadId);
    const consent = page.getByTestId("plugin-net-import-consent");
    await consent.waitFor({ state: "visible", timeout: 15_000 });
    const consentText = (await consent.textContent()) ?? "";
    check(
      consentText.includes("Plugin Net Check") && consentText.includes("phantom.zip") && consentText.includes("合成ファントム（検査用）"),
      "取り込みの前に本体の確認が出る（プラグイン名・ファイル・ラベル）", consentText,
    );
    await page.screenshot({ path: path.join(OUT_DIR, "01-import-consent.png") });
    await page.getByTestId("plugin-net-import-consent-cancel").click();
    const rCancel = await pCancel;
    check(rCancel.ok === false && rCancel.cancelled === true, "確認で取り消すと cancelled", rCancel);
    check((await studies()).length === 0 && workFiles().length === 0, "🔴 取り消したら取り込まず、取得したものも消える", { studies: (await studies()).length, files: workFiles() });

    // 取り込む（長さを言わない配布元から）
    const d2 = await host((h, a) => h.net.download({ url: `${a.src}/files/chunked.zip`, expect: { sha256: a.sha256 } }), { src, sha256 });
    check(d2.ok === true && d2.bytes === zip.length, "長さを言わない配布元（chunked）からも取得できる", d2);
    const pImport = host((h, a) => h.net.importDownload(a, { label: "合成ファントム（検査用）" }), d2.downloadId);
    await consent.waitFor({ state: "visible", timeout: 15_000 });
    await page.getByTestId("plugin-net-import-consent-ok").click();
    const imp = await pImport;
    fs.writeFileSync(path.join(OUT_DIR, "import.json"), JSON.stringify(imp, null, 2));
    check(imp.ok === true && imp.imported > 0 && imp.failed === 0, "取り込める", imp);
    const uids: string[] = imp.studyInstanceUIDs ?? [];
    check(uids.length > 0, "取り込んだ検査の Study Instance UID が返る", uids);
    check(workFiles().length === 0, "🔴 取り込み後、一時ファイルが残らない", workFiles());

    // --- 6. 取り込み済みの照会（別の経路＝本体の一覧と突き合わせる） ---
    console.log("\n[6] 取り込み済みの照会");
    const listed = await studies();
    check(JSON.stringify(listed.map((s) => s.studyInstanceUid).sort()) === JSON.stringify([...uids].sort()), "返った UID が、本体の一覧（/api/studies）と一致", {
      listed: listed.map((s) => s.studyInstanceUid), uids,
    });
    const found = await host((h, a) => h.findStudies({ studyInstanceUIDs: [...a, "1.2.826.0.1.3680043.8.498.999999"] }), uids);
    const present = found.filter((f: { present: boolean }) => f.present);
    const total = present.reduce((n: number, f: { instances: number }) => n + f.instances, 0);
    check(present.length === uids.length && found[found.length - 1].present === false, "findStudies: 取り込んだ検査は有、知らない UID は無", found);
    check(total === imp.imported, `findStudies の画像数の合計（${total}）が、取り込んだ数（${imp.imported}）と一致`);
    check(!/PatientName|patientName|patientId/.test(JSON.stringify(found)), "🔴 findStudies は患者情報を返さない", found);
    // シリーズの照会（取り込み結果のシリーズ → 本体のシリーズの一覧と突き合わせる）
    const seriesUids: string[] = imp.seriesInstanceUIDs ?? [];
    type SeriesRow = { seriesInstanceUid: string; numberOfInstances: number };
    const listSeries = async (study: string) => (await (await fetch(`${api}/api/studies/${encodeURIComponent(study)}/series`)).json()) as SeriesRow[];
    const listedSeries = new Map<string, { study: string; n: number }>();
    for (const u of uids) for (const r of await listSeries(u)) listedSeries.set(r.seriesInstanceUid, { study: u, n: r.numberOfInstances });
    check(seriesUids.length > 0 && JSON.stringify([...seriesUids].sort()) === JSON.stringify([...listedSeries.keys()].sort()),
      "取り込み結果のシリーズの UID が、本体のシリーズの一覧と一致", { seriesUids, listed: [...listedSeries.keys()] });
    const foundSeries = await host((h, a) => h.findSeries({ seriesInstanceUIDs: [...a, "1.2.826.0.1.3680043.8.498.999998"] }), seriesUids);
    check(foundSeries.length === seriesUids.length + 1 && foundSeries[foundSeries.length - 1].present === false && foundSeries[foundSeries.length - 1].instances === 0,
      "findSeries: 知らない UID は無（0 枚）", foundSeries);
    check(seriesUids.every((u, i) => foundSeries[i]?.seriesInstanceUID === u && foundSeries[i].present === true && foundSeries[i].instances === listedSeries.get(u)?.n),
      "findSeries: シリーズごとの枚数が、本体のシリーズの一覧の枚数と一致", { foundSeries, listed: [...listedSeries] });
    check(foundSeries.reduce((n: number, f: { instances: number }) => n + f.instances, 0) === imp.imported, `findSeries の枚数の合計が、取り込んだ数（${imp.imported}）と一致`);
    check(!/PatientName|patientName|patientId/.test(JSON.stringify(foundSeries)), "🔴 findSeries は患者情報を返さない", foundSeries);
    const twoInOneStudy = seriesUids.find((u) => seriesUids.some((v) => v !== u && listedSeries.get(v)?.study === listedSeries.get(u)?.study));
    if (twoInOneStudy) {
      const st = listedSeries.get(twoInOneStudy)!.study;
      const other = seriesUids.find((v) => v !== twoInOneStudy && listedSeries.get(v)?.study === st)!;
      const delSeries = await fetch(`${api}/api/series/${encodeURIComponent(st)}/${encodeURIComponent(twoInOneStudy)}`, { method: "DELETE" });
      check(delSeries.ok, `シリーズを 1 本消す（${delSeries.status}）`);
      const afterDel = await host((h, a) => h.findSeries({ seriesInstanceUIDs: a }), [twoInOneStudy, other]);
      check(afterDel[0]?.present === false && afterDel[0]?.instances === 0, "同じ検査のシリーズを 1 本消すと、そのシリーズは無になる", afterDel);
      check(afterDel[1]?.present === true && afterDel[1]?.instances === listedSeries.get(other)?.n, "同じ検査の残りのシリーズは、有のまま（枚数も同じ）", afterDel);
      const studyAfter = await host((h, a) => h.findStudies({ studyInstanceUIDs: [a] }), st);
      check(studyAfter[0]?.present === true, "検査の照会（findStudies）は有のまま＝検査の単位では、消えたシリーズを見分けられない", studyAfter);
    } else {
      console.log("  [未達] 同じ検査にシリーズが 2 本以上ある ZIP ではない（シリーズを 1 本消す検査はしていない）");
    }
    const badSeries = await host((h) => h.findSeries({ seriesInstanceUIDs: ["1.2.3' or 1=1"] }), null);
    check(Array.isArray(badSeries) && badSeries.length === 0, "findSeries: 形の正しくない UID は空", badSeries);
    // 一覧に出ているか（検査日が今日でないデータは、既定の検索条件では出ないことがある。出ていれば写す）
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 60_000 });
    await page.screenshot({ path: path.join(OUT_DIR, "02-after-import.png") });

    // 本体で検査を消すと「無」になる
    const del = await fetch(`${api}/api/studies/${encodeURIComponent(uids[0])}`, { method: "DELETE" });
    if (del.ok) {
      await page.getByTestId("mainscreen-menu-plugins").click();
      await page.getByTestId(`plugin-item-${PLUGIN_ID}`).click();
      await page.waitForFunction(() => !!(window as unknown as Record<string, unknown>).__netHost);
      const after = await host((h, a) => h.findStudies({ studyInstanceUIDs: [a] }), uids[0]);
      check(after[0]?.present === false, "本体で検査を消すと、findStudies は無になる", after);
    } else {
      console.log(`  [未達] 検査の削除 API が ${del.status}（「消すと無になる」は確かめていない）`);
    }

    // --- 7. 設定 ---
    console.log("\n[7] プラグイン全体の設定");
    const st0 = await host((h) => h.loadSettings());
    const saved = await host((h, a) => h.saveSettings({ imported: { "fake:1": a }, 名前: "値" }), uids);
    const st1 = await host((h) => h.loadSettings());
    check(JSON.stringify(st0) === "{}", "初めは空（reset で前回の値が消えている）", st0);
    check(saved.ok === true && JSON.stringify(st1.imported?.["fake:1"]) === JSON.stringify(uids) && st1["名前"] === "値", "書いた設定を読み戻せる（日本語も）", st1);
    const bad = await host((h) => h.saveSettings([1, 2]));
    check(bad.ok === false, "オブジェクト以外は書けない", bad);
  } finally {
    await driver.stop();
    await new Promise<void>((resolve) => fake.server.close(() => resolve()));
  }
  if (summary() > 0) process.exitCode = 1;
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
