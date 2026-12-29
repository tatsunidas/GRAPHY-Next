/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "roiCompare." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "roiCompare.title": "2 つの ROI の比較",
  "roiCompare.target": "対象 A",
  "roiCompare.reference": "参照 B",
  "roiCompare.swap": "入れ替え",
  "roiCompare.ratio": "比 A ÷ B",
  "roiCompare.difference": "差 A − B",
  "roiCompare.michelson": "コントラスト（Michelson）",
  "roiCompare.weber": "コントラスト（Weber）",
  "roiCompare.na": "計算不可",
  "roiCompare.note": "A・B は各 ROI の平均値（A: {{a}} ／ B: {{b}}）。CSV のコピーと保存には、この比較の行も入ります。",
  "roiCompare.warn.noValues": "画素値の統計を出せない ROI があるため、比較できません。",
  "roiCompare.warn.unitMismatch": "単位が違うため、比較できません。",
  "roiCompare.warn.referenceZero": "参照の平均が 0 のため、比と Weber コントラストは計算できません。",
  "roiCompare.warn.negative": "負の値があるため、比とコントラストは大小の指標として読めないことがあります。差を見てください。",
  "roiCompare.warn.negativeMichelson": "Michelson コントラストは 0 以上の値どうしの式なので、負の値があるときは出しません。",
  "roiCompare.warn.sumZero": "A と B の和が 0 のため、Michelson コントラストは計算できません。",
};

export default dict;
