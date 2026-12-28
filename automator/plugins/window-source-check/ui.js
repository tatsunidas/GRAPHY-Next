/* 実機検証用: host を検査から呼べるように window に置くだけ。 */
export async function activate(host) {
  window.__wsHost = host;
}
