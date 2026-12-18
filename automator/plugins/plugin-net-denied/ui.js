/* 実機検証用プラグイン（負例: network の権限なし）。host を window.__netDeniedHost に置くだけ。 */
export async function activate(host) {
  window.__netDeniedHost = host;
}
