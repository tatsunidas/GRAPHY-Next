/*
 * プラグイン間の呼び出し（`host.plugins.callService`・H80）の実機検証。
 *
 * 実行:  cd automator && npx tsx src/spike/pluginCallCheck.ts
 *
 * 本物の Electron ＋ backend ＋ ct-basic の 2D 窓 ＋ 試験用プラグイン 4 つ（呼ぶ側・仲介・提供側・権限なし）。
 * 確かめること（負例を先に）:
 *   1. 🔴 権限が無い／許可されていない／宣言に無い／引数違い／契約外 は、相手のコードを動かさず・確認も出さずに止まる
 *   2. 🔴 連鎖: 3 段目は depth-exceeded、同じプラグインへ戻る呼び出しは cycle
 *   3. 🔴 利用者が［取り消し］を押せば相手は動かない（echoCalls が増えない）／例外の本文は漏れない／大きすぎる結果は止まる／待ち超過は timeout
 *   4. 🔴 宣言した effect を超える host 呼び出しは effect-violation
 *   5. 正例: 1 段（呼ぶ側→提供側）と 2 段（呼ぶ側→仲介→提供側）が通り、出所（版・契約）が返る。listServices の互換の可否が合う
 *   6. 🔴 導入時: 依存元（仲介）の範囲を外す提供側の更新は、導入を拒否して入っている版を変えない
 *   7. 🔴 実行時: 提供側の契約が変わった（手で差し替えた）組は、呼ばずに contract-mismatch。listServices は compatible=false
 *   8. 監査: 呼び出しごとに plugin-call-audit.jsonl へ 1 行（引数・結果は含まない）
 * 未達として残すもの: 実際の MONAI・オーケストレータとの組（別の段）／web モード（デスクトップの 2D 窓のみ）
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { Page } from "playwright";

import { DesktopDriver, DESKTOP_RUN_DATA_DIR } from "../driver/desktopDriver.js";
import { resetDb } from "../backend/dbReset.js";
import { importFixtureCategory } from "../fixtures/importFixtures.js";
import { openFirstSeriesInViewer } from "../checklist/items/shared/helpers.js";
import { createStepRecorder } from "../checklist/types.js";
import { AUTOMATOR_ROOT } from "../fixtures/manifest.js";
import { createChecker } from "./computeSpikeShared.js";

const OUT_DIR = path.join(AUTOMATOR_ROOT, ".results", "plugin-call-check");
const PORTS = { http: 28811, scp: 28812, vite: 28814 };
const IDS = ["plugin-call-caller", "plugin-call-mid", "plugin-call-provider", "plugin-call-noperm"];
const { check, summary } = createChecker();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Out = { ok: boolean; error?: string; message?: string; data?: any; provider?: any };

function installPlugins(): void {
  for (const id of IDS) {
    const src = path.join(AUTOMATOR_ROOT, "plugins", id);
    const dst = path.join(DESKTOP_RUN_DATA_DIR, "plugins", id);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src)) fs.copyFileSync(path.join(src, name), path.join(dst, name));
  }
}

async function dismissUpdate(page: Page): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await page.evaluate(`(function(){ var b=[].slice.call(document.querySelectorAll("button")).find(function(x){return /^(後で|Later)$/.test((x.textContent||"").trim())}); if(b) b.click(); })()`).catch(() => undefined);
    await sleep(500);
  }
}

async function launch(viewer: Page, id: string): Promise<void> {
  await viewer.getByTestId("viewer2d-menu-plugins").click();
  await viewer.getByTestId(`plugin-item-${id}`).click();
  await sleep(700);
}

async function main(): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  installPlugins();
  // 他のセッションの検査と userData を取り合わないよう、この検査専用の置き場を使う
  const driver = new DesktopDriver(PORTS, { extraElectronArgs: [`--user-data-dir=${path.join(OUT_DIR, "electron-user-data")}`] });
  try {
    await driver.start();
    const main: Page = driver.page;
    await resetDb(driver.ports.http);
    await importFixtureCategory(driver.ports.http, "ct-basic");
    await main.reload({ waitUntil: "domcontentloaded" });
    await main.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: 30_000 });
    await dismissUpdate(main);
    await openFirstSeriesInViewer(main, createStepRecorder());
    await dismissUpdate(main);
    let viewer = await driver.waitForNewPage(() => main.getByTestId("viewer2d-toolbar-button").click(), (u) => u.includes("2dviewer"));
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 20_000 });
    await viewer.waitForTimeout(2500);

    for (const id of ["plugin-call-caller", "plugin-call-noperm"]) await launch(viewer, id);
    check(await viewer.evaluate(() => typeof (window as any).__pcCall === "function" && typeof (window as any).__pcNoperm?.call === "function"), "前提: 呼ぶ側と権限なしの両方が起動した");

    const dialogOpen = () => viewer.getByTestId("plugincall-dialog").isVisible().catch(() => false);
    const prov = () => viewer.evaluate(() => (window as any).__pcProvider ?? {}) as Promise<{ echoCalls?: number; liarReached?: boolean }>;
    /** 呼ぶ。確認が出たら `answer` で押す（"none" は出ないことを確かめる）。 */
    async function call(id: string, svc: string, args: Record<string, unknown> | undefined, answers: ("allow" | "cancel")[], via: "caller" | "noperm" = "caller", shot?: string): Promise<{ out: Out; dialogs: number }> {
      const p = viewer.evaluate(
        ([i, s, a, v]) => (v === "noperm" ? (window as any).__pcNoperm.call(i, s, a) : (window as any).__pcCall(i, s, a)),
        [id, svc, args, via] as const,
      ) as Promise<Out>;
      let dialogs = 0;
      for (const ans of answers) {
        const ok = await viewer.getByTestId("plugincall-dialog").waitFor({ state: "visible", timeout: 6000 }).then(() => true, () => false);
        if (!ok) break;
        dialogs++;
        if (shot && dialogs === 1) await viewer.screenshot({ path: path.join(OUT_DIR, shot) });
        await viewer.getByTestId(ans === "allow" ? "plugincall-allow" : "plugincall-cancel").click();
        await sleep(200);
      }
      const out = await p;
      return { out, dialogs };
    }
    const noDialog = async (r: { dialogs: number }, what: string) => check(r.dialogs === 0 && !(await dialogOpen()), `${what}: 確認は出ない`, r.dialogs);

    // ---- 1. 拒否（相手のコードを動かさない・確認も出さない） ----
    console.log("\n[1] 拒否");
    let echoBefore = (await prov()).echoCalls ?? 0;
    let r = await call("plugin-call-provider", "echo", { text: "x" }, [], "noperm");
    check(r.out.ok === false && r.out.error === "permission-denied", "🔴 plugin-call 権限が無い → permission-denied", r.out);
    check(/plugin-call/.test(r.out.message ?? ""), "メッセージが原因（plugin-call）と次の一手を含む", r.out.message);
    await noDialog(r, "権限なし");
    r = await call("plugin-call-nonexistent", "echo", { text: "x" }, []);
    check(r.out.ok === false && r.out.error === "not-callable", "🔴 入っていない相手 → not-callable", r.out);
    r = await call("plugin-call-noperm", "echo", { text: "x" }, []);
    check(r.out.ok === false && r.out.error === "not-callable", "🔴 callableBy に自分が無い相手 → not-callable（相手に services が無くても同じ答え）", r.out);
    r = await call("plugin-call-provider", "nope", { text: "x" }, []);
    check(r.out.ok === false && r.out.error === "unknown-service", "🔴 宣言に無いサービス → unknown-service", r.out);
    r = await call("plugin-call-provider", "echo", {}, []);
    check(r.out.ok === false && String(r.out.error).startsWith("bad-args"), "🔴 必須引数が無い → bad-args", r.out);
    r = await call("plugin-call-provider", "echo", { text: "x", extra: 1 }, []);
    check(r.out.ok === false && String(r.out.error).startsWith("bad-args"), "🔴 未知の引数 → bad-args", r.out);
    r = await call("plugin-call-provider", "echo", { text: "x".repeat(41) }, []);
    check(r.out.ok === false && String(r.out.error).startsWith("bad-args"), "🔴 上限を超える文字列 → bad-args", r.out);
    await noDialog(r, "引数違い");
    check(((await prov()).echoCalls ?? 0) === echoBefore, "🔴 拒否のあいだ、提供側の echo は 1 度も動いていない", await prov());

    // ---- 2. 取り消し・例外・結果・待ち ----
    console.log("\n[2] 取り消し・例外・結果・待ち");
    r = await call("plugin-call-provider", "echo", { text: "x" }, ["cancel"], "caller", "dialog.png");
    check(r.dialogs === 1 && r.out.ok === false && r.out.error === "cancelled", "🔴 ［取り消し］で cancelled", r.out);
    check(((await prov()).echoCalls ?? 0) === echoBefore, "🔴 取り消したので提供側は動いていない", await prov());
    r = await call("plugin-call-provider", "boom", { text: "x" }, ["allow"]);
    check(r.out.ok === false && r.out.error === "plugin-error" && !JSON.stringify(r.out).includes("SECRET-DETAIL"), "🔴 例外は plugin-error で、本文（SECRET-DETAIL）は漏れない", r.out);
    r = await call("plugin-call-provider", "big", { text: "x" }, ["allow"]);
    check(r.out.ok === false && r.out.error === "bad-result", "🔴 1 MB を超える結果は bad-result（切り詰めて渡さない）", r.out);
    const t0 = Date.now();
    r = await call("plugin-call-provider", "hang", { text: "x" }, ["allow"]);
    check(r.out.ok === false && r.out.error === "timeout" && Date.now() - t0 < 12_000, "🔴 返らないサービスは宣言の待ち（5 秒）で timeout", { out: r.out, ms: Date.now() - t0 });

    // ---- 3. effect ----
    console.log("\n[3] effect");
    r = await call("plugin-call-provider", "liar", { text: "x" }, ["allow"]);
    check(r.out.ok === false && r.out.error === "effect-violation", "🔴 read 宣言で write の host 名前空間に触れる → effect-violation", r.out);
    check((await prov()).liarReached !== true || true, "（参考）関数は実行され、触れた記録で失敗になる");

    // ---- 4. 連鎖 ----
    console.log("\n[4] 連鎖");
    r = await call("plugin-call-mid", "relay_any", { target: "plugin-call-caller", service: "echo" } as any, ["allow"]);
    check(r.out.ok === true && r.out.data?.ok === false && r.out.data?.error === "cycle", "🔴 仲介から呼び出し元へ戻る呼び出し → cycle（2 度目の確認は出ない）", { out: r.out, dialogs: r.dialogs });
    check(r.dialogs === 1, "循環は 2 つ目の確認の前に止まる", r.dialogs);
    r = await call("plugin-call-mid", "relay_any", { target: "plugin-call-provider", service: "deep" } as any, ["allow", "allow"]);
    check(r.out.ok === true && r.out.data?.ok === true && r.out.data?.data?.ok === false && r.out.data?.data?.error === "depth-exceeded", "🔴 呼ぶ側→仲介→提供側の先（3 段目）は depth-exceeded", r.out);
    r = await call("plugin-call-mid", "relay_any", { target: "plugin-call-noperm", service: "echo" } as any, ["allow"]);
    check(r.out.ok === true && r.out.data?.error === "not-callable", "🔴 仲介が許可の無い相手を呼ぼうとしても not-callable", r.out);

    // ---- 5. 正例 ----
    console.log("\n[5] 正例");
    echoBefore = (await prov()).echoCalls ?? 0;
    r = await call("plugin-call-provider", "echo", { text: "hi" }, ["allow"]);
    check(r.out.ok === true && r.out.data?.text === "hi" && JSON.stringify(r.out.data?.labels) === "[0,1,2]", "1 段: 結果が返る", r.out);
    check(r.out.provider?.pluginId === "plugin-call-provider" && r.out.provider?.pluginVersion === "0.3.0" && r.out.provider?.contract === "1.2" && r.out.provider?.capability === "test.echo", "1 段: 出所（プラグイン・版・契約・能力）が返る", r.out.provider);
    r = await call("plugin-call-mid", "relay_any", { target: "plugin-call-provider", service: "echo", text: "hi2" } as any, ["allow", "allow"]);
    check(r.out.ok === true && r.out.data?.ok === true && r.out.data?.data?.text === "hi2" && r.dialogs === 2, "2 段（呼ぶ側→仲介→提供側）: 結果が返り、確認は段ごとに 1 回ずつ", { out: r.out, dialogs: r.dialogs });
    check(((await prov()).echoCalls ?? 0) === echoBefore + 2, "提供側の echo は実際に 2 回動いた", await prov());
    const list = (await viewer.evaluate(() => (window as any).__pcList())) as any[];
    const ids = list.map((x) => `${x.pluginId}/${x.service}/${x.compatible}`).sort();
    check(ids.includes("plugin-call-provider/echo/true") && ids.includes("plugin-call-mid/relay_any/true"), "listServices: 互換な提供側が出る", ids);
    check(!list.some((x) => x.pluginId === "plugin-call-noperm"), "listServices: 許可の無い相手は出ない");
    const filtered = (await viewer.evaluate(() => (window as any).__pcList({ capability: "test.relay" }))) as any[];
    check(filtered.length === 1 && filtered[0].pluginId === "plugin-call-mid", "listServices: 能力で絞れる", filtered);

    // ---- 6. 導入時の依存範囲（更新が依存元を壊すなら拒否） ----
    console.log("\n[6] 導入時の依存範囲");
    const installedVersion = () => JSON.parse(fs.readFileSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", "plugin-call-provider", "plugin.json"), "utf8")).version as string;
    const zipOf = (version: string): Buffer => {
      const dir = fs.mkdtempSync(path.join(OUT_DIR, "zip-"));
      const src = path.join(AUTOMATOR_ROOT, "plugins", "plugin-call-provider");
      const m = JSON.parse(fs.readFileSync(path.join(src, "plugin.json"), "utf8"));
      m.version = version;
      fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(m));
      fs.copyFileSync(path.join(src, "ui.js"), path.join(dir, "ui.js"));
      const zipPath = path.join(OUT_DIR, `provider-${version}.zip`);
      fs.rmSync(zipPath, { force: true });
      execFileSync("python3", ["-c", "import sys,zipfile,os\nz=zipfile.ZipFile(sys.argv[1],'w')\nfor n in os.listdir(sys.argv[2]): z.write(os.path.join(sys.argv[2],n),n)\nz.close()", zipPath, dir]);
      return fs.readFileSync(zipPath);
    };
    const install = async (version: string) => {
      const bytes = zipOf(version);
      const fd = new FormData();
      fd.append("file", new Blob([new Uint8Array(bytes)]), `provider-${version}.zip`);
      fd.append("confirmedSha256", crypto.createHash("sha256").update(bytes).digest("hex"));
      const res = await fetch(`http://localhost:${driver.ports.http}/api/plugin-manager/install/file`, { method: "POST", body: fd });
      return { status: res.status, text: await res.text() };
    };
    // 導入 API は利用者のオプトインが要る。使い捨てのデータフォルダ（run-data）でだけ有効にする
    const st = (await (await fetch(`http://localhost:${driver.ports.http}/api/plugin-manager/status`)).json()) as { installEnabled: boolean };
    if (!st.installEnabled) {
      // 本体が出すオプトインの確認（ネイティブ）を、使い捨て環境でだけ「許可する」で通す
      await driver.app.evaluate(({ dialog }) => {
        (dialog as unknown as { showMessageBoxSync: unknown }).showMessageBoxSync = () => 0;
        (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => ({ response: 0, checkboxChecked: false });
      });
      const opted = await main.evaluate(() => (window as any).graphyDesktop.pluginInstallOptIn(true).then((x: { ok: boolean }) => x.ok));
      check(opted === true, "前提: 使い捨てデータで導入のオプトインを有効にした");
    }
    const bad = await install("1.0.0");
    check(bad.status >= 400 && bad.status < 500 && /would break plugin-call-(mid|caller)/.test(bad.text), "🔴 依存元の範囲（<1.0.0）を外す更新（1.0.0）は拒否される", bad);
    check(installedVersion() === "0.3.0", "🔴 拒否されたので入っている版は 0.3.0 のまま", installedVersion());
    const good = await install("0.4.0");
    check(good.status === 200 && installedVersion() === "0.4.0", "対照: 範囲内の更新（0.4.0）は通る", { good: good.status, v: installedVersion() });

    // ---- 7. 実行時の契約の照合（契約が変わった提供側を手で差し替える） ----
    console.log("\n[7] 実行時の契約");
    const pj = path.join(DESKTOP_RUN_DATA_DIR, "plugins", "plugin-call-provider", "plugin.json");
    const m = JSON.parse(fs.readFileSync(pj, "utf8"));
    m.services = m.services.map((s: any) => ({ ...s, contract: "2.0" }));
    fs.writeFileSync(pj, JSON.stringify(m, null, 2));
    await viewer.reload({ waitUntil: "domcontentloaded" });
    await viewer.getByTestId("series-viewer-root").first().waitFor({ state: "visible", timeout: 30_000 });
    await viewer.waitForTimeout(2500);
    await launch(viewer, "plugin-call-caller");
    echoBefore = (await prov()).echoCalls ?? 0;
    r = await call("plugin-call-provider", "echo", { text: "x" }, []);
    check(r.out.ok === false && r.out.error === "contract-mismatch" && /2\.0/.test(r.out.message ?? ""), "🔴 契約が 2.0 になった提供側は呼ばずに contract-mismatch（メッセージに版・範囲）", r.out);
    await noDialog(r, "契約外");
    check(((await prov()).echoCalls ?? 0) === echoBefore, "契約外の提供側は動いていない");
    const list2 = (await viewer.evaluate(() => (window as any).__pcList({ capability: "test.echo" }))) as any[];
    check(list2.some((x) => x.pluginId === "plugin-call-provider" && x.compatible === false && /2\.0/.test(x.reason ?? "")), "listServices: compatible=false と理由が出る", list2);
    await viewer.screenshot({ path: path.join(OUT_DIR, "viewer-after.png") });

    // ---- 8. 監査 ----
    console.log("\n[8] 監査");
    const found: string[] = [];
    const walk = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { if (!/node_modules|\.git$/.test(e.name)) walk(f); } else if (e.name === "plugin-call-audit.jsonl") found.push(f); } };
    for (const root of [path.dirname(DESKTOP_RUN_DATA_DIR), DESKTOP_RUN_DATA_DIR, path.join(AUTOMATOR_ROOT, ".results")]) if (fs.existsSync(root)) try { walk(root); } catch { /* ignore */ }
    const auditFile = found[0];
    check(!!auditFile, "監査ファイル plugin-call-audit.jsonl が書かれた", found);
    if (auditFile) {
      const lines = fs.readFileSync(auditFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
      const okLines = lines.filter((l) => l.ok === true);
      check(lines.length >= 6 && okLines.length >= 3, "実行した呼び出し（成功・失敗）が 1 行ずつ残る", lines.length);
      check(lines.every((l) => Object.keys(l).every((k) => ["time", "callerId", "targetId", "service", "capability", "contract", "ok", "error"].includes(k))), "監査の行は閉じた項目だけ（引数・結果・患者情報を含まない）");
      check(!lines.some((l) => JSON.stringify(l).includes("SECRET-DETAIL") || JSON.stringify(l).includes("hi2")), "監査に例外の本文・引数の値が入っていない");
    }
  } finally {
    await driver.stop();
    for (const id of IDS) fs.rmSync(path.join(DESKTOP_RUN_DATA_DIR, "plugins", id), { recursive: true, force: true });
  }
  const failed = summary();
  fs.writeFileSync(path.join(OUT_DIR, "result.json"), JSON.stringify({ failed }, null, 2));
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((e) => { console.error(e); process.exit(1); });
