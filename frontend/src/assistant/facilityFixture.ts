/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 施設の資料の検索を評価するための例の設定（実際の院内資料の形に近い。テスト・スパイク用。製品の本体からは読まない）。
// 患者情報・実在の施設名・実在の番号は入れない。
import type { FacilityConfig } from "../settings/facilityView";

const link = (id: string, title: string, url: string, note: string | null = null) => ({ id, type: "link" as const, title, url, note, body: null });
const card = (id: string, title: string, body: string, note: string | null = null, url: string | null = null) => ({ id, type: "card" as const, title, url, note, body });

export const FACILITY_FIXTURE: FacilityConfig = {
  title: "放射線科 院内資料",
  updatedAt: "2026-11-18",
  contact: "mailto:rad-info@example.org",
  groups: [
    {
      id: "contacts", title: "連絡先", groups: [],
      items: [
        card("duty-phone", "当直・緊急の連絡先", "放射線科の当直の内線は 1234。時間外の緊急の撮影依頼は、まず当直の技師へ電話する。", "平日 17:00 から翌朝 8:30、休日は終日"),
        card("it-help", "システム障害のときの連絡", "PACS・レポートシステムが使えないときは、情報システム課の内線 5678 へ。復旧までは紙の依頼票で運用する。"),
        link("phone-book", "院内電話帳", "https://intranet.example.org/phonebook", "部署別の内線一覧"),
      ],
    },
    {
      id: "protocols", title: "撮影プロトコル",
      items: [],
      groups: [
        {
          id: "mri", title: "MRI", groups: [],
          items: [
            link("mri-head", "頭部 MRI の撮影プロトコル", "https://intranet.example.org/protocols/mri-head", "脳卒中疑いは拡散強調像と MRA を先に撮る"),
            link("mri-pituitary", "下垂体 MRI のプロトコル", "https://intranet.example.org/protocols/mri-pituitary", "ダイナミック造影の撮り方"),
            card("mri-safety", "MRI 検査の安全確認", "ペースメーカー・人工内耳・動脈瘤クリップは、機種を確認するまで検査室へ入れない。金属の持ち込みは問診票で確認する。"),
          ],
        },
        {
          id: "ct", title: "CT", groups: [],
          items: [
            link("ct-chest", "胸部 CT の撮影プロトコル", "https://intranet.example.org/protocols/ct-chest", "薄いスライスで肺野条件を追加"),
            link("ct-abd", "腹部ダイナミック CT のプロトコル", "https://intranet.example.org/protocols/ct-abd", "動脈相・門脈相・平衡相のタイミング"),
            card("ct-pe", "肺塞栓の CT", "造影のタイミングは肺動脈のピークに合わせる。D ダイマーが高く、腎機能が許せば造影 CT を優先する。"),
          ],
        },
      ],
    },
    {
      id: "contrast", title: "造影剤", groups: [],
      items: [
        card("contrast-allergy", "造影剤アレルギーの対応", "過去に造影剤で副作用があった人は、ステロイド前投薬の可否を主治医と決める。症状が出たら投与を止めて、救急カートを呼ぶ。", "重い症状はアナフィラキシーの手順へ"),
        card("contrast-renal", "腎機能と造影剤", "eGFR が 30 未満は原則として造影を避け、必要なときは補液と放射線科医の判断を入れる。", "腎機能の基準値の一覧あり"),
        link("contrast-consent", "造影剤の同意書", "https://intranet.example.org/forms/contrast-consent", "検査前に署名をもらう"),
      ],
    },
    {
      id: "reporting", title: "読影・レポート", groups: [],
      items: [
        link("report-template", "レポートのテンプレート集", "https://intranet.example.org/reporting/templates", "部位別の定型文"),
        card("critical-findings", "緊急の所見の連絡", "気胸・出血・大動脈解離などの緊急の所見は、レポートの完成を待たず、その場で主治医へ電話連絡する。連絡した時刻と相手を記録する。"),
        link("peer-review", "読影の質のレビュー", "https://intranet.example.org/reporting/peer-review", "月に一度の症例検討"),
      ],
    },
    {
      id: "equip", title: "装置・運用", groups: [],
      items: [
        link("schedule-mri", "MRI の予約枠", "https://intranet.example.org/schedule/mri", "枠の追加は技師長へ"),
        card("sedation", "小児の鎮静", "MRI で鎮静が必要な小児は、麻酔科の評価と絶食の確認を済ませてから予約する。検査中はパルスオキシメータを付ける。"),
        link("radiation-dose", "被ばく線量の管理", "https://intranet.example.org/safety/dose", "診断参考レベルの確認"),
        card("pregnancy", "妊娠中の患者の検査", "妊娠の可能性を問診で確認する。CT は必要性を医師が判断し、代わりに超音波・MRI を提案する。"),
      ],
    },
  ],
};

/** 資料にある質問（正解の項目 id つき。言い換え・長めの文を含む）。 */
export const FACILITY_ASKS: { q: string; id: string }[] = [
  { q: "当直の連絡先は？", id: "duty-phone" },
  { q: "夜間に緊急で撮影を頼むにはどこに電話しますか", id: "duty-phone" },
  { q: "PACS が止まったときの連絡先を教えて", id: "it-help" },
  { q: "院内の内線を調べたい", id: "phone-book" },
  { q: "頭部 MRI のプロトコルは？", id: "mri-head" },
  { q: "脳卒中が疑われるときの MRI の撮り方", id: "mri-head" },
  { q: "下垂体のダイナミック造影の撮影方法", id: "mri-pituitary" },
  { q: "ペースメーカーの人は MRI を受けられる？", id: "mri-safety" },
  { q: "胸部 CT の撮影条件を知りたい", id: "ct-chest" },
  { q: "腹部のダイナミック CT のタイミング", id: "ct-abd" },
  { q: "肺塞栓が疑われるときの CT はどうする", id: "ct-pe" },
  { q: "造影剤アレルギーの対応は？", id: "contrast-allergy" },
  { q: "造影剤で副作用が出たらどうしますか", id: "contrast-allergy" },
  { q: "腎機能が悪い患者に造影してよい？", id: "contrast-renal" },
  { q: "造影剤の同意書はどこにありますか", id: "contrast-consent" },
  { q: "レポートのテンプレートが欲しい", id: "report-template" },
  { q: "気胸を見つけたとき、主治医へどう連絡する？", id: "critical-findings" },
  { q: "読影のレビューはいつ行われますか", id: "peer-review" },
  { q: "MRI の予約枠を増やしたい", id: "schedule-mri" },
  { q: "子どもの MRI で鎮静が必要な場合の手順", id: "sedation" },
  { q: "被ばく線量の管理について", id: "radiation-dose" },
  { q: "妊娠している患者の CT はどうしますか", id: "pregnancy" },
];

/** 資料に無い質問（0 件で返ることを必須とする）。資料に出ない語だけで作る。 */
export const FACILITY_NONE: string[] = [
  "明日の天気と夕食のレシピを教えて",
  "サッカーのワールドカップの優勝国は",
  "最新のスマートフォンの比較",
  "株価の見通しと為替の動き",
  "京都の観光地のおすすめ",
  "プログラミング言語の選び方",
  "",
];
