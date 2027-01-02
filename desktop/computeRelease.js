// Colab の GPU（ランタイム）を解放する前の確認。解放すると、そこで実行中のジョブは失敗する。
// ジョブを失敗させうる操作（解放・計算機の削除・ログアウト・プラグインからの解放・表示の異常終了後の案内）は
// すべて guard を通す。アプリの終了は quitFlow の確認が別にある。Electron には触れない（窓は computeReleaseConfirm.js）。

/** その計算機たちで実行中のジョブ。待ちのジョブは数えない。 */
function runningOn(jobs, endpointIds) {
  return (Array.isArray(jobs) ? jobs : []).filter((j) => j && j.state === "RUNNING" && endpointIds.includes(j.endpointId));
}

/**
 * @param deps.ids      解放する計算機の id（ランタイムを確保しているもの）
 * @param deps.call     computeBridge.call
 * @param deps.confirm  ({ jobs }) => Promise<boolean>（jobs が null＝実行中か確かめられなかった）
 * @returns Promise<boolean> 解放してよいなら true
 */
async function guard({ ids, call, confirm }) {
  if (!ids.length) return true;
  const r = await call("GET", "/api/compute/jobs");
  // 内部経路が無い＝backend にこの接続先を入れていないので、走っているジョブは無い
  if (r.error === "main-channel-disabled") return true;
  const jobs = r.ok && Array.isArray(r.body) ? runningOn(r.body, ids) : null;
  if (jobs && jobs.length === 0) return true;
  if (!(await confirm({ jobs }))) return false;
  // 解放する前に backend へ知らせる（失敗の理由を「解放した」と残す）。届かなくても解放はする
  const targets = jobs ? [...new Set(jobs.map((j) => j.endpointId))] : ids;
  for (const id of targets) {
    const p = await call("POST", `/api/internal/compute/endpoints/${encodeURIComponent(id)}/releasing`);
    if (!p.ok) console.error(`[compute] releasing ${id} を backend へ知らせられません (status=${p.status})`);
  }
  return true;
}

module.exports = { guard, runningOn };
