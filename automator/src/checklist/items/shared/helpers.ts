import type { Page } from "@playwright/test";
import type { StepRecorder } from "../../types.js";
import { dismissStartupDialogs } from "../../../common/dismissDialogs.js";

/**
 * MainScreen の React マウントが完了していることを検地する（driver.start() 直後や reload 直後は
 * `domcontentloaded` が発火していても React が未マウントのことがあり、そこで reload/操作すると
 * 白紙のまま固まる罠を実機で踏んだ。「実際に触れる要素が出るまで待つ」に統一する）。
 */
export async function waitForMainScreenReady(page: Page, timeoutMs = 20_000): Promise<void> {
  await page.getByTestId("search-patientid-input").waitFor({ state: "visible", timeout: timeoutMs });
}

/**
 * MainScreen で無条件検索 → 先頭スタディの行クリックまで行う（selectedStudy を確定させる）。
 * Export/Send 等、スタディ選択を前提とするメニュー項目の検証で共通に使う。
 */
export async function selectFirstStudy(page: Page, recorder: StepRecorder): Promise<void> {
  await waitForMainScreenReady(page);
  recorder.step("MainScreen の初期マウントを確認");
  // アプリ内更新通知（新しい版が公開されると毎回出る）が前面を覆い、以降のクリックを吸うので閉じる。
  // 通知は更新確認の応答後に出るため、出るまで少し待ってから探す。
  await page.waitForTimeout(2500);
  await dismissStartupDialogs(page);

  page.once("dialog", (d) => void d.accept().catch(() => {}));
  const dateInputs = page.locator('input[type="date"]');
  await dateInputs.nth(0).fill("");
  await dateInputs.nth(1).fill("");
  await page.getByTestId("search-submit-button").click();
  recorder.step("無条件検索でスタディ一覧を取得");

  const studyRow = page.locator('[data-testid^="study-row-"]').first();
  await studyRow.waitFor({ state: "visible", timeout: 15_000 });
  await studyRow.click();
  recorder.step("先頭のスタディ行をクリック");
}

/**
 * MainScreen で無条件検索 → 先頭スタディ → 先頭シリーズの順にクリックし、series-viewer-root の
 * 表示（＝Viewer2D マウント）まで待つ。`10-viewer2d-core.item-07` で確立した手順の共通化。
 */
export async function openFirstSeriesInViewer(page: Page, recorder: StepRecorder): Promise<void> {
  await selectFirstStudy(page, recorder);

  const seriesRow = page.locator('[data-testid^="series-row-"]').first();
  await seriesRow.waitFor({ state: "visible", timeout: 15_000 });
  await seriesRow.click();
  recorder.step("先頭のシリーズ行をクリック");

  const viewerRoot = page.getByTestId("series-viewer-root");
  await viewerRoot.waitFor({ state: "visible", timeout: 15_000 });
  recorder.step("series-viewer-root の表示を確認");

  // cornerstone のレンダリング完了を待つ（初期ロード猶予）。
  await page.waitForTimeout(1500);
}

/**
 * 先頭スタディの行頭をチェックする。匿名化・エクスポート・送信の対象は、一覧で**チェックしたスタディ**だけ
 * （2026-12-04。行を選択しただけでは対象にならず、開けない）。`selectFirstStudy` のあとに呼ぶ。
 */
export async function checkFirstStudy(page: Page, recorder: StepRecorder): Promise<void> {
  const testId = await page.locator('[data-testid^="study-row-"]').first().getAttribute("data-testid");
  const uid = (testId ?? "").replace("study-row-", "");
  await page.getByTestId(`study-check-${uid}`).check();
  recorder.step("先頭スタディの行頭をチェック（匿名化・エクスポート・送信の対象）");
}
