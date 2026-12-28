/**
 * ROI の頂点（画素座標）が変わったかを判定するための文字列。
 * 合計などへ縮めない。楕円や円の持ち手は中心について対称で、大きさを変えても合計が変わらない。
 */
export function pointsSignature(points: ReadonlyArray<ReadonlyArray<number>>): string {
  return points.map((p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(";");
}
