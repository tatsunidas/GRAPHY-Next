/*
 * アプリの全部の窓（後から開く 2D・3D を含む）の pageerror と console.error を集める。
 * driver.start() の直後に呼ぶ。起動中に済んだ読み込みのエラーは拾えない。
 */
import type { ElectronApplication } from "@playwright/test";

export function collectPageErrors(app: ElectronApplication): string[] {
  const errors: string[] = [];
  const where = (url: string | undefined) => (url ?? "").replace(/^[^#]*#?/, "").split("?")[0] || "main";
  // 開発者ツールの窓（GRAPHY_DEV=1 で開く）は本体ではないので数えない
  const devtools = (url: string | undefined) => !!url && url.startsWith("devtools://");
  app.context().on("weberror", (e) => {
    const url = e.page()?.url();
    if (!devtools(url)) errors.push(`[${where(url)}] pageerror: ${String(e.error()).slice(0, 200)}`);
  });
  app.context().on("console", (m) => {
    const url = m.page()?.url();
    if (m.type() === "error" && !devtools(url)) errors.push(`[${where(url)}] console.error: ${m.text().slice(0, 200)} @ ${m.location().url.slice(0, 80)}`);
  });
  return errors;
}
