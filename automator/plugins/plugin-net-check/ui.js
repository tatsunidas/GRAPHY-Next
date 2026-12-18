/*
 * 実機検証用プラグイン（host.net・findStudies・loadSettings / saveSettings・secrets）。
 * 起動されたら host を window.__netHost に置くだけ。操作は automator（pluginNetCheck.ts）が page.evaluate で行う。
 */
export async function activate(host) {
  window.__netHost = host;
}
