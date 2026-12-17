// GRAPHY-Next — ウィンドウ位置記憶の幾何判定（純関数のみ）
//
// `windowState.js` から Electron 依存を切り離した部分。ここには electron を require せず、
// 矩形の計算だけを置く。復元位置の判定はこの機能の核であり、実機でしか踏めない不具合
// （大きなモニタで保存 → 小さな画面で復元 → 下端が画面外）を出したので、
// **単体テストで守る**（`windowGeometry.test.js`）。
//
// 設計: fw/window-position-memory.md §5

/** 4 辺が有限で面積を持つ矩形か。 */
function isFiniteRect(r) {
  return (
    !!r &&
    ["x", "y", "width", "height"].every((k) => Number.isFinite(r[k])) &&
    r.width > 0 &&
    r.height > 0
  );
}

/** 2 矩形の重なり寸法。 */
function overlapSize(a, b) {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.width, b.x + b.width);
  const bottom = Math.min(a.y + a.height, b.y + b.height);
  return { width: Math.max(0, right - x), height: Math.max(0, bottom - y) };
}

/**
 * `rect` から `hole` を差し引いて残る部分（最大 4 片）。重なりが無ければ rect をそのまま返す。
 * 面積の残りだけを見るので、断片が細切れでも判定には影響しない。
 */
function subtractRect(rect, hole) {
  const ov = overlapSize(rect, hole);
  if (ov.width <= 0 || ov.height <= 0) return [rect];

  const left = Math.max(rect.x, hole.x);
  const right = Math.min(rect.x + rect.width, hole.x + hole.width);
  const top = Math.max(rect.y, hole.y);
  const bottom = Math.min(rect.y + rect.height, hole.y + hole.height);

  const out = [];
  if (rect.y < top) out.push({ x: rect.x, y: rect.y, width: rect.width, height: top - rect.y });
  if (bottom < rect.y + rect.height) {
    out.push({ x: rect.x, y: bottom, width: rect.width, height: rect.y + rect.height - bottom });
  }
  if (rect.x < left) out.push({ x: rect.x, y: top, width: left - rect.x, height: bottom - top });
  if (right < rect.x + rect.width) {
    out.push({ x: right, y: top, width: rect.x + rect.width - right, height: bottom - top });
  }
  return out.filter((r) => r.width > 0 && r.height > 0);
}

/**
 * 矩形が workArea の**和集合に完全に収まっている**か。
 *
 * 「タイトルバーがつかめる程度に見えているか」ではなく**全体が見えているか**を見るのが要点。
 * 前者だと、大きなモニタで保存した位置を小さな画面で復元したとき、上端だけ画面内に入って
 * 下端が数百 px はみ出した状態が「合格」になってしまう（利用者からは操作できない＝
 * 「アプリが起動しない」ように見える）。
 *
 * 逆に、2 画面に跨がった配置は和集合に収まるので**そのまま維持される**。
 */
function isFullyVisible(rect, workAreas) {
  let remain = [rect];
  for (const wa of workAreas || []) {
    const next = [];
    for (const r of remain) next.push(...subtractRect(r, wa));
    remain = next;
    if (remain.length === 0) return true;
  }
  return remain.length === 0;
}

/**
 * 保存 bounds を現在のディスプレイ構成に照らして検証する（迷子防止の中核）。
 *
 * 1. 保存なし/数値異常 → 既定サイズだけ返す（x,y 省略 = Electron がプライマリ中央に置く）
 * 2. `targetWorkArea` に収まるようサイズを縮小
 * 3. 全体が見えていなければ `targetWorkArea` の内側へ移動（縮小済みなので必ず収まる）
 *
 * @param {any} saved                       保存された bounds
 * @param {{width:number,height:number}} def 既定サイズ
 * @param {{x:number,y:number,width:number,height:number}} targetWorkArea
 *        最も重なるディスプレイの workArea（Electron の `getDisplayMatching` の結果を渡す）
 * @param {Array<{x:number,y:number,width:number,height:number}>} workAreas 全ディスプレイの workArea
 * @returns {{x?:number,y?:number,width:number,height:number}}
 */
function sanitizeBounds(saved, def, targetWorkArea, workAreas) {
  const dw = Math.round(def.width);
  const dh = Math.round(def.height);

  if (!isFiniteRect(saved) || !isFiniteRect(targetWorkArea)) {
    return { width: dw, height: dh };
  }

  const wa = targetWorkArea;
  let x = Math.round(saved.x);
  let y = Math.round(saved.y);
  const width = Math.min(Math.round(saved.width), wa.width);
  const height = Math.min(Math.round(saved.height), wa.height);

  if (!isFullyVisible({ x, y, width, height }, workAreas)) {
    x = Math.max(wa.x, Math.min(x, wa.x + wa.width - width));
    y = Math.max(wa.y, Math.min(y, wa.y + wa.height - height));
  }

  return { x, y, width, height };
}

/** 作業領域のこの割合以上（幅・高さとも）の保存サイズは、利用者が選んだ大きさではないとみなす。 */
const OVERSIZE_RATIO = 0.9;

/** 幅・高さとも workArea の ratio 以上か（最大化の名残で保存された「いっぱいの大きさ」の判定）。 */
function isNearWorkArea(rect, wa, ratio = OVERSIZE_RATIO) {
  if (!isFiniteRect(rect) || !isFiniteRect(wa)) return false;
  return rect.width >= wa.width * ratio && rect.height >= wa.height * ratio;
}

/** 既定サイズを anchor の右端・上端寄せに置く（中央に置いて下の画面を隠さない）。anchor に収まるよう縮める。 */
function rightAlignedBounds(def, anchor, margin = 16) {
  const width = Math.min(Math.round(def.width), anchor.width);
  const height = Math.min(Math.round(def.height), anchor.height);
  return {
    x: Math.max(anchor.x, anchor.x + anchor.width - width - margin),
    y: anchor.y + Math.min(margin, Math.max(0, anchor.height - height)),
    width,
    height,
  };
}

/**
 * 見ながら使う小さな窓（アシスタントなど）の初回 bounds。
 * - 保存が無い／作業領域の 9 割以上（最大化の名残）→ 既定サイズ。anchorWorkArea があれば右端寄せ、無ければ位置なし。
 * - それ以外は通常の sanitizeBounds。どちらも min 以上にする。
 */
function sanitizeCompactBounds(saved, def, targetWorkArea, workAreas, anchorWorkArea, min) {
  const minW = (min && min.width) || 0;
  const minH = (min && min.height) || 0;
  const fit = (b) => ({ ...b, width: Math.max(b.width, minW), height: Math.max(b.height, minH) });
  if (isFiniteRect(saved) && isFiniteRect(targetWorkArea) && !isNearWorkArea(saved, targetWorkArea)) {
    return fit(sanitizeBounds(saved, def, targetWorkArea, workAreas));
  }
  if (isFiniteRect(anchorWorkArea)) return fit(rightAlignedBounds(def, anchorWorkArea));
  return fit({ width: Math.round(def.width), height: Math.round(def.height) });
}

module.exports = {
  isFiniteRect, overlapSize, subtractRect, isFullyVisible, sanitizeBounds,
  OVERSIZE_RATIO, isNearWorkArea, rightAlignedBounds, sanitizeCompactBounds,
};
