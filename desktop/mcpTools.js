// MCP ツールの登録表・引数の検査・backend への要求の組み立て・許可/拒否の判定。設計: roadmap fw/mcp-server-design.md §6。
// electron に依存しない純モジュール。ツールの一覧の正本は main（ここ）。中継（graphy-mcp）は一覧も判断も持たない。
//
// 🔴 backend へ出す要求は `buildRequest` だけが作り、`checkBackendCall` を必ず通る（許可リストに載る組だけ。拒否リストは二重の備え）。
//    クライアントから来た UID は `projector.resolve` で戻す。解決できなければ要求を作らない（任意のパスを組ませない）。
// 🔴 `effect:"analysis"` は `allowAnalysis` がオンのときだけ一覧に出て、呼べる。
const { UID_RE } = require("./mcpProjection");
const { PLUGIN_ID_RE } = require("./mcpPrefs");
const { DESTINATION_RE } = require("./mcpDicomOps");
const { PACS_STUDY_RE, PACS_SERIES_RE, PACS_JOB_ID_RE, MAX_ITEMS, UNSAFE_KEY_RE, onlyWildcards } = require("./mcpPacs");
const { IO_JOB_ID_RE } = require("./mcpDicomIo");
const { SEND_JOB_ID_RE, MAX_STUDIES: SEND_MAX_STUDIES } = require("./mcpDicomSend");
const { RECIPE_RE, RUN_ID_RE: RECIPE_RUN_RE } = require("./mcpRecipe");
/** 検査のコピー・取り込みのジョブ ID（mcpDbTransfer が作る形）。 */
const JOB_ID_RE = /^dbj_[0-9a-f]{32}$/;

/** backend に出してよい要求（許可リスト）。パスは固定の形だけ。 */
const ALLOWED = [
  ["GET", /^\/api\/status$/],
  ["GET", /^\/api\/albums$/],
  ["GET", /^\/api\/albums\/\d{1,12}\/studies$/],
  ["GET", /^\/api\/studies$/],
  ["GET", /^\/api\/studies\/[0-9.]{1,64}\/series$/],
  ["GET", /^\/api\/studies\/[0-9.]{1,64}\/series\/[0-9.]{1,64}\/layout$/],
  ["GET", /^\/api\/studies\/[0-9.]{1,64}\/series\/[0-9.]{1,64}\/instances$/],
  ["GET", /^\/api\/instances\/[0-9.]{1,64}\/tags$/],
  ["GET", /^\/api\/facility\/config$/],
  ["GET", /^\/api\/ai-results$/],
  ["GET", /^\/api\/ai-models$/],
  ["GET", /^\/api\/ai-findings$/],
  ["GET", /^\/api\/ai-findings\/summary$/],
  ["GET", /^\/api\/dicom\/rtdose$/],
  ["GET", /^\/api\/dicom\/rtplan$/],
  ["GET", /^\/api\/compute\/jobs$/],
  ["GET", /^\/api\/compute\/jobs\/[A-Za-z0-9_-]{1,64}$/],
  ["POST", /^\/api\/radiomics\/features\/jobs$/],
  ["GET", /^\/api\/radiomics\/features\/jobs\/[A-Za-z0-9_-]{1,64}$/],
];

/** 拒否リスト（二重の備え。許可リストに誤って足しても通さない）。起点は backend の DemoModeFilter の一覧。 */
const DENIED = [
  /^\/api\/internal(\/|$)/,
  /^\/api\/(dbadmin|db-transfer|settings|share|plugin-manager|import|nifti|raw|imagej|export|series-extract|anonymizer|recipes)(\/|$)/,
  /^\/api\/dicom\/(send|qr|echo|tls-config)(\/|$)/,
  /^\/api\/instances\/[^/]+\/(file|frames)(\/|$)/,
  /^\/api\/(patients|stats|system)(\/|$)/,
  /\/(cancel|merge|split|apply|run)(\/|$)/,
];

const numberOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const codeOrNull = (v) => (typeof v === "string" && /^[A-Za-z0-9_ ]{1,32}$/.test(v) ? v : null);

/** 線量の要約。画素（values）・UID・自由記述（DoseComment）は返さない。 */
function projectRtDose(d) {
  const s = d?.summary ?? {};
  return { doseUnits: codeOrNull(s.doseUnits), doseType: codeOrNull(s.doseType), summationType: codeOrNull(s.summationType), maxDose: numberOrNull(d?.maxDose), rows: numberOrNull(d?.rows), columns: numberOrNull(d?.columns), frames: numberOrNull(d?.frames) };
}

/** 治療計画の要約。計画とビームの名前は自由記述なので、患者情報の設定がオンのときだけ。 */
function projectRtPlan(plans, includePhi) {
  const text = (v) => (includePhi && typeof v === "string" ? v.slice(0, 64) : undefined);
  return (Array.isArray(plans) ? plans : []).map((p) => {
    const beams = (p?.beams ?? []).map((b) => {
      const first = b?.controlPoints?.[0] ?? {};
      return { number: numberOrNull(b?.number), name: text(b?.name), type: codeOrNull(b?.type), radiationType: codeOrNull(b?.radiationType), energy: numberOrNull(first.energy), gantryAngle: numberOrNull(first.gantryAngle), collimatorAngle: numberOrNull(first.collimatorAngle), couchAngle: numberOrNull(first.couchAngle), meterset: numberOrNull(b?.meterset), dosimeterUnit: codeOrNull(b?.dosimeterUnit), controlPoints: (b?.controlPoints ?? []).length };
    });
    return {
      label: text(p?.label),
      fractions: (p?.fractionGroups ?? []).map((g) => numberOrNull(g?.fractions)),
      beamCount: beams.length,
      // 1 本でも分からなければ合計は出さない。
      totalMeterset: beams.length && beams.every((b) => b.meterset !== null) ? beams.reduce((t, b) => t + b.meterset, 0) : null,
      beams,
    };
  });
}

function checkBackendCall(method, pathname) {
  if (typeof pathname !== "string" || pathname.includes("..") || pathname.includes("?") || pathname.includes("#")) return { ok: false, reason: "bad-path" };
  if (DENIED.some((re) => re.test(pathname))) return { ok: false, reason: "denied" };
  if (!ALLOWED.some(([m, re]) => m === method && re.test(pathname))) return { ok: false, reason: "not-allowed" };
  return { ok: true };
}

const obj = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description, max = 128) => ({ type: "string", description, maxLength: max });
const int = (description, min = 0, max = 1_000_000_000) => ({ type: "integer", description, minimum: min, maximum: max });
const num = (description, min, max) => ({ type: "number", description, minimum: min, maximum: max });
const oneOf = (description, values) => ({ type: "string", description, enum: values, maxLength: 32 });
const ANON_MAX_STUDIES = 20;
const HANDLE = "（list/search の結果に出た値をそのまま渡す）";
const CONTROL_NOTE = "操作の対象は、利用者が今 2D ビューアで選んでいるタイル。元に戻せる（undo_viewer_action）。2D ビューアが開いていなければ no-viewer。";
const EDIT_NOTE = "対象は、利用者が今 2D ビューアで選んでいるタイル。実行のたびに、アプリが利用者に確認する（拒否されると declined）。2D ビューアが開いていなければ no-viewer。";

/**
 * 2D ビューア窓（renderer）へ main が中継して読む種類（固定リスト）。`via: "viewer"` のツールはここにある kind しか作れない。
 * `captureView` は表示中のタイルの画像（画素。`allowViewerCapture` のときだけ。焼き込みの患者情報があり得るので、実行のたびに main が画像を見せて利用者に確認する）。
 * `pluginTool` はプラグインの AI ツール（名前は main の一覧で引き直す。`pluginTools` で公開したプラグインだけ）。
 *    `action` は下の `VIEWER_ACTIONS`（表示操作）と `VIEWER_WRITE_ACTIONS`（allowViewerEdit のときだけ。実行のたびに確認）だけ、
 *    `undo` は main が持つ履歴を戻す操作（窓への kind ではない）。
 */
const VIEWER_KINDS = ["getState", "getMeasurements", "getPaintedRois", "getRefPoints", "getPhaseMatrix", "action", "undo", "pluginTool", "captureView", "get3dState", "set3dPhase", "getEndoState", "setEndoView", "cut3d", "undo3d", "reset3d", "list3dShading", "apply3dShading", "list3dPresets", "apply3dPreset", "set3dSmoothing", "set3dClipBox", "set3dLabelColoring", "set3dRenderMode", "save3dCutSeg", "create3dThresholdSurface", "remove3dThresholdSurface", "simplify3dSurface", "maskReplace", "saveSc", "exportImage", "rtDvh", "rtGamma", "roiSeriesTable"];

/**
 * 外部 AI クライアントが行える 2D ビューアの表示操作（固定リスト）。**すべて元に戻せる display の操作**（allowViewerControl）。
 * 🔴 データを変える write は入れない（下の VIEWER_WRITE_ACTIONS）。アシスタント専用の removeAssistantRoi は UNDO_ONLY_ACTIONS。
 *    frontend/src/assistant/actions/registry.ts の display の action（removeAssistantRoi を除く）と一致することを mcp.test.js が検査する。
 */
const VIEWER_ACTIONS = ["setWindowLevel", "resetWindow", "applyWlPreset", "rotate90", "flipH", "flipV", "invert", "goToSlice", "goToPhase", "setPhaseMatrix", "setOrientation", "setLayout", "setTool", "goToRefPoint"];
/**
 * データを変える操作（allowViewerEdit のときだけ。2D 窓の dryRun で検査してから、main が利用者に**毎回**確認する）。
 * registry.ts の `effect: "write"` と一致することを mcp.test.js が検査する。clearMeasurements は元に戻せない。
 */
const VIEWER_WRITE_ACTIONS = ["createRoi", "createContourRoi", "clearMeasurements", "maskToContour"];
/** 逆操作（undo）でだけ main が再実行する。ツールとしては出さない（アシスタントの出自の印がある ROI だけ消せる）。 */
const UNDO_ONLY_ACTIONS = ["removeAssistantRoi", "undoMaskContours", "restoreSlices"];
/** setTool に渡せるツール（registry.ts の DISPLAY_TOOLS と一致させる）。 */
const DISPLAY_TOOLS = ["windowLevel", "pan", "zoom", "magnify", "length", "angle"];

/**
 * effect: read | analysis | control | edit | capture | transfer | pacs | dicomSend | recipe。`via: "main"` は backend の要求を作らず、main の処理（mcpDbTransfer・mcpDicomIo・mcpDicomOps・mcpPacs・mcpDicomSend）に渡す。
 * `recipe` は allowRecipeRun がオンのときだけ（利用者が画面で作ったレシピ＝取り寄せ → 送信の起動と状況・中止。レシピは作れない・変えられない。画像が PC の外へ出る）。
 * `dicomSend` は allowDicomSend がオンのときだけ（登録済みの宛先へ検査を C-STORE で送る依頼。画像が PC の外へ出る。実行のたびに利用者が確認する）。
 * `pacs` は allowPacsQuery がオンのときだけ（登録済みの DICOM の宛先と自局の状態を見る・疎通確認・照会・自局への取り寄せ。取り寄せは実行のたびに利用者が確認する）。
 * `transfer` は allowDbTransfer がオンのときだけ（検査のコピー・荷物の取り込み・DICOM の書き出しとフォルダからの取り込み。実行の許可とフォルダの選択は、利用者が main のダイアログで行う）。`phiOnly` の引数は includePhi=false では受けない。`via: "viewer"` は backend でなく 2D ビューア窓から読む／操作する。
 * `control` は allowViewerControl がオンのときだけ（利用者の画面が動く）。`edit` は allowViewerEdit がオンのときだけ（データを変える）。
 * `capture` は allowViewerCapture がオンのときだけ（画像を返す。実行のたびに利用者が確認する）。
 */
const TOOLS = [
  { name: "get_status", effect: "read", description: "GRAPHY-Next の稼働状況（版・モード）。", inputSchema: obj({}) },
  { name: "list_albums", effect: "read", description: "アルバムの一覧（id と件数。名前は患者情報の設定がオンのときだけ）。", inputSchema: obj({}) },
  { name: "list_album_studies", effect: "read", description: "アルバムに含まれる検査の一覧。", inputSchema: obj({ albumId: int("アルバムの id", 0) }, ["albumId"]) },
  {
    name: "search_studies",
    effect: "read",
    description: "検査の検索。患者名・患者 ID での絞り込みは、患者情報の設定がオンのときだけ使える。",
    inputSchema: obj({ modality: str("モダリティ（例 CT）", 16), studyDateFrom: str("開始日 YYYYMMDD", 8), studyDateTo: str("終了日 YYYYMMDD", 8), patientName: str("患者名", 128), patientId: str("患者 ID", 64), limit: int("最大件数（既定 50）", 1, 200) }),
    phiOnly: ["patientName", "patientId"],
  },
  { name: "list_series", effect: "read", description: `検査のシリーズ一覧。${HANDLE}`, inputSchema: obj({ study: str("検査の札", 80) }, ["study"]) },
  { name: "get_series_layout", effect: "read", description: `シリーズの 5D（Z/C/T）配置。${HANDLE}`, inputSchema: obj({ study: str("検査の札", 80), series: str("シリーズの札", 80) }, ["study", "series"]) },
  { name: "list_instances", effect: "read", description: `シリーズの画像（インスタンス）一覧。${HANDLE}`, inputSchema: obj({ study: str("検査の札", 80), series: str("シリーズの札", 80) }, ["study", "series"]) },
  { name: "get_tags", effect: "read", description: `画像の DICOM タグ（撮像条件など）。患者情報のタグは設定がオンのときだけ。${HANDLE}`, inputSchema: obj({ instance: str("画像の札", 80) }, ["instance"]) },
  { name: "get_rt_dose_summary", effect: "read", description: `線量（RT Dose）の要約: 単位（GY か RELATIVE）・種類・格子の大きさ・最大線量。RELATIVE の値は Gy ではない。読めない線量は backend-error。${HANDLE}`, inputSchema: obj({ study: str("検査の札", 80), series: str("線量シリーズの札", 80) }, ["study", "series"]) },
  { name: "get_rt_plan_summary", effect: "read", description: `治療計画（RT Plan）の要約: 分割回数、ビームごとの角度・エネルギー・MU。null は記載が無いことを表す（0 ではない）。${HANDLE}`, inputSchema: obj({ study: str("検査の札", 80), series: str("RT Plan シリーズの札", 80) }, ["study", "series"]) },
  {
    name: "compute_rt_dvh",
    effect: "analysis",
    via: "viewer",
    viewerKind: "rtDvh",
    description: `2D ビューアが今出している面の ROI（構造）ごとの DVH の指標（体積・最小・平均・最大・D volume%・V dose）。元データは変えない。構造の名前は患者情報の設定がオンのときだけ。先に RTSTRUCT を読み込むか ROI を描いておく（無ければ rt-no-roi）。2D ビューアが開いていなければ no-viewer。${HANDLE}`,
    inputSchema: obj({ doseSeries: str("線量シリーズの札", 80), dVolumePercent: num("D の体積 %（既定 95）", 0, 100), vDose: num("V の線量（線量の単位。指定したときだけ返す）", 0, 100000) }, ["doseSeries"]),
  },
  {
    name: "compute_rt_gamma",
    effect: "analysis",
    via: "viewer",
    viewerKind: "rtGamma",
    description: `2 つの線量のガンマ解析（合格率・点数・ガンマの平均と最大）。許容値に既定値は無いので、利用者に確かめた値を渡す。合否の判定はしない。2D ビューアが開いていなければ no-viewer。${HANDLE}`,
    inputSchema: obj(
      {
        study: str("検査の札", 80),
        referenceSeries: str("参照の線量シリーズの札", 80),
        evaluatedSeries: str("評価する線量シリーズの札", 80),
        doseDifferencePercent: num("線量差の許容 %", 0.1, 100),
        distanceToAgreementMm: num("距離の許容 mm", 0.1, 50),
        normalization: oneOf("global＝参照の最大線量の割合、local＝各点の線量の割合", ["global", "local"]),
        cutoffPercent: num("この割合（参照の最大線量）未満の点は数えない（既定 10）", 0, 100),
      },
      ["study", "referenceSeries", "evaluatedSeries", "doseDifferencePercent", "distanceToAgreementMm", "normalization"],
    ),
  },
  {
    name: "compute_roi_series_table",
    effect: "analysis",
    via: "viewer",
    viewerKind: "roiSeriesTable",
    description: `2D ビューアが今出している面の ROI を、指定したシリーズの患者の同じ場所（患者座標）に当てて、シリーズ×ROI の値（平均・SD・最小・最大・中央値・画素数・当てたスライス）と、2 つの ROI の比・差・コントラストを返す。座標系が違うなど当てられない組は reason を返し、値は null。元データと ROI は変えない。ROI の名前は患者情報の設定がオンのときだけ。先に ROI を描いておく（無ければ roi-table-no-roi）。2D ビューアが開いていなければ no-viewer。${HANDLE}`,
    inputSchema: obj(
      {
        study: str("検査の札", 80),
        series: { type: "array", description: "当てるシリーズの札（study の中のもの）", minItems: 1, maxItems: 20, items: { type: "string", maxLength: 80 } },
        target: int("比較の対象 A にする ROI の番号（1 始まり。省略は 1）", 1, 1000),
        reference: int("比較の参照 B にする ROI の番号（1 始まり。省略は 2）", 1, 1000),
      },
      ["study", "series"],
    ),
  },
  {
    name: "list_ai_results",
    effect: "analysis",
    description: `保存済みの AI の結果（マスク・確率マップ・図形・派生画像）と、採否の状態（UNREVIEWED・ACCEPTED・REJECTED・ACCEPTED_WITH_CHANGES）、モデル名と版。修正量（Dice・追加と削除のボクセル数と mL。計算できないものは null）は、直して採用した版との差（revision）と、AI の分割で確定してから保存するまでの差（editedBeforeSave）。決めた人・コメント・シリーズの説明は患者情報の設定がオンのときだけ。採否の記録はここからはできない（利用者が画面で決める）。notChecked はファイルを読めず確かめていない件数。${HANDLE}`,
    inputSchema: obj({ unreviewedOnly: { type: "boolean", description: "未確認の結果だけ" } }),
  },
  {
    name: "list_ai_models",
    effect: "analysis",
    description: "入っているプラグインが申告した AI モデルの一覧と、商用利用の確認状態（CONFIRMED・NONCOMMERCIAL・UNCONFIRMED）。申告は本体が確かめていない。UNCONFIRMED は商用可という意味ではない。確認状態の変更はここからはできない。",
    inputSchema: obj({}),
  },
  {
    name: "list_ai_findings",
    effect: "analysis",
    description: `プラグインが記録した検出・分類の実行と所見（確率・位置の患者座標 LPS mm・要確認の印）と、1 件ごとの採否（UNREVIEWED・ACCEPTED・REJECTED）。所見が 0 件の実行も出る。分類名・自由記述・決めた人・コメントは患者情報の設定がオンのときだけ。記録・採否はここからはできない（利用者が画面で決める）。位置や分類はモデルの出力で、本体は正しさを確かめていない。${HANDLE}`,
    inputSchema: obj({ series: str("シリーズの札（省略は全部）", 80) }),
  },
  {
    name: "list_ai_finding_counts",
    effect: "analysis",
    description: `検出・分類の実行の記録がある検査ごとの件数（所見・未確認・採用・却下・未確認のうち要確認の印の数）。一覧に無い検査は「AI の結果が無い」で、0 件とは違う。0 件は異常が無いという意味ではない。needsReview が null は、印を返すモデルが無い。${HANDLE}`,
    inputSchema: obj({}),
  },
  { name: "list_compute_jobs", effect: "read", description: "計算ジョブの一覧と状態。", inputSchema: obj({}) },
  {
    name: "get_facility_resources",
    effect: "read",
    description: "施設が用意した資料（リンク集・参照カード）の一覧。項目ごとに、親グループの並び・題名・メモ・本文・URL を返す。資料は施設の設定ファイルの内容そのもので、リンク先のページは読まない。未設定なら state: missing。質問への答えは、この一覧にあるものだけを根拠にする。",
    inputSchema: obj({}),
  },
  {
    name: "get_viewer_state",
    effect: "read",
    via: "viewer",
    viewerKind: "getState",
    description: "開いている 2D ビューアの表示状態（タイルごとのモダリティ・スライス位置と枚数・窓幅/窓位とその出自 windowSource＝header（DICOM の窓）・computed（自動）・user（手動）・sync（同期）・plugin（プラグイン）・階調関数 voiFunction＝LINEAR・SIGMOID・VOI_LUT・向き・倍率）。2D ビューアが開いていなければ no-viewer。画像そのものは返さない。",
    inputSchema: obj({}),
  },
  {
    name: "get_measurements",
    effect: "read",
    via: "viewer",
    viewerKind: "getMeasurements",
    description: "2D ビューアに描かれた ROI の計測値（長さ・面積・平均・標準偏差など。頂点や UID は返さない。最大 50 件）。クライアントごとに最初の 1 回、利用者の確認が出る。",
    inputSchema: obj({}),
  },
  {
    name: "list_painted_rois",
    effect: "read",
    via: "viewer",
    viewerKind: "getPaintedRois",
    description: "2D ビューアの塗りの ROI（マスク）の一覧。mask（roi_mask_to_contour に渡す符号）・タイル・segment・塗りのあるスライス数・表示中か・時相のあるシリーズでは time（scope: shared＝全時相で同じ形／each＝時相ごと／single＝1 つの時相だけ、count: 時相の数、at: スライス数を数えた時相の番号）。名前は患者情報を返す設定のときだけ。内部の ID・画素は返さない。クライアントごとに最初の 1 回、利用者の確認が出る。",
    inputSchema: obj({}),
  },
  {
    name: "list_reference_points",
    effect: "read",
    via: "viewer",
    viewerKind: "getRefPoints",
    description: "2D ビューアの点の ROI（目印）の一覧。point（go_to_reference_point に渡す符号）・タイル・患者座標（LPS、mm）・表示中か。名前は患者情報を返す設定のときだけ。内部の ID は返さない。クライアントごとに最初の 1 回、利用者の確認が出る。",
    inputSchema: obj({}),
  },
  {
    name: "go_to_reference_point",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "goToRefPoint",
    description: `点の ROI（目印）の位置へ移る。その点のシリーズを出しているタイルと Sync がオンのタイルが、最寄りのスライスになる。point は list_reference_points の値。undo_viewer_action で元のスライスに戻る。${CONTROL_NOTE}`,
    inputSchema: obj({ point: str("list_reference_points の point（例 p1）", 12) }, ["point"]),
  },
  {
    name: "set_window_level",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "setWindowLevel",
    description: `2D ビューアの窓位（center）と窓幅（width）を設定する（モダリティの単位。CT は HU）。${CONTROL_NOTE}`,
    inputSchema: obj({ center: num("窓位", -100000, 100000), width: num("窓幅（0 より大きい。定量マップでは 1 未満も可）", 1e-12, 200000) }, ["center", "width"]),
  },
  { name: "reset_window", effect: "control", via: "viewer", viewerKind: "action", viewerAction: "resetWindow", description: `窓位・窓幅を DICOM の既定に戻す。${CONTROL_NOTE}`, inputSchema: obj({}) },
  {
    name: "apply_window_preset",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "applyWlPreset",
    description: `名前つきの窓条件を適用する（brain=脳・soft=軟部・lung=肺・bone=骨・abdomen=腹部・liver=肝、または利用者のプリセット名）。${CONTROL_NOTE}`,
    inputSchema: obj({ name: str("プリセットの名前", 60) }, ["name"]),
  },
  {
    name: "rotate_view",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "rotate90",
    description: `画像を時計回りに 90 度ずつ回す（times 回。既定 1）。${CONTROL_NOTE}`,
    inputSchema: obj({ times: int("90 度の回数", 1, 3) }),
  },
  { name: "flip_horizontal", effect: "control", via: "viewer", viewerKind: "action", viewerAction: "flipH", description: `左右反転（もう一度呼ぶと戻る）。${CONTROL_NOTE}`, inputSchema: obj({}) },
  { name: "flip_vertical", effect: "control", via: "viewer", viewerKind: "action", viewerAction: "flipV", description: `上下反転（もう一度呼ぶと戻る）。${CONTROL_NOTE}`, inputSchema: obj({}) },
  { name: "invert_colors", effect: "control", via: "viewer", viewerKind: "action", viewerAction: "invert", description: `白黒反転（ネガポジ。もう一度呼ぶと戻る）。${CONTROL_NOTE}`, inputSchema: obj({}) },
  {
    name: "go_to_slice",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "goToSlice",
    description: `指定のスライスへ移動する。index は 0 始まり（N 枚目は N-1、最初は 0、最後は sliceCount-1。sliceCount は get_viewer_state）。範囲外は端に寄せる。${CONTROL_NOTE}`,
    inputSchema: obj({ index: int("0 始まりのスライス番号", 0, 1_000_000) }, ["index"]),
  },
  {
    name: "go_to_phase",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "goToPhase",
    description: `指定の時相へ移動する（複数のシリーズを時間方向に連結したもの、時相の複数あるシリーズ）。index は 0 始まり（N 番目は N-1。時相数は get_viewer_state の phaseCount、いま表示中は phase）。範囲外は端に寄せる。時相が 1 つのシリーズでは何も起きない。${CONTROL_NOTE}`,
    inputSchema: obj({ index: int("0 始まりの時相番号", 0, 1_000_000) }, ["index"]),
  },
  {
    name: "show_phase_matrix",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "setPhaseMatrix",
    description: `時相 × スライスの一覧（4D ナビゲータ）を開く・閉じる。state は open か closed。channel（0 始まり）は開くときに見るチャンネル（省略は今のまま）。時相が 1 つのシリーズ・動画では開けない（navigator-unavailable。可否は get_phase_matrix の available）。表示だけで、画素・保存データは変わらない。${CONTROL_NOTE}`,
    inputSchema: obj({ state: oneOf("open=開く、closed=閉じる", ["open", "closed"]), channel: int("開くときのチャンネル（0 始まり）", 0, 1_000_000) }, ["state"]),
  },
  {
    name: "get_phase_matrix",
    effect: "read",
    via: "viewer",
    viewerKind: "getPhaseMatrix",
    description: "操作中のタイルの時相 × スライスの一覧（4D ナビゲータ）の状態。available・理由・開いているか・時相数 nT・スライス数 nZ・チャンネル数 nC と今の c・欠けたセル missing（t と z、0 始まり）。時相の名前（シリーズ名）は患者情報を返す設定のときだけ。画素は返さない。",
    inputSchema: obj({}),
  },
  {
    name: "set_viewer_orientation",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "setOrientation",
    description: `表示中の面を、原画像（native）と、ボリュームから補間して作る断面（axial=軸位・coronal=冠状・sagittal=矢状）で切り替える。CT/MR のスライス群だけ（使えないときは reformat-unavailable。可否は get_viewer_state の reformatAvailable）。断面の作成には時間がかかる（作成中は reformatLoading）。断面では計測できない。メモリの予算を超える断面は作らない。${CONTROL_NOTE}`,
    inputSchema: obj({ orientation: oneOf("面の向き", ["native", "axial", "coronal", "sagittal"]) }, ["orientation"]),
  },
  {
    name: "set_layout",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "setLayout",
    description: `ビューアの列数（画像を横に並べる数）を設定する。表示するスライスは変わらない。${CONTROL_NOTE}`,
    inputSchema: obj({ cols: int("列数", 1, 8) }, ["cols"]),
  },
  {
    name: "set_tool",
    effect: "control",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "setTool",
    description: `左ボタンのツールを選ぶ（表示・計測表示用のツールだけ）。${CONTROL_NOTE}`,
    inputSchema: obj({ tool: oneOf("ツール名", DISPLAY_TOOLS) }, ["tool"]),
  },
  { name: "get_3d_state", effect: "read", via: "viewer", viewerKind: "get3dState", description: "開いている 3D ビューアの状態: ボリュームの範囲 boundsMm（患者座標 LPS の [L の最小・最大, P, S]・mm）、表示モード、切り取りの回数・消えたボクセル数・体積、「ROI の色で体積を塗る」の状態 labelColoring（enabled・outside＝keep|hide・effective＝シネマティックの VR で効いているか・state・塗っている ROI 数 labelCount とラベルのバイト数 textureBytes は state が ok のときだけ。ROI の名前は返さない）、平滑化の σ（smoothingSigmaMm・mm）と計算中か（smoothingComputing）、時相があれば phase（0 始まり）・phaseCount・phaseHeld（全時相をメモリに保持しているか）と、時相の名前 phaseLabel（患者情報を返す設定のときだけ）、切り抜きの箱 clipBox（中心 centerMm・患者座標 LPS と、大きさ sizeMm・画像の 3 軸の外形。mm）。3D ビューアは利用者が開く。", inputSchema: obj({}) },
  {
    name: "cut_3d_volume",
    effect: "control",
    via: "viewer",
    viewerKind: "cut3d",
    description: "3D ビューアのボリュームを、多角形の形に奥まで抜いて切り取る（表示だけ。元の画像は変わらず、undo_3d_cut で戻せる）。axis は抜く向き（LR=左右、AP=前後、SI=頭尾）。polygon は残り 2 軸の患者座標 LPS（mm）の点列で、LR は [P, S]、AP は [L, S]、SI は [L, P]。mode は inside=内側を消す、outside=内側だけ残す。範囲は get_3d_state の boundsMm を参照。",
    inputSchema: obj(
      {
        axis: oneOf("抜く向き", ["LR", "AP", "SI"]),
        polygon: { type: "array", description: "多角形の点（3〜200 点。各点は残り 2 軸の mm）", minItems: 3, maxItems: 200, items: { type: "array", minItems: 2, maxItems: 2, items: { type: "number", minimum: -100000, maximum: 100000 } } },
        mode: oneOf("切り方", ["inside", "outside"]),
      },
      ["axis", "polygon", "mode"],
    ),
  },
  { name: "list_3d_shading_presets", effect: "read", via: "viewer", viewerKind: "list3dShading", description: "利用者が 3D ビューアの陰影（Cinematic）設定に保存した名前付きプリセットの一覧: id・名前・12 個の値・pathTrace（シネマティックモード＝パストレースの光と質感の 9 個の値）・isDefault（3D を開いたときに自動で使うもの）。読めない保存値の件数 broken も返す。3D ビューアが開いていなくても、開いていれば読める（3D ビューアは利用者が開く）。", inputSchema: obj({}) },
  {
    name: "apply_3d_shading_preset",
    effect: "control",
    via: "viewer",
    viewerKind: "apply3dShading",
    description: "開いている 3D ビューアの陰影（Cinematic）設定へ、保存済みプリセットを適用する（表示だけ。元の画像・保存済みプリセットは変わらない）。プリセットが持つシネマティックモードの光と質感（pathTrace）も一緒に適用する。id か name のどちらか 1 つを渡す（list_3d_shading_presets の値）。名前が重複するときは id で指定する。画像の値域の外の勾配不透明度は値域内へ丸め、clamped=true で返す。MCP から元の設定へ戻す操作は無い（利用者がダイアログで選び直す）。3D ビューアが開いていなければ no-viewer。",
    inputSchema: obj({ id: str("プリセットの id（list_3d_shading_presets）", 24), name: str("プリセットの名前（1〜60 文字）", 60) }),
  },
  { name: "list_3d_presets", effect: "read", via: "viewer", viewerKind: "list3dPresets", description: "3D ビューアの VR プリセット（色・不透明度・陰影）の一覧: builtin（開いている検査で選べる組み込みの名前）と presets（利用者が保存したもの。id・グループの番号 group・保存時のモダリティ）。保存したものの名前 name とグループ名 groupName は、患者情報の設定がオンのときだけ返す。3D ビューアは利用者が開く。", inputSchema: obj({}) },
  {
    name: "apply_3d_preset",
    effect: "control",
    via: "viewer",
    viewerKind: "apply3dPreset",
    description: "開いている 3D ビューアに VR プリセットを適用する（表示だけ。元の画像・保存したプリセットは変わらない）。id（list_3d_presets の保存したものの id、組み込みの名前、または none=グレースケールに戻す）か、name（利用者が保存したプリセットの名前。利用者が名前を言ったとき）のどちらか 1 つ。VR 以外の表示モードでは not-vr-mode。",
    inputSchema: obj({ id: str("保存したものの id、組み込みの名前、または none", 40), name: str("保存したプリセットの名前（1〜60 文字）", 60) }),
  },
  { name: "get_endoscopy_state", effect: "read", via: "viewer", viewerKind: "getEndoState", description: "仮想内視鏡の状態: active（内視鏡中か）、経路上の位置 arcMm と全長 lengthMm、カメラの位置 position・視線 forward・上方向 up（患者座標 LPS・mm）、画角 fovDeg、再生中か playing、断面を出しているか mprPanel。対象は、開いている Virtual endoscopy ウィンドウ（選択中の経路）。ウィンドウは利用者が開く（開いていないときは no-viewer）。経路の作成と内視鏡の開始は利用者が画面で行う。", inputSchema: obj({}) },
  {
    name: "set_3d_smoothing",
    effect: "control",
    via: "viewer",
    viewerKind: "set3dSmoothing",
    description: "開いている 3D ビューアの VR・MIP・MINIP の描画に、ガウス平滑化（σ・mm）を掛ける（表示だけ。元の画像・計測値・切り取りは変わらない。スラブ・直交断面には掛からない）。0 で元に戻す。計算の完了は待たずに返すので、get_3d_state の smoothingComputing が false になるのを確かめる。",
    inputSchema: obj({ sigmaMm: num("σ（mm）。0〜3。0 は平滑化なし", 0, 3) }, ["sigmaMm"]),
  },
  {
    name: "set_3d_clip_box",
    effect: "control",
    via: "viewer",
    viewerKind: "set3dClipBox",
    description: "開いている 3D ビューアの切り抜きの箱を mm で指定する（箱の外を描かない。表示だけで、元の画像・計測値は変わらない）。centerMm は患者座標 LPS の中心、sizeMm は画像の 3 軸の長さ（外形）。片方だけでもよい。今の値と範囲は get_3d_state の clipBox・boundsMm で分かる。ボリュームの外だけになる値は outside-volume で断り、一部がはみ出る場合は内側だけを描く（clamped）。結果は適用後の clipBox と適用前の previousClipBox（戻すときは、適用前の値で同じツールを呼ぶ）。",
    inputSchema: obj({
      centerMm: { type: "array", description: "箱の中心（患者座標 LPS・mm）", minItems: 3, maxItems: 3, items: { type: "number", minimum: -100000, maximum: 100000 } },
      sizeMm: { type: "array", description: "箱の大きさ（画像の 3 軸・mm。0 より大きい）", minItems: 3, maxItems: 3, items: { type: "number", minimum: 0, maximum: 100000 } },
    }),
  },
  {
    name: "set_3d_label_coloring",
    effect: "control",
    via: "viewer",
    viewerKind: "set3dLabelColoring",
    description: "開いている 3D ビューアの「ROI の色で体積を塗る」（シネマティックモードで、3D に取り込んだ ROI の中の体積を ROI の色で塗る。表示だけ。元の画像・計測値・ROI は変わらない）を切り替える。enabled＝塗る・塗らない、outside＝どの ROI にも入らない所の扱い（keep＝元のまま、hide＝消す）。片方だけでもよい。3D に取り込んだ ROI が 0 件のとき enabled=true は no-rois で断る。シネマティックがオフ・VR 以外のときも設定は保存されるが、効くのはシネマティックの VR だけ（結果の effective で分かる）。結果は適用後の値と、適用前の値（previousEnabled・previousOutside。戻すときは同じツールにその値を渡す）。ROI の名前・色は返さない。",
    inputSchema: obj({ enabled: { type: "boolean", description: "ROI の色で体積を塗る" }, outside: { type: "string", enum: ["keep", "hide"], description: "ROI の外。keep＝元のまま / hide＝消す" } }),
  },
  {
    name: "set_endoscopy_view",
    effect: "control",
    via: "viewer",
    viewerKind: "setEndoView",
    description: "仮想内視鏡の、経路上の位置 arcMm（始点からの mm）と視線の向き forward（患者座標 LPS の 3 成分）を変える。片方だけでもよい。対象は、開いている Virtual endoscopy ウィンドウ（選択中の経路）。ウィンドウは利用者が開く（開いていないときは no-viewer）。内視鏡の開始と経路の作成は利用者が画面で行う（内視鏡でないときは no-endoscopy。動画を保存している間は busy）。上下の向きは経路に対して ±85° に丸める。結果は適用後の arcMm・forward と、適用前の previousArcMm・previousForward（戻すときは、適用前の値で同じツールを呼ぶ）。再生中なら止まる。",
    inputSchema: obj({ arcMm: num("経路上の位置（始点からの mm）", 0, 100000), forward: { type: "array", description: "視線の向き（患者座標 LPS）。長さは問わない", minItems: 3, maxItems: 3, items: { type: "number", minimum: -1000, maximum: 1000 } } }),
  },
  {
    name: "set_3d_phase",
    effect: "control",
    via: "viewer",
    viewerKind: "set3dPhase",
    description: "開いている 3D ビューアの時相を切り替える（時相が 2 つ以上あるとき。表示だけで、元の画像・計測値は変わらない）。index は 0 始まりで、範囲外は端に丸める。ページは読み直さず、窓・プリセット・向きは保たれ、投げ縄などの切り取りは新しい時相に掛け直される。画素から作った物（面・計測・骨の除去）があるときは、利用者の同意が要るので変えずに phase-blocked を返す（利用者が画面で切り替える）。格子が最初の時相と違うときは grid-mismatch（補間しない）。時相が使えない画面（1 時相・校正中）は phase-unavailable。結果は適用後の index・count と、適用前の previousIndex（戻すときは、適用前の値で同じツールを呼ぶ）。再生の開始・停止はこのツールでは行わない。",
    inputSchema: obj({ index: { type: "integer", description: "時相の番号（0 始まり。範囲外は端に丸める）", minimum: -1000, maximum: 100000 } }, ["index"]),
  },
  {
    name: "set_3d_render_mode",
    effect: "control",
    via: "viewer",
    viewerKind: "set3dRenderMode",
    description: "開いている 3D ビューアのレンダリングモードを切り替える（表示だけ。元の画像・計測値は変わらない）。surface は、ボリュームを描かず、面・3D ROI・STL などのシーンの物体だけを表示する（回転が軽い）。vr・mip・minip はボリュームの表示に戻す。Ortho・Slab は位置の指定が要るので受けない。結果は mode だけ。",
    inputSchema: obj({ mode: { type: "string", enum: ["vr", "mip", "minip", "surface"], description: "vr / mip / minip / surface" } }, ["mode"]),
  },
  {
    name: "save_3d_cut_as_seg",
    effect: "edit",
    via: "viewer",
    viewerKind: "save3dCutSeg",
    description:
      "開いている 3D ビューアで今かかっている切り取り（投げ縄・ROI・骨の除去の和）を、同じ検査の**新しい DICOM SEG シリーズ「3D Cut」**として保存する（BINARY・1 セグメント）。元の画像・元のシリーズは変わらない。実行のたびに、利用者が 3D 窓の確認で［保存］を押したときだけ保存する。元のシリーズの格子と合わない体積・切り取りが 0 回のとき・元の画像に画素間隔の記録が無いとき（no-spacing）は断る。結果は新シリーズの UID・セグメント数・前景ボクセル数・スライス数だけ。",
    inputSchema: obj({}),
  },
  {
    name: "create_3d_threshold_surface",
    effect: "control",
    via: "viewer",
    viewerKind: "create3dThresholdSurface",
    description: "開いている 3D ビューアに、ボリュームの画素のしきい値（表示単位。HU・SUV など）の面（サーフェス）を 1 つ足す（元の画像は変わらない。足した面は 3D のオブジェクト一覧に入り、色・透明度・計測・STL 書き出しが使える）。画素の値がしきい値以上の領域の境界を面にする。完了を待って、面の三角形の数・面積（mm²）・閉じているか（ボリュームの端に触れると開く）を返す。しきい値が画素の範囲の外なら empty-surface。足せる面は 4 個まで（limit）。",
    inputSchema: obj(
      {
        threshold: { type: "number", description: "しきい値（表示単位。HU・SUV など）" },
        color: { type: "array", description: "面の色 [r, g, b]（各 0〜1）。省略時は肌色", minItems: 3, maxItems: 3, items: { type: "number", minimum: 0, maximum: 1 } },
        opacity: num("透明度（不透明度）0〜1。既定 1", 0, 1),
        largestOnly: { type: "boolean", description: "最大の連結成分だけを残す（寝台・雑音の破片を除く）。既定 false" },
        smooth: { type: "boolean", description: "面をなめらかにする（15 回）。既定 true" },
        resolution: { type: "integer", enum: [1, 2, 4], description: "画素を縮めてから面を作る: 1（既定・元のまま）・2（1/2）・4（1/4）。大きすぎて作れないとき（too-many-triangles）や、軽い面が欲しいときに使う。細い構造は消えることがある" },
      },
      ["threshold"],
    ),
  },
  {
    name: "remove_3d_threshold_surface",
    effect: "control",
    via: "viewer",
    viewerKind: "remove3dThresholdSurface",
    description: "create_3d_threshold_surface で足した面を 1 つ消す（objectId はその結果の値）。利用者の ROI・読み込んだメッシュなど、しきい値で作った面でないものは消せない（not-threshold-surface）。",
    inputSchema: obj({ objectId: str("create_3d_threshold_surface が返した objectId", 40) }, ["objectId"]),
  },
  {
    name: "simplify_3d_surface",
    effect: "control",
    via: "viewer",
    viewerKind: "simplify3dSurface",
    description: "開いている 3D ビューアの面（メッシュ）の三角形を間引く・なめらかにして、新しい面として足す（元の面と元の画像は変わらない）。objectId は create_3d_threshold_surface が返した値。完了を待って、新しい面の objectId と、前後の三角形の数・面積（mm²）・体積（mm³。閉じた面だけ）を返す。形は変わるので、細い構造は痩せる・消えることがある。足せる面は 4 個まで（limit）。",
    inputSchema: obj(
      {
        objectId: str("面の objectId", 40),
        keepPercent: { type: "integer", minimum: 1, maximum: 100, description: "残す三角形の割合（%）。既定 50" },
        smoothing: { type: "string", enum: ["none", "standard", "strong"], description: "平滑化: none（既定）・standard（15 回）・strong（30 回）" },
      },
      ["objectId"],
    ),
  },
  { name: "undo_3d_cut", effect: "control", via: "viewer", viewerKind: "undo3d", description: "3D ビューアの直近の操作がボリュームの切り取り（または全部戻す）なら、1 つ戻す。そうでなければ nothing-to-undo。", inputSchema: obj({}) },
  { name: "reset_3d_cuts", effect: "control", via: "viewer", viewerKind: "reset3d", description: "3D ビューアのボリュームの切り取りをすべて戻す。", inputSchema: obj({}) },
  {
    name: "undo_viewer_action",
    effect: "control",
    undo: true, // allowViewerEdit だけでも出す（ROI の作成を戻すため）
    via: "viewer",
    viewerKind: "undo",
    description: "この接続が行った表示操作・ROI の作成のうち、直近の 1 つを元に戻す（履歴は最大 20 件。アプリ側が持つ）。ROI は、この接続が作ったものだけ消える。計測の全削除は戻せない。履歴が無ければ nothing-to-undo。",
    inputSchema: obj({}),
  },
  {
    name: "create_roi",
    effect: "edit",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "createRoi",
    description: `表示中のスライスに ROI（楕円または矩形）を 1 つ追加する。位置は見えている画像の領域に対する割合（u=0 左…1 右、v=0 上…1 下。画面に見えるとおり）、大きさは画面の横・縦方向の半径（mm）。この ROI は undo_viewer_action で消せる。${EDIT_NOTE}`,
    inputSchema: obj(
      { shape: oneOf("形", ["ellipse", "rectangle"]), u: num("中心の横位置（0〜1）", 0, 1), v: num("中心の縦位置（0〜1）", 0, 1), radiusXmm: num("横方向の半径（mm）", 0.1, 500), radiusYmm: num("縦方向の半径（mm）", 0.1, 500) },
      ["shape", "u", "v", "radiusXmm", "radiusYmm"],
    ),
  },
  {
    name: "create_contour_roi",
    effect: "edit",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "createContourRoi",
    description: `表示中のスライスに、頂点で囲んだ閉じた ROI を 1 つ追加する。各頂点は [u, v]（見えている画像の領域に対する割合。u=0 左…1 右、v=0 上…1 下）で、輪郭に沿った順に並べる（最初の点を繰り返さない）。polygon は直線で結び、freehand は自由曲線（頂点を多く）。3〜64 個。輪郭が自分自身と交差してはならない。この ROI は undo_viewer_action で消せる。${EDIT_NOTE}`,
    inputSchema: obj(
      {
        shape: oneOf("形", ["polygon", "freehand"]),
        points: { type: "array", description: "頂点 [u, v] の並び", minItems: 3, maxItems: 64, items: { type: "array", minItems: 2, maxItems: 2, items: { type: "number", minimum: 0, maximum: 1 } } },
      },
      ["shape", "points"],
    ),
  },
  {
    name: "clear_measurements",
    effect: "edit",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "clearMeasurements",
    description: `2D ビューアの計測（長さ・角度など）をすべて消す。**元に戻せない**（undo_viewer_action でも戻らない）。ロックされた計測は残る。利用者が明示的に頼んだときだけ使う。${EDIT_NOTE}`,
    inputSchema: obj({}),
  },
  {
    name: "roi_mask_to_contour",
    effect: "edit",
    via: "viewer",
    viewerKind: "action",
    viewerAction: "maskToContour",
    description: "塗りの ROI を、スライスごと・塊ごとの閉じた ROI にする。穴は輪郭にしない（数を返す）。塗りは消さずに隠す。mask は list_painted_rois の値。undo_viewer_action で、作った輪郭を消して塗りを表示に戻せる。実行のたびに、アプリが利用者に確認する（拒否されると declined）。2D ビューアが開いていなければ no-viewer。",
    inputSchema: obj({ mask: str("list_painted_rois の mask（例 m1）", 12) }, ["mask"]),
  },
  {
    name: "create_masked_series",
    effect: "edit",
    via: "viewer",
    viewerKind: "maskReplace",
    description:
      "ROI の外側か内側の画素を指定の値に置き換えた**新しいシリーズ**を作る（CT・MR・PT。元のシリーズは変えない）。アプリが指定値を入れた画素置換の窓を開き、利用者がプレビューを確かめて［作成］を押したときだけ保存する（閉じるか、120 秒押されなければ declined）。ROI の欠けているスライスの埋め方は利用者が窓で選ぶ（引数では指定できない）。利用者が窓で内側/外側や値を変えることもあるので、実際に使った値を結果で確かめる。対象は mask（list_painted_rois の値）か、省略時は利用者が今のタイルで選んでいる面の図形 ROI（無ければ no-selected-roi）。**undo_viewer_action では戻せない**（作ったシリーズは利用者がデータベースから消す）。2D ビューアが開いていなければ no-viewer、画素置換の窓が既に開いていれば busy。",
    inputSchema: obj(
      {
        side: oneOf("置き換える側", ["outside", "inside"]),
        value: num("置き換える値（画面の単位。CT は HU、SUV 校正中の PT は SUV）", -1e9, 1e9),
        mask: str("塗りの ROI（list_painted_rois の mask。例 m1）。省略時は選んでいる図形 ROI", 12),
      },
      ["side", "value"],
    ),
  },
  {
    name: "save_view_as_sc",
    effect: "edit",
    via: "viewer",
    viewerKind: "saveSc",
    description:
      "2D ビューアの、利用者が今選んでいるタイルの表示（ウィンドウ・色・回転・拡大のまま）を、同じ検査の**新しい Secondary Capture シリーズ**として保存する（元の画像は変えない）。アプリが SC 保存の窓を前に出し、利用者がプレビューを確かめて［保存］を押したときだけ保存する（閉じるか、120 秒押されなければ declined）。roi・text・orient・colorbar は窓の初期のチェック（省略時は、カラーバー以外オン。利用者が窓で変えることがある）。**text（四隅の文字）を含めると患者名・ID などが画素として残り、匿名化では消えない**（結果の containsPatientText で確かめる）。自動返送がオンなら保存と同時に PACS へ送られる。画像のデータは返さない（見せるには capture_viewer_image）。動画・連結・一時表示は保存できない。**undo_viewer_action では戻せない**（作ったシリーズは利用者がデータベースから消す）。2D ビューアが開いていなければ no-viewer、SC 保存の窓が既に開いていれば busy。",
    inputSchema: obj({
      description: str("シリーズ説明（既定 GRAPHY SC）", 64),
      roi: { type: "boolean", description: "ROI・計測を含める（既定 true）" },
      text: { type: "boolean", description: "四隅の文字を含める（既定 true。患者情報が画素に残る）" },
      orient: { type: "boolean", description: "方位文字・スケールバーを含める（既定 true）" },
      colorbar: { type: "boolean", description: "カラーバーを含める（既定 false）" },
    }),
  },
  {
    name: "export_view_image",
    effect: "transfer",
    via: "viewer",
    viewerKind: "exportImage",
    description:
      "2D ビューアの、利用者が今選んでいるタイルの画像を、PNG・JPEG・TIFF・DICOM として**利用者のフォルダへ書き出す**窓を開くよう依頼する（元の画像は変えない）。アプリが書き出しの窓を前に出し、依頼元の名前と初期の選び方（内容・範囲・形式など）を見せる。利用者が内容を確かめ、保存先を選んで保存したときだけ書き出す（閉じるか、120 秒操作されなければ declined）。保存先のフォルダ・ファイル名・画素は AI に返さない（結果は、保存したか・形式・内容・範囲・枚数・大きさ・患者情報の文字を含むか・画素間隔を書いたか、だけ）。content は screen（画面のまま）・pixels（原寸）・values（数値）、range は current（表示中の 1 枚）・series（シリーズ全体）、format は png・jpeg・tiff・dicom。**dicom は元の DICOM ファイル（画素・UID・患者名・患者 ID を含むヘッダのまま）を書き出し、匿名化ではない**（同じ DB へ取り込み直すと元の画像を上書きする。結果の containsPatientHeader で確かめる）。dicomDisplay は dicom のときの表示状態で、tags（既定。窓幅・窓位と反転だけをタグに記録）か keep（元のファイルのまま）。dicom では content・roi・text・orient・colorbar・crop は使われず、結果の content は null、width・height は 0（大きさは返さない）。SUV 校正済み PET・カラー・窓が取れない画像は tags を選べず keep に落ちる。合成表示・Web 版では dicom を選べず PNG に落ちる。初期値を指定しても、利用者が窓で変えることがあり、選べない指定（合成表示など）は 1 枚・画面のままに落ちる（実際に使った値を結果で確かめる）。roi・text・orient・colorbar・crop は窓の初期のチェック。**text=true（四隅の文字）にすると患者名・ID などが画素に残り、匿名化ではない**（結果の containsPatientText で確かめる）。パス・ファイル名・品質・倍率は指定できない。書き出した画像は取り戻せない。2D ビューアが開いていなければ no-viewer、書き出しの窓が既に開いていれば busy。",
    inputSchema: obj({
      content: oneOf("書き出す内容（screen 画面のまま／pixels 原寸／values 数値）", ["screen", "pixels", "values"]),
      range: oneOf("範囲（current 表示中の 1 枚／series シリーズ全体）", ["current", "series"]),
      format: oneOf("形式（dicom は元の DICOM ファイル。患者情報を含み、匿名化ではない）", ["png", "jpeg", "tiff", "dicom"]),
      dicomDisplay: oneOf("format が dicom のときの表示状態（tags 窓と反転をタグに記録／keep 元のファイルのまま）", ["tags", "keep"]),
      roi: { type: "boolean", description: "ROI・計測を含める（窓の初期のチェック）" },
      text: { type: "boolean", description: "四隅の文字を含める（患者情報が画素に残る）" },
      orient: { type: "boolean", description: "方位文字・スケールバーを含める" },
      colorbar: { type: "boolean", description: "カラーバーを含める" },
      crop: { type: "boolean", description: "選択中の ROI の外接矩形で切り出す" },
    }),
  },
  {
    name: "capture_viewer_image",
    effect: "capture",
    via: "viewer",
    viewerKind: "captureView",
    description:
      "2D ビューアの、利用者が今選んでいるタイルの表示中の画像を取る（読み取りだけ。表示・ファイルは変えない）。**画像に患者の氏名・ID などの文字が焼き込まれている場合がある。** 実行のたびに、アプリが画像を利用者に見せて確認し、拒否されると declined（答えがなければ 2 分で取り消し）。withRoi=true で ROI などの注釈を重ねる。crop=true で選択中の ROI の外接矩形で切り出す（選択が無ければ no-selected-roi、画面に出ていなければ roi-not-visible）。2D ビューアが開いていなければ no-viewer。",
    inputSchema: obj({ withRoi: { type: "boolean", description: "ROI などの注釈を重ねる（既定 false）" }, crop: { type: "boolean", description: "選択中の ROI の外接矩形で切り出す（既定 false）" } }),
  },
  {
    name: "radiomics_submit",
    effect: "analysis",
    description: `Radiomics の特徴量の計算を投入する（元データは変えない。結果はキャッシュ）。${HANDLE}`,
    inputSchema: obj(
      { study: str("検査の札", 80), sourceSeries: str("元シリーズの札", 80), maskSeries: str("マスク（SEG）シリーズの札", 80), recompute: { type: "boolean", description: "再計算する（既定 false＝キャッシュを使う）" } },
      ["study", "sourceSeries", "maskSeries"],
    ),
  },
  { name: "radiomics_status", effect: "analysis", description: "投入した Radiomics ジョブの状態と結果。", inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]) },
  {
    name: "db_copy_submit",
    effect: "transfer",
    via: "main",
    description: `別の PC の GRAPHY-Next へ運ぶために、検査（画像・ROI・レポート・プラグインの記録）のコピーを依頼する。${HANDLE}書き出し先（外付けドライブの空のフォルダなど）は利用者がアプリの画面で選び、実行も利用者が許可する。移し元のデータは消さない（移動はできない）。すぐ jobId が返る。状況は db_transfer_status で確かめる。受け側の PC では db_import_submit か、アプリの「荷物を取り込む」で取り込む。`,
    inputSchema: obj({ studies: { type: "array", description: "コピーする検査の札", minItems: 1, items: { type: "string", maxLength: 80 } } }, ["studies"]),
  },
  {
    name: "db_import_submit",
    effect: "transfer",
    via: "main",
    description: "外付けドライブなどの荷物（別の PC で書き出したもの）を、今の DB に取り込むことを依頼する。荷物のフォルダは利用者がアプリの画面で選び、中身を確認して許可する。今の DB のデータは上書きしない。すぐ jobId が返る。状況は db_transfer_status で確かめる。",
    inputSchema: obj({}),
  },
  {
    name: "db_transfer_status",
    effect: "transfer",
    via: "main",
    description: "検査のコピー・荷物の取り込みの状況。state は awaiting-user（利用者の操作待ち）・running・done・declined（利用者が取り消した・答えなかった）・failed・timeout（60 分を超えた。処理は続いていることがある）。数秒以上の間をあけて聞く。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "export_dicom_studies",
    effect: "transfer",
    via: "main",
    description: `検査（全シリーズ）を DICOM のままフォルダ（zip=true なら ZIP 1 つ）へ書き出すことを依頼する。${HANDLE}書き出し先は利用者がアプリの画面で選び、実行も利用者が許可する（場所と出力の名前は返さない）。元のデータは変えない。すぐ jobId が返る。状況は dicom_io_status、中止は dicom_io_cancel。別の PC の GRAPHY-Next へ ROI・レポートごと運ぶ場合は db_copy_submit。`,
    inputSchema: obj(
      {
        studies: { type: "array", description: "書き出す検査の札", minItems: 1, items: { type: "string", maxLength: 80 } },
        zip: { type: "boolean", description: "ZIP にまとめる（既定 false）" },
        includeViewer: { type: "boolean", description: "2D Viewer（持ち運び用）と DICOMDIR を同梱する（既定 false）" },
      },
      ["studies"],
    ),
  },
  {
    name: "export_anonymized_dicom",
    effect: "transfer",
    via: "main",
    description: `検査（全シリーズ）を匿名化して、フォルダ（zip=true なら ZIP 1 つ）へ書き出すことを依頼する。${HANDLE}profile は basic（既定の匿名化）・retainUIDs（UID を保つ。同じ DB へ取り込むと原本を上書きする）・research（研究用。年齢・性別などを残す）のどれか。個別のオプション、置き換える名前や ID は指定できない（患者名・ID は ANON に置き換わる）。**画素に焼き込まれた文字は消えず、PDF などの文書は含まれず、完全な匿名化は保証されない**（出力できた、という事実だけを返す）。書き出し先は利用者がアプリの画面で選び、実行も利用者が許可する（場所と出力の名前は返さない）。元のデータは変えない。検査は 1〜${ANON_MAX_STUDIES} 件。すぐ jobId が返る。状況は dicom_io_status、中止は dicom_io_cancel。`,
    inputSchema: obj(
      {
        studies: { type: "array", description: "書き出す検査の札", minItems: 1, maxItems: ANON_MAX_STUDIES, items: { type: "string", maxLength: 80 } },
        profile: oneOf("匿名化の設定", ["basic", "retainUIDs", "research"]),
        zip: { type: "boolean", description: "ZIP にまとめる（既定 false）" },
      },
      ["studies", "profile"],
    ),
  },
  {
    name: "import_dicom_folder",
    effect: "transfer",
    via: "main",
    description: "この PC のフォルダにある DICOM（中の ZIP も）を、今の DB に取り込むことを依頼する。フォルダは利用者がアプリの画面で選び、実行も利用者が許可する。**今の DB に同じ UID の画像があると上書きする**（db_import_submit の荷物の取り込みとは違う）。すぐ jobId が返る。状況は dicom_io_status、中止は dicom_io_cancel。",
    inputSchema: obj({}),
  },
  {
    name: "dicom_io_status",
    effect: "transfer",
    via: "main",
    description: "export_dicom_studies・export_anonymized_dicom・import_dicom_folder の状況。state は awaiting-user（利用者の操作待ち）・running・done・cancelled・declined（利用者が取り消した・答えなかった）・failed。total（総数。数え終わるまで無い）と processed、skipped（書き出しは、ファイルが無い・読めないので書き出さなかった数）。取り込みは imported・failed と、終わった後に studies（取り込んだ検査の札）。アプリで別の書き出し・取り込みが動いている間は、running のまま順番を待つ。数秒の間をあけて聞く。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "dicom_io_cancel",
    effect: "transfer",
    via: "main",
    description: "export_dicom_studies・export_anonymized_dicom・import_dicom_folder のジョブを中止する。書き出しは書きかけの出力を消し、取り込みは取り込み済みの分を残す。止まったことは dicom_io_status で確かめる（利用者の操作待ちの間は、利用者が画面を閉じた後に cancelled になる）。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "list_dicom_destinations",
    effect: "pacs",
    via: "main",
    description: "利用者がアプリに登録した DICOM の宛先（相手のサーバー）の一覧。destination（echo_dicom_destination に渡す札）と AE タイトル。接続先の場所は返さない。宛先の登録・変更はできない。",
    inputSchema: obj({}),
  },
  {
    name: "get_dicom_node_status",
    effect: "pacs",
    via: "main",
    description: "このアプリの DICOM の状態（読むだけ）。receiving=他の装置からの受信（SCP）が動いているか、receiveAnonymize=受信時の匿名化が有効か、autoSendPending=自動返送の送信待ちの件数。",
    inputSchema: obj({}),
  },
  {
    name: "echo_dicom_destination",
    effect: "pacs",
    via: "main",
    description: "登録した宛先へ C-ECHO（疎通確認）を送る。画像・患者のデータは送らない。destination は list_dicom_destinations の値。result は success か failed だけ。1 つの接続につき 10 秒に 20 回まで。",
    inputSchema: obj({ destination: str("list_dicom_destinations の destination（ae_…）", 24) }, ["destination"]),
  },
  {
    name: "pacs_find_studies",
    effect: "pacs",
    via: "main",
    description: "登録した宛先（PACS）の検査を照会する（C-FIND。データは動かない）。絞り込みが必要で、study・患者の指定・studyDateFrom のどれかを渡す。study は手元の検査の札で、その検査の患者（患者 ID の完全一致）の検査を探す。結果は新しい順の pacsStudy・subject（被験者の符号。手元の一覧と同じ）・modality・numberOfSeries・numberOfInstances（null は相手が返さないので不明）。最大 50 件で、超えると truncated。患者名・ID・検査日・説明は返さない。相手の PACS が対応していないと、modality の絞り込みは効かない。1 つの接続につき照会は 10 秒に 20 回まで。",
    inputSchema: obj(
      {
        destination: str("list_dicom_destinations の destination（ae_…）", 24),
        study: str("手元の検査の札（その患者を探す）", 80),
        modality: str("モダリティ（例 CT）", 16),
        studyDateFrom: str("開始日 YYYYMMDD", 8),
        studyDateTo: str("終了日 YYYYMMDD", 8),
        patientId: str("患者 ID", 64),
        patientName: str("患者名", 128),
      },
      ["destination"],
    ),
    phiOnly: ["patientId", "patientName"],
  },
  {
    name: "pacs_find_series",
    effect: "pacs",
    via: "main",
    description: "pacs_find_studies で見つけた検査のシリーズを照会する。pacsSeries・modality・seriesNumber・numberOfInstances（null は不明）。シリーズの説明は返さない。",
    inputSchema: obj({ pacsStudy: str("pacs_find_studies の pacsStudy（qs_…）", 24) }, ["pacsStudy"]),
  },
  {
    name: "pacs_retrieve_submit",
    effect: "pacs",
    via: "main",
    description: "照会で見つけた検査・シリーズを、PACS からこの PC（このアプリ）へ取り寄せることを依頼する（C-MOVE。行き先は自局だけ）。items は pacsStudy（qs_…）・pacsSeries（qe_…）を 1〜20 件、同じ宛先のもの。実行は利用者がアプリの画面で許可する。手元に同じ画像があると上書きする。すぐ jobId が返る。状況は pacs_retrieve_status。取り寄せは 1 件ずつ順に行う。このアプリの受信が動いていなければ not-receiving。",
    inputSchema: obj({ items: { type: "array", description: "取り寄せる検査・シリーズの札", minItems: 1, maxItems: MAX_ITEMS, items: { type: "string", maxLength: 24 } } }, ["items"]),
  },
  {
    name: "pacs_retrieve_status",
    effect: "pacs",
    via: "main",
    description: "pacs_retrieve_submit の状況。state は awaiting-user（利用者の操作待ち）・running・done（全件が相手の枚数まで手元にそろった）・incomplete（足りない・失敗した件がある）・unverified（確かめられない件がある。相手が枚数を返さない、受信時の匿名化で UID が変わるなど）・failed・declined（利用者が取り消した・答えなかった）・cancelled。items は件ごとの instancesBefore・instancesNow（手元の枚数）・remoteInstances（相手の枚数。null は不明）と、手元に画像があれば study（検査の札）。数秒の間をあけて聞く。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "pacs_retrieve_cancel",
    effect: "pacs",
    via: "main",
    description: "pacs_retrieve_submit のジョブを中止する。まだ始めていない件を取りやめるだけで、取り寄せ中の 1 件は最後まで進み、届いた画像は残る。止まったことは pacs_retrieve_status で確かめる。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "send_dicom_studies",
    effect: "dicomSend",
    via: "main",
    description: `手元の検査（全シリーズ）を、登録した DICOM の宛先へ送ることを依頼する（C-STORE）。${HANDLE}**画像が、この PC の外へ出る。送った画像は取り戻せない。** 元のまま送り（匿名化しない）、実行は利用者がアプリの画面で毎回許可する（拒否・無回答は declined）。destination は list_dicom_destinations の値で、登録済みの宛先だけ。ホスト名・ポートは指定できず、返さない。検査は 1〜${SEND_MAX_STUDIES} 件。すぐ jobId が返る。状況は dicom_send_status、中止は dicom_send_cancel。同時に動かせる転送は 1 件（ほかの転送・書き出し・取り込み・取り寄せが動いていると busy）。`,
    inputSchema: obj(
      {
        destination: str("list_dicom_destinations の destination（ae_…）", 24),
        studies: { type: "array", description: "送る検査の札", minItems: 1, maxItems: SEND_MAX_STUDIES, items: { type: "string", maxLength: 80 } },
      },
      ["destination", "studies"],
    ),
  },
  {
    name: "dicom_send_status",
    effect: "dicomSend",
    via: "main",
    description: "send_dicom_studies の状況。state は awaiting-user（利用者の操作待ち）・running・done（全件を相手が受け付けた）・incomplete（一部だけ受け付けた。残りは失敗か未送信）・failed（error: connect-failed=接続できない、nothing-sent=1 枚も送れない、ほか）・cancelled・declined（利用者が取り消した・答えなかった）。total（送る枚数。数え終わるまで無い）・sent（相手が受け付けた枚数）・failed（失敗した枚数）。**sent は相手が受け付けたという意味で、相手が保存したことの確認ではない。** 数秒の間をあけて聞く。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "dicom_send_cancel",
    effect: "dicomSend",
    via: "main",
    description: "send_dicom_studies のジョブを中止する。次の 1 枚の前で止まる。**送り終えた分は戻せない。** 止まったことは dicom_send_status で確かめる（利用者の操作待ちの間は、利用者が画面を閉じた後に cancelled になる）。",
    inputSchema: obj({ jobId: str("ジョブ ID", 64) }, ["jobId"]),
  },
  {
    name: "list_recipes",
    effect: "recipe",
    via: "main",
    description: "利用者が画面で作った自動化のレシピ（PACS から自局へ取り寄せ → 登録済みの宛先へ送信）の一覧。recipe（rc_…の札）・name・sourceAet（取り寄せ元の AE 名）・destAet（送り先の AE 名）・condition（検索条件の要約）・skipMcpConfirm（true なら、起動のときにアプリの確認画面を出さない設定）。レシピの作成・変更はできない。",
    inputSchema: obj({}),
  },
  {
    name: "run_recipe",
    effect: "recipe",
    via: "main",
    description: "レシピを 1 回起動する。**画像が、この PC の外へ出る。送った画像は取り戻せない。** 取り寄せる検査の一覧は、アプリが利用者に見せて確認する（既定は［取り消す］。拒否・無回答は declined。レシピが確認を省く設定のときは、確認なしで実行する）。取り寄せた画像は手元に残る。元のまま送り（匿名化しない）、条件・宛先は指定できない。すぐ runId が返る。状況は recipe_run_status、中止は recipe_run_cancel。検査が 20 件を超える・0 件・宛先が消えているときは、実行せずにエラー（too-many・no-studies・destination-missing）。同時に動かせる転送は 1 件（busy）。",
    inputSchema: obj({ recipe: str("list_recipes の recipe（rc_…）", 24) }, ["recipe"]),
  },
  {
    name: "recipe_run_status",
    effect: "recipe",
    via: "main",
    description: "run_recipe の状況。state は awaiting-user（利用者の操作待ち）・running・done（全件を取り寄せて、相手が受け付けた）・incomplete（一部だけ）・failed（error: query-failed・retrieve-failed・connect-failed・send-failed・destination-missing など）・cancelled・declined（利用者が取り消した・答えなかった。何も動いていない）。total（検査数）・retrieved（取り寄せ済み）・sent（送信済み。**相手が受け付けたという意味で、保存の確認ではない**）・failed（失敗した検査）。数秒の間をあけて聞く。",
    inputSchema: obj({ runId: str("run_recipe の runId", 64) }, ["runId"]),
  },
  {
    name: "recipe_run_cancel",
    effect: "recipe",
    via: "main",
    description: "run_recipe の実行を中止する。次の検査（または次の 1 枚）の前で止まる。**送り終えた分は戻せない。** 取り寄せた画像は手元に残る。止まったことは recipe_run_status で確かめる（利用者の操作待ちの間は、利用者が画面を閉じた後に cancelled になる）。",
    inputSchema: obj({ runId: str("run_recipe の runId", 64) }, ["runId"]),
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** この設定でツールを使えるか（解析・表示操作・データを変える操作は、それぞれ別の許可）。 */
function allowedBy(t, p) {
  switch (t.effect) {
    case "analysis":
      return p.allowAnalysis === true;
    case "control":
      return p.allowViewerControl === true || (t.undo === true && p.allowViewerEdit === true);
    case "edit":
      return p.allowViewerEdit === true;
    case "capture":
      return p.allowViewerCapture === true;
    case "transfer":
      return p.allowDbTransfer === true;
    case "pacs":
      return p.allowPacsQuery === true;
    case "dicomSend":
      return p.allowDicomSend === true;
    case "recipe":
      return p.allowRecipeRun === true;
    default:
      return true;
  }
}
const DISABLED = { analysis: "analysis-disabled", control: "control-disabled", edit: "edit-disabled", capture: "capture-disabled", transfer: "transfer-disabled", pacs: "pacs-disabled", dicomSend: "dicom-send-disabled", recipe: "recipe-disabled" };

/** この設定で見せるツール（解析・表示操作・データを変える操作は、それぞれの許可がオンのときだけ）。 */
function listTools(prefs) {
  const { includePhi } = prefs;
  return TOOLS.filter((t) => allowedBy(t, prefs)).map((t) => {
    const props = { ...t.inputSchema.properties };
    for (const k of includePhi ? [] : t.phiOnly ?? []) delete props[k];
    return { name: t.name, description: t.description, inputSchema: { ...t.inputSchema, properties: props } };
  });
}

/** 値が JSON Schema（型・長さ・範囲・要素数・enum）に合うか。array は要素を再帰的に検査する（registry.ts の points と同じ形）。 */
function valueOk(p, v) {
  if (p.type === "string") {
    if (typeof v !== "string" || v.length > (p.maxLength ?? 256) || /[\u0000-\u001f\u007f]/.test(v)) return false;
  } else if (p.type === "integer") {
    if (!Number.isInteger(v) || v < (p.minimum ?? -Infinity) || v > (p.maximum ?? Infinity)) return false;
  } else if (p.type === "number") {
    if (typeof v !== "number" || !Number.isFinite(v) || v < (p.minimum ?? -Infinity) || v > (p.maximum ?? Infinity)) return false;
  } else if (p.type === "boolean") {
    if (typeof v !== "boolean") return false;
  } else if (p.type === "array") {
    if (!Array.isArray(v) || v.length < (p.minItems ?? 0) || v.length > (p.maxItems ?? 1000)) return false;
    if (p.items && !v.every((x) => valueOk(p.items, x))) return false;
  }
  if (p.enum && !p.enum.includes(v)) return false;
  return true;
}

/** 最小の JSON Schema 検査（型・必須・長さ・範囲・要素数・未知のキー）。通ったら null、落ちたら理由。 */
function validateArgs(schema, args) {
  if (args === undefined || args === null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return "args-not-object";
  for (const k of Object.keys(args)) if (!(k in schema.properties)) return `unknown-arg:${k}`;
  for (const k of schema.required ?? []) if (args[k] === undefined) return `missing-arg:${k}`;
  for (const [k, v] of Object.entries(args)) if (!valueOk(schema.properties[k], v)) return `bad-arg:${k}`;
  return null;
}

/**
 * ツール呼び出し → backend への要求。落とすときは { error } を返す（要求を作らない）。
 * @returns {{ error: string } | { viewer: { kind: string, id?: string, params?: object } } | { method: string, path: string, query?: object, limit?: number, body?: object }}
 */
function buildRequest(name, args, { projector, prefs }) {
  const tool = BY_NAME.get(name);
  if (!tool) return { error: "unknown-tool" };
  if (!allowedBy(tool, prefs)) return { error: DISABLED[tool.effect] };
  const bad = validateArgs(tool.inputSchema, args);
  if (bad) return { error: bad };
  const a = args ?? {};
  for (const k of prefs.includePhi ? [] : tool.phiOnly ?? []) if (a[k] !== undefined) return { error: `phi-disabled:${k}` };
  if (tool.via === "viewer") {
    if (!VIEWER_KINDS.includes(tool.viewerKind)) return { error: "unknown-tool" };
    if (tool.viewerKind === "action") {
      // 引数は検査済み（validateArgs）。id は固定リストにあるものだけ（write・アシスタント専用の操作は作れない）
      if (!VIEWER_ACTIONS.includes(tool.viewerAction) && !VIEWER_WRITE_ACTIONS.includes(tool.viewerAction)) return { error: "unknown-tool" };
      return { viewer: { kind: "action", id: tool.viewerAction, params: { ...a } } };
    }
    if (tool.viewerKind === "captureView") return { viewer: { kind: "captureView", withRoi: a.withRoi === true, crop: a.crop === true } };
    if (tool.viewerKind === "maskReplace") return { viewer: { kind: "maskReplace", params: { ...a } } };
    if (tool.viewerKind === "rtDvh" || tool.viewerKind === "rtGamma") {
      // 札は main で UID に戻してから窓へ渡す。
      const params = { ...a };
      for (const [key, kind] of [["study", "study"], ["doseSeries", "series"], ["referenceSeries", "series"], ["evaluatedSeries", "series"]]) {
        if (a[key] === undefined) continue;
        params[key] = projector.resolve(kind, a[key]);
        if (!params[key]) return { error: `unknown-handle:${key}` };
      }
      return { viewer: { kind: tool.viewerKind, params } };
    }
    if (tool.viewerKind === "roiSeriesTable") {
      // 札は main で UID に戻してから窓へ渡す。
      const study = projector.resolve("study", a.study);
      if (!study) return { error: "unknown-handle:study" };
      const series = a.series.map((x) => projector.resolve("series", x));
      if (series.some((x) => !x)) return { error: "unknown-handle:series" };
      return { viewer: { kind: tool.viewerKind, params: { ...a, study, series } } };
    }
    if (tool.viewerKind === "saveSc") {
      if (a.description !== undefined && /[\u0000-\u001f\u007f\\]/.test(a.description)) return { error: "bad-arg:description" };
      return { viewer: { kind: "saveSc", params: { ...a } } };
    }
    if (tool.viewerKind === "exportImage") return { viewer: { kind: "exportImage", params: { ...a } } }; // 検査済み（未知キー・型違いは validateArgs で落ちる）。パス・品質・倍率の項目はスキーマに無い
    if (tool.viewerKind === "cut3d") return { viewer: { kind: "cut3d", params: { ...a } } };
    if (tool.viewerKind === "set3dSmoothing") {
      if (!Number.isFinite(a.sigmaMm) || a.sigmaMm < 0 || a.sigmaMm > 3) return { error: "bad-arg:sigmaMm" };
      return { viewer: { kind: "set3dSmoothing", params: { sigmaMm: a.sigmaMm } } };
    }
    if (tool.viewerKind === "set3dClipBox") {
      const params = {};
      for (const [k, ok] of [["centerMm", (v) => Math.abs(v) <= 100000], ["sizeMm", (v) => v > 0 && v <= 100000]]) {
        if (a[k] === undefined) continue;
        if (!Array.isArray(a[k]) || a[k].length !== 3 || !a[k].every((v) => Number.isFinite(v) && ok(v))) return { error: `bad-arg:${k}` };
        params[k] = a[k].slice();
      }
      if (!Object.keys(params).length) return { error: "bad-arg:sizeMm" };
      return { viewer: { kind: "set3dClipBox", params } };
    }
    if (tool.viewerKind === "set3dLabelColoring") {
      if (a.enabled === undefined && a.outside === undefined) return { error: "bad-arg:enabled" };
      if (a.enabled !== undefined && typeof a.enabled !== "boolean") return { error: "bad-arg:enabled" };
      if (a.outside !== undefined && a.outside !== "keep" && a.outside !== "hide") return { error: "bad-arg:outside" };
      const params = {};
      if (a.enabled !== undefined) params.enabled = a.enabled;
      if (a.outside !== undefined) params.outside = a.outside;
      return { viewer: { kind: "set3dLabelColoring", params } };
    }
    if (tool.viewerKind === "save3dCutSeg") return { viewer: { kind: "save3dCutSeg", params: {} } };
    if (tool.viewerKind === "setEndoView") {
      const params = {};
      if (a.arcMm !== undefined) {
        if (!Number.isFinite(a.arcMm) || a.arcMm < 0 || a.arcMm > 100000) return { error: "bad-arg:arcMm" };
        params.arcMm = a.arcMm;
      }
      if (a.forward !== undefined) {
        if (!Array.isArray(a.forward) || a.forward.length !== 3 || !a.forward.every((v) => Number.isFinite(v) && Math.abs(v) <= 1000) || Math.hypot(...a.forward) < 1e-6) return { error: "bad-arg:forward" };
        params.forward = a.forward;
      }
      if (!Object.keys(params).length) return { error: "bad-arg:arcMm" };
      return { viewer: { kind: "setEndoView", params } };
    }
    if (tool.viewerKind === "set3dPhase") {
      if (!Number.isInteger(a.index) || a.index < -1000 || a.index > 100000) return { error: "bad-arg:index" };
      return { viewer: { kind: "set3dPhase", params: { index: a.index } } };
    }
    if (tool.viewerKind === "set3dRenderMode") {
      if (!["vr", "mip", "minip", "surface"].includes(a.mode)) return { error: "bad-arg:mode" };
      return { viewer: { kind: "set3dRenderMode", params: { mode: a.mode } } };
    }
    if (tool.viewerKind === "create3dThresholdSurface") {
      if (!Number.isFinite(a.threshold)) return { error: "bad-arg:threshold" };
      const params = { threshold: a.threshold };
      if (a.color !== undefined) {
        if (!Array.isArray(a.color) || a.color.length !== 3 || !a.color.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) return { error: "bad-arg:color" };
        params.color = a.color.slice();
      }
      if (a.opacity !== undefined) {
        if (!Number.isFinite(a.opacity) || a.opacity < 0 || a.opacity > 1) return { error: "bad-arg:opacity" };
        params.opacity = a.opacity;
      }
      for (const k of ["largestOnly", "smooth"]) {
        if (a[k] !== undefined) {
          if (typeof a[k] !== "boolean") return { error: `bad-arg:${k}` };
          params[k] = a[k];
        }
      }
      if (a.resolution !== undefined) {
        if (![1, 2, 4].includes(a.resolution)) return { error: "bad-arg:resolution" };
        params.resolution = a.resolution;
      }
      return { viewer: { kind: "create3dThresholdSurface", params } };
    }
    if (tool.viewerKind === "remove3dThresholdSurface") {
      if (typeof a.objectId !== "string" || !/^[a-z]+-[0-9]{1,6}$/.test(a.objectId)) return { error: "bad-arg:objectId" };
      return { viewer: { kind: "remove3dThresholdSurface", params: { objectId: a.objectId } } };
    }
    if (tool.viewerKind === "simplify3dSurface") {
      if (typeof a.objectId !== "string" || !/^[a-z]+-[0-9]{1,6}$/.test(a.objectId)) return { error: "bad-arg:objectId" };
      const params = { objectId: a.objectId };
      if (a.keepPercent !== undefined) {
        if (!Number.isInteger(a.keepPercent) || a.keepPercent < 1 || a.keepPercent > 100) return { error: "bad-arg:keepPercent" };
        params.keepPercent = a.keepPercent;
      }
      if (a.smoothing !== undefined) {
        if (!["none", "standard", "strong"].includes(a.smoothing)) return { error: "bad-arg:smoothing" };
        params.smoothing = a.smoothing;
      }
      return { viewer: { kind: "simplify3dSurface", params } };
    }
    if (tool.viewerKind === "apply3dShading") {
      // id か name のどちらか 1 つだけ。id は保存時の形（小文字英数 4〜24）、name は 1〜60 文字。
      if ((a.id === undefined) === (a.name === undefined)) return { error: "bad-arg:id" };
      if (a.id !== undefined && !/^[a-z0-9]{4,24}$/.test(a.id)) return { error: "bad-arg:id" };
      if (a.name !== undefined && (a.name.trim().length < 1 || a.name.length > 60)) return { error: "bad-arg:name" };
      return { viewer: { kind: "apply3dShading", params: a.id !== undefined ? { id: a.id } : { name: a.name } } };
    }
    if (tool.viewerKind === "apply3dPreset") {
      // id か name のどちらか 1 つだけ。id は保存時の形・組み込みの名前・none（英数と - _ だけ）。
      if ((a.id === undefined) === (a.name === undefined)) return { error: "bad-arg:id" };
      if (a.id !== undefined && !/^[A-Za-z0-9_-]{1,40}$/.test(a.id)) return { error: "bad-arg:id" };
      if (a.name !== undefined && (a.name.trim().length < 1 || a.name.length > 60)) return { error: "bad-arg:name" };
      return { viewer: { kind: "apply3dPreset", params: a.id !== undefined ? { id: a.id } : { name: a.name } } };
    }
    return { viewer: { kind: tool.viewerKind } };
  }
  const uid = (kind, v) => projector.resolve(kind, v);
  if (tool.via === "main") {
    if (name === "db_copy_submit") {
      const uids = a.studies.map((h) => uid("study", h));
      if (uids.some((u) => !u)) return { error: "unknown-handle:studies" };
      return { main: { kind: "dbCopy", studyUids: [...new Set(uids)] } };
    }
    if (name === "db_import_submit") return { main: { kind: "dbImport" } };
    if (name === "db_transfer_status") {
      return JOB_ID_RE.test(a.jobId) ? { main: { kind: "dbStatus", jobId: a.jobId } } : { error: "bad-arg:jobId" };
    }
    if (name === "export_dicom_studies") {
      const uids = a.studies.map((h) => uid("study", h));
      if (uids.some((u) => !u)) return { error: "unknown-handle:studies" };
      return { main: { kind: "ioExport", studyUids: [...new Set(uids)], zip: a.zip === true, includeViewer: a.includeViewer === true } };
    }
    if (name === "export_anonymized_dicom") {
      const uids = a.studies.map((h) => uid("study", h));
      if (uids.some((u) => !u)) return { error: "unknown-handle:studies" };
      return { main: { kind: "ioAnonExport", studyUids: [...new Set(uids)], profile: a.profile, zip: a.zip === true } };
    }
    if (name === "import_dicom_folder") return { main: { kind: "ioImport" } };
    if (name === "dicom_io_status" || name === "dicom_io_cancel") {
      return IO_JOB_ID_RE.test(a.jobId) ? { main: { kind: name === "dicom_io_status" ? "ioStatus" : "ioCancel", jobId: a.jobId } } : { error: "bad-arg:jobId" };
    }
    if (name === "list_dicom_destinations") return { main: { kind: "dicomDestinations" } };
    if (name === "get_dicom_node_status") return { main: { kind: "dicomNodeStatus" } };
    if (name === "echo_dicom_destination") {
      return DESTINATION_RE.test(a.destination) ? { main: { kind: "dicomEcho", destination: a.destination } } : { error: "unknown-destination" };
    }
    if (name === "pacs_find_studies") return pacsFindStudies(a, uid);
    if (name === "pacs_find_series") {
      return PACS_STUDY_RE.test(a.pacsStudy) ? { main: { kind: "pacsFindSeries", pacsStudy: a.pacsStudy } } : { error: "unknown-handle:pacsStudy" };
    }
    if (name === "pacs_retrieve_submit") {
      if (!a.items.every((h) => PACS_STUDY_RE.test(h) || PACS_SERIES_RE.test(h))) return { error: "unknown-handle:items" };
      return { main: { kind: "pacsRetrieve", items: [...new Set(a.items)] } };
    }
    if (name === "pacs_retrieve_status" || name === "pacs_retrieve_cancel") {
      return PACS_JOB_ID_RE.test(a.jobId) ? { main: { kind: name === "pacs_retrieve_status" ? "pacsStatus" : "pacsCancel", jobId: a.jobId } } : { error: "bad-arg:jobId" };
    }
    if (name === "send_dicom_studies") {
      if (!DESTINATION_RE.test(a.destination)) return { error: "unknown-destination" };
      const uids = a.studies.map((h) => uid("study", h));
      if (uids.some((u) => !u)) return { error: "unknown-handle:studies" };
      return { main: { kind: "sendStudies", destination: a.destination, studyUids: [...new Set(uids)] } };
    }
    if (name === "dicom_send_status" || name === "dicom_send_cancel") {
      return SEND_JOB_ID_RE.test(a.jobId) ? { main: { kind: name === "dicom_send_status" ? "sendStatus" : "sendCancel", jobId: a.jobId } } : { error: "bad-arg:jobId" };
    }
    if (name === "list_recipes") return { main: { kind: "recipeList" } };
    if (name === "run_recipe") return RECIPE_RE.test(a.recipe) ? { main: { kind: "recipeRun", recipe: a.recipe } } : { error: "unknown-recipe" };
    if (name === "recipe_run_status" || name === "recipe_run_cancel") {
      return RECIPE_RUN_RE.test(a.runId) ? { main: { kind: name === "recipe_run_status" ? "recipeStatus" : "recipeCancel", runId: a.runId } } : { error: "bad-arg:runId" };
    }
    return { error: "unknown-tool" };
  }
  let req;
  switch (name) {
    case "get_status":
      req = { method: "GET", path: "/api/status" };
      break;
    case "list_albums":
      req = { method: "GET", path: "/api/albums" };
      break;
    case "list_album_studies":
      req = { method: "GET", path: `/api/albums/${a.albumId}/studies` };
      break;
    case "search_studies": {
      const query = {};
      for (const k of ["modality", "studyDateFrom", "studyDateTo", "patientName", "patientId"]) if (a[k] !== undefined && a[k] !== "") query[k] = a[k];
      req = { method: "GET", path: "/api/studies", query, limit: a.limit ?? 50 };
      break;
    }
    case "list_series": {
      const s = uid("study", a.study);
      if (!s) return { error: "unknown-handle:study" };
      req = { method: "GET", path: `/api/studies/${s}/series` };
      break;
    }
    case "get_series_layout":
    case "list_instances": {
      const s = uid("study", a.study);
      const se = uid("series", a.series);
      if (!s) return { error: "unknown-handle:study" };
      if (!se) return { error: "unknown-handle:series" };
      req = { method: "GET", path: `/api/studies/${s}/series/${se}/${name === "get_series_layout" ? "layout" : "instances"}` };
      break;
    }
    case "get_tags": {
      const so = uid("instance", a.instance);
      if (!so) return { error: "unknown-handle:instance" };
      req = { method: "GET", path: `/api/instances/${so}/tags` };
      break;
    }
    case "get_rt_dose_summary":
    case "get_rt_plan_summary": {
      const s = uid("study", a.study);
      const se = uid("series", a.series);
      if (!s) return { error: "unknown-handle:study" };
      if (!se) return { error: "unknown-handle:series" };
      req = { method: "GET", path: `/api/dicom/${name === "get_rt_dose_summary" ? "rtdose" : "rtplan"}`, query: { study: s, series: se } };
      break;
    }
    case "list_ai_results":
      req = { method: "GET", path: "/api/ai-results", ...(a.unreviewedOnly === true ? { query: { unreviewedOnly: true } } : {}) };
      break;
    case "list_ai_models":
      req = { method: "GET", path: "/api/ai-models" };
      break;
    case "list_ai_findings": {
      const se = a.series === undefined ? undefined : uid("series", a.series);
      if (a.series !== undefined && !se) return { error: "unknown-handle:series" };
      req = { method: "GET", path: "/api/ai-findings", ...(se ? { query: { seriesInstanceUid: se } } : {}) };
      break;
    }
    case "list_ai_finding_counts":
      req = { method: "GET", path: "/api/ai-findings/summary" };
      break;
    case "list_compute_jobs":
      req = { method: "GET", path: "/api/compute/jobs" };
      break;
    case "get_facility_resources":
      req = { method: "GET", path: "/api/facility/config" };
      break;
    case "radiomics_submit": {
      const s = uid("study", a.study);
      const src = uid("series", a.sourceSeries);
      const mask = uid("series", a.maskSeries);
      if (!s) return { error: "unknown-handle:study" };
      if (!src) return { error: "unknown-handle:sourceSeries" };
      if (!mask) return { error: "unknown-handle:maskSeries" };
      req = { method: "POST", path: "/api/radiomics/features/jobs", body: { studyInstanceUid: s, sourceSeriesUid: src, maskSeriesUid: mask, recompute: a.recompute === true } };
      break;
    }
    case "radiomics_status":
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(a.jobId)) return { error: "bad-arg:jobId" };
      req = { method: "GET", path: `/api/radiomics/features/jobs/${a.jobId}` };
      break;
    default:
      return { error: "unknown-tool" };
  }
  const chk = checkBackendCall(req.method, req.path);
  if (!chk.ok) return { error: chk.reason };
  return req;
}

/** PACS の照会の条件。絞り込みの無い照会（PACS の全件）と、全員に一致する指定は作らない。 */
function pacsFindStudies(a, uid) {
  if (!DESTINATION_RE.test(a.destination)) return { error: "unknown-destination" };
  const q = { kind: "pacsFindStudies", destination: a.destination };
  if (a.modality !== undefined) {
    if (!/^[A-Z0-9]{1,16}$/.test(a.modality)) return { error: "bad-arg:modality" };
    q.modality = a.modality;
  }
  for (const k of ["studyDateFrom", "studyDateTo"]) {
    if (a[k] === undefined) continue;
    if (!/^[0-9]{8}$/.test(a[k])) return { error: `bad-arg:${k}` };
    q[k] = a[k];
  }
  for (const k of ["patientId", "patientName"]) {
    if (a[k] === undefined) continue;
    if (UNSAFE_KEY_RE.test(a[k]) || onlyWildcards(a[k])) return { error: `bad-arg:${k}` };
    q[k] = a[k].trim();
  }
  if (a.study !== undefined) {
    if (q.patientId !== undefined || q.patientName !== undefined) return { error: "bad-arg:study" };
    const s = uid("study", a.study);
    if (!s) return { error: "unknown-handle:study" };
    q.studyUid = s;
  }
  if (!q.studyUid && !q.patientId && !q.patientName && !q.studyDateFrom) return { error: "filter-required" };
  return { main: q };
}

/** PACS の照会と取り寄せの結果。決めた項目だけを写す（相手の患者の値・検査日・説明・受付番号・UID は、includePhi がオンでも出さない）。 */
function projectPacs(name, d, P) {
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const modality = (v) => (typeof v === "string" && /^[A-Z0-9]{1,16}$/.test(v) ? v : null);
  if (name === "pacs_find_studies") {
    return {
      studies: d.studies.map((s) => {
        P.observe(s); // 相手の患者の値も、以後の出力の漏れの検査の対象にする
        return { pacsStudy: s.pacsStudy, subject: P.subject(s.patientId), modality: modality(s.modality), numberOfSeries: n(s.numberOfSeries), numberOfInstances: n(s.numberOfInstances) };
      }),
      truncated: d.truncated === true,
    };
  }
  if (name === "pacs_find_series") {
    return {
      pacsStudy: d.pacsStudy,
      series: d.series.map((s) => ({ pacsSeries: s.pacsSeries, modality: modality(s.modality), seriesNumber: n(s.seriesNumber), numberOfInstances: n(s.numberOfInstances) })),
      truncated: d.truncated === true,
    };
  }
  const code = (v) => (typeof v === "string" && /^[a-z-]{1,32}$/.test(v) ? v : undefined);
  return {
    jobId: d.jobId,
    state: d.state,
    ...(code(d.error) ? { error: d.error } : {}),
    items: d.items.map((i) => ({
      item: i.item,
      state: i.state,
      ...(code(i.reason) ? { reason: i.reason } : {}),
      instancesBefore: n(i.instancesBefore),
      instancesNow: n(i.instancesNow),
      remoteInstances: n(i.remoteInstances),
      ...(i.studyUid ? { study: P.ref("study", i.studyUid) } : {}),
    })),
  };
}

/** DICOM 送信の状況は、項目を 1 つずつ組み直す（宛先・エラーの本文は、付いて来ても出ない）。 */
function projectDicomSend(d) {
  const out = { jobId: d.jobId, state: d.state };
  if (typeof d.error === "string" && /^[a-z0-9-]{1,32}$/.test(d.error)) out.error = d.error;
  for (const k of ["total", "sent", "failed"]) if (Number.isInteger(d[k]) && d[k] >= 0) out[k] = d[k];
  return out;
}

/** レシピの一覧・実行の状況は、項目を 1 つずつ組み直す（接続先・検査・患者・エラーの本文は、付いて来ても出ない）。 */
function projectRecipe(name, d) {
  if (name === "list_recipes") {
    const str = (v, n) => (typeof v === "string" ? v.slice(0, n) : "");
    return {
      recipes: (Array.isArray(d?.recipes) ? d.recipes : []).slice(0, 200).map((r) => ({
        recipe: typeof r.recipe === "string" && RECIPE_RE.test(r.recipe) ? r.recipe : null,
        name: str(r.name, 60),
        sourceAet: str(r.sourceAet, 16),
        destAet: str(r.destAet, 16),
        condition: str(r.condition, 80),
        skipMcpConfirm: r.skipMcpConfirm === true,
      })),
    };
  }
  const out = { runId: d.runId, state: d.state };
  if (typeof d.error === "string" && /^[a-z0-9-]{1,32}$/.test(d.error)) out.error = d.error;
  for (const k of ["total", "retrieved", "sent", "failed"]) if (Number.isInteger(d[k]) && d[k] >= 0) out[k] = d[k];
  return out;
}

/** 荷物の中から来るプラグインの ID と版は信用できない文字列。形の合うものだけを返す。 */
const pluginId = (v) => (typeof v === "string" && PLUGIN_ID_RE.test(v) ? v : null);
const pluginVersion = (v) => (typeof v === "string" && /^[0-9][0-9A-Za-z.+-]{0,31}$/.test(v) ? v : null);
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

/** 検査のコピー・荷物の取り込みの状況は、項目を 1 つずつ組み直す（フォルダの場所・荷物の名前・エラーの本文は出さない）。 */
function projectTransfer(d, P) {
  const out = { jobId: d.jobId, kind: d.kind, state: d.state };
  if (d.error) out.error = d.error;
  if (Array.isArray(d.studyUids)) out.studies = d.studyUids.map((u) => P.ref("study", u)).filter(Boolean);
  for (const k of ["files", "bytes"]) if (d[k] !== undefined) out[k] = count(d[k]);
  if (Array.isArray(d.plugins)) out.plugins = d.plugins.slice(0, 64).map((x) => ({ id: pluginId(x.id), version: pluginVersion(x.version) }));
  if (Array.isArray(d.packages)) {
    out.packages = d.packages.slice(0, 200).map((x) => ({
      outcome: x.outcome,
      ...Object.fromEntries(["imported", "skippedExisting", "failed", "relatedInserted", "relatedSame", "conflicts"].map((k) => [k, count(x[k])])),
      pluginNotes: (x.pluginNotes || []).slice(0, 64).map((n) => ({
        id: pluginId(n.id),
        kind: ["missing", "different", "unknown"].includes(n.kind) ? n.kind : "unknown",
        sourceVersion: pluginVersion(n.sourceVersion),
        localVersion: pluginVersion(n.localVersion),
      })),
    }));
  }
  return out;
}

/** DICOM の書き出し・取り込みの状況は、項目を 1 つずつ組み直す（場所・出力の名前・エラーの本文は、付いて来ても出ない）。 */
function projectDicomIo(d, P) {
  const out = { jobId: d.jobId, kind: d.kind === "export" || d.kind === "anonExport" ? d.kind : "import", state: d.state };
  if (typeof d.error === "string" && /^[a-z0-9-]{1,32}$/.test(d.error)) out.error = d.error;
  for (const k of ["total", "processed", "imported", "skipped", "failed"]) if (d[k] !== undefined) out[k] = count(d[k]);
  if (Array.isArray(d.studyUids)) out.studies = d.studyUids.map((u) => P.ref("study", u)).filter(Boolean);
  return out;
}

/** backend の応答 → クライアントへ返す内容（射影）。患者情報なしでは最後に guard を通す。 */
/** 3D の陰影プリセットの一覧。`name` は利用者が付けた名前（深い射影の患者キー `name` と別物）なので、項目を決め打ちで写す。 */
const SHADING_PARAM_KEYS = ["enabled", "ambient", "diffuse", "specular", "specularPower", "gradientOpacity", "gradientOpacityMin", "gradientOpacityMax", "computeNormalFromOpacity", "scattering", "giReach", "anisotropy", "ambientOcclusion"];
const SHADING_LOOK_KEYS = ["exposure", "lightIntensity", "ambient", "lightAzimuthDeg", "lightElevationDeg", "shadowSoftness", "roughness", "specular", "clearcoat"];
function projectShadingPresets(data) {
  const list = Array.isArray(data && data.presets) ? data.presets.slice(0, 100) : [];
  const presets = [];
  for (const p of list) {
    if (!p || typeof p.id !== "string" || !/^[a-z0-9]{4,24}$/.test(p.id) || typeof p.name !== "string") continue;
    const params = {};
    for (const k of SHADING_PARAM_KEYS) {
      const v = p.params && p.params[k];
      if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) params[k] = v;
    }
    const pathTrace = {};
    for (const k of SHADING_LOOK_KEYS) {
      const v = p.pathTrace && p.pathTrace[k];
      if (typeof v === "number" && Number.isFinite(v)) pathTrace[k] = v;
    }
    presets.push({ id: p.id, name: p.name.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 60), params, pathTrace, isDefault: p.isDefault === true });
  }
  return { presets, broken: Number.isInteger(data && data.broken) && data.broken >= 0 ? data.broken : 0 };
}

/** 画素置換の結果。決めた項目だけを写す。シリーズ名と ROI 名は患者情報を返す設定のときだけ。 */
function projectMaskedSeries(d, P) {
  const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
  const out = {
    created: true,
    series: P.ref("series", d?.seriesInstanceUid),
    instanceCount: count(d?.instanceCount),
    side: d?.side === "inside" ? "inside" : "outside",
    value: Number.isFinite(d?.value) ? d.value : null,
    gapSlices: count(d?.gapSlices),
    gapFill: ["shape", "or", "none"].includes(d?.gapFill) ? d.gapFill : null,
  };
  if (!P.includePhi) return out;
  const text = (v) => (typeof v === "string" ? v.slice(0, 200) : null);
  return { ...out, seriesDescription: text(d?.seriesDescription), roiNames: (Array.isArray(d?.roiNames) ? d.roiNames : []).slice(0, 50).map(text) };
}

/** SC 保存の結果。決めた項目だけを写す。説明は患者情報を返す設定のときだけ。 */
function projectSavedSc(d, P) {
  const bool = (v) => v === true;
  const out = {
    created: true,
    series: P.ref("series", d?.seriesInstanceUid),
    seriesNumber: Number.isInteger(d?.seriesNumber) && d.seriesNumber >= 0 ? d.seriesNumber : null,
    roi: bool(d?.roi),
    text: bool(d?.text),
    orient: bool(d?.orient),
    colorbar: bool(d?.colorbar),
    containsPatientText: bool(d?.containsPatientText),
    pixelSpacingWritten: bool(d?.pixelSpacingWritten),
  };
  if (!P.includePhi) return out;
  return { ...out, seriesDescription: typeof d?.seriesDescription === "string" ? d.seriesDescription.slice(0, 64) : null };
}

/** 画像書き出しの結果。固定の語・数・真偽値だけ（パス・ファイル名・場所・画素は通さない）。 */
function projectExportImage(d) {
  const oneOf = (v, list) => (list.includes(v) ? v : null);
  const n = (v) => (Number.isInteger(v) && v >= 0 && v <= 1e6 ? v : 0);
  return {
    saved: d?.saved === true,
    format: oneOf(d?.format, ["png", "jpeg", "tiff", "dicom"]),
    content: oneOf(d?.content, ["screen", "pixels", "values"]),
    range: oneOf(d?.range, ["current", "series"]),
    count: n(d?.count),
    width: n(d?.width),
    height: n(d?.height),
    containsPatientText: d?.containsPatientText === true,
    pixelSpacingWritten: d?.pixelSpacingWritten === true,
    containsPatientHeader: d?.containsPatientHeader === true,
    dicomDisplay: oneOf(d?.dicomDisplay, ["tags", "keep"]),
  };
}

/** 3D の切り取りの SEG 保存の結果。UID（参照）と数だけ。説明文・患者情報は返さない。 */
function projectSavedCutSeg(d, P) {
  const n = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  return { created: true, series: P.ref("series", d?.seriesInstanceUid), segments: n(d?.segments), foregroundVoxels: n(d?.foregroundVoxels), slices: n(d?.slices) };
}

/** 3D プリセット（VR）の一覧。保存したものの名前・グループ名は利用者の入力なので、患者情報の設定がオンのときだけ写す。 */
function projectPresets3d(data, includePhi) {
  const text = (v, max) => String(v).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, max);
  const list = Array.isArray(data && data.presets) ? data.presets.slice(0, 100) : [];
  const groups = [...new Set(list.map((p) => p && p.groupName).filter((g) => typeof g === "string" && g !== ""))].sort();
  const presets = [];
  for (const p of list) {
    if (!p || typeof p.id !== "string" || !/^[a-z0-9]{4,24}$/.test(p.id)) continue;
    const g = groups.indexOf(p.groupName);
    presets.push({
      id: p.id,
      group: g < 0 ? null : `g${g + 1}`,
      modality: typeof p.modality === "string" && /^[A-Z0-9]{1,16}$/.test(p.modality) ? p.modality : null,
      ...(includePhi && typeof p.name === "string" ? { name: text(p.name, 60), groupName: g < 0 ? "" : text(p.groupName, 40) } : {}),
    });
  }
  const builtin = (Array.isArray(data && data.builtin) ? data.builtin : []).filter((n) => typeof n === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(n)).slice(0, 60);
  return { builtin, presets, broken: Number.isInteger(data && data.broken) && data.broken >= 0 ? data.broken : 0 };
}

/** DICOM の宛先・自局の状態・C-ECHO は、決めた項目だけを写す（接続先の場所・文面は、付いて来ても出ない）。 */
function projectDicom(name, d) {
  if (name === "list_dicom_destinations") return { destinations: d.destinations.map((x) => ({ destination: x.destination, aeTitle: x.aeTitle })) };
  if (name === "get_dicom_node_status") return { receiving: d.receiving === true, receiveAnonymize: d.receiveAnonymize === true, autoSendPending: d.autoSendPending };
  return { destination: d.destination, result: d.result === "success" ? "success" : "failed" };
}

const FACILITY_MAX_ITEMS = 500;
const facilityStr = (v) => (typeof v === "string" ? v.slice(0, 4000) : null);

/** 施設の資料。許可した項目だけを平らにして返す（グループの入れ子は path にする）。患者の識別値は入らない前提（設定画面に明記）。 */
function projectFacility(d) {
  const cfg = d && d.state === "ok" ? d.config : null;
  if (!cfg || !Array.isArray(cfg.groups)) return { state: d && d.state === "error" ? "error" : "missing", items: [] };
  const items = [];
  const walk = (groups, path) => {
    for (const g of Array.isArray(groups) ? groups : []) {
      const here = [...path, facilityStr(g && g.title) ?? ""];
      for (const it of Array.isArray(g && g.items) ? g.items : []) {
        if (items.length >= FACILITY_MAX_ITEMS) return;
        items.push({ path: here, id: facilityStr(it.id), type: it.type === "card" ? "card" : "link", title: facilityStr(it.title), note: facilityStr(it.note), body: facilityStr(it.body), url: facilityStr(it.url) });
      }
      walk(g && g.groups, here);
    }
  };
  walk(cfg.groups, []);
  return { state: "ok", title: facilityStr(cfg.title), updatedAt: facilityStr(cfg.updatedAt), contact: facilityStr(cfg.contact), items, truncated: items.length >= FACILITY_MAX_ITEMS };
}

const COMPARE_METRICS = ["ratio", "difference", "michelson", "weber"];
const reasonOrNull = (v) => (typeof v === "string" && /^[a-z-]{1,32}$/.test(v) ? v : null);

/** シリーズ×ROI の表。項目は決まったものだけ。シリーズは札にし、ROI の名前は患者情報の設定がオンのときだけ。 */
function projectRoiSeriesTable(d, P) {
  const metric = (m) => ({ value: numberOrNull(m?.value), reason: reasonOrNull(m?.reason) });
  return {
    rois: (d?.rois ?? []).map((r) => ({ index: numberOrNull(r?.index), ...(P.includePhi && typeof r?.name === "string" ? { name: r.name.slice(0, 64) } : {}), areaMm2: numberOrNull(r?.areaMm2) })),
    otherFrameRois: numberOrNull(d?.otherFrameRois),
    compare: d?.compare ? { target: numberOrNull(d.compare.target), reference: numberOrNull(d.compare.reference) } : null,
    rows: (d?.rows ?? []).map((row) => ({
      series: P.ref("series", row?.seriesUid),
      seriesNumber: numberOrNull(row?.seriesNumber),
      modality: codeOrNull(row?.modality),
      unit: typeof row?.unit === "string" ? row.unit.slice(0, 32) : null,
      values: (row?.values ?? []).map((v) => ({
        ...Object.fromEntries(["roi", "slice", "sliceOffsetMm", "mean", "sd", "min", "max", "median", "n"].map((k) => [k, numberOrNull(v?.[k])])),
        reason: reasonOrNull(v?.reason),
      })),
      compare: row?.compare ? Object.fromEntries(COMPARE_METRICS.map((k) => [k, metric(row.compare[k])])) : null,
    })),
  };
}

/** AI の結果と採否。項目は決まったものだけ。自由記述と決めた人の名前は、患者情報の設定がオンのときだけ。 */
/** 修正量。数値と理由の名前だけ。区域の名前は自由記述なので、患者情報の設定がオンのときだけ。 */
function projectRevision(m, P) {
  if (!m) return null;
  const num = ["beforeVoxels", "afterVoxels", "addedVoxels", "removedVoxels", "beforeMl", "afterMl", "addedMl", "removedMl", "dice"];
  return {
    notComputableReason: codeOrNull(m.reason),
    labels: (m.labels ?? []).slice(0, 200).map((l) => ({
      ...(P.includePhi && typeof l?.label === "string" ? { label: l.label.slice(0, 64) } : {}),
      ...Object.fromEntries(num.map((k) => [k, numberOrNull(l?.[k])])),
    })),
  };
}

function projectAiResults(d, P) {
  const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
  return {
    notChecked: numberOrNull(d?.notChecked),
    results: (d?.results ?? []).slice(0, 500).map((r) => ({
      study: P.ref("study", r?.studyInstanceUid),
      series: P.ref("series", r?.seriesInstanceUid),
      instance: r?.sopInstanceUid ? P.ref("instance", r.sopInstanceUid) : null,
      kind: codeOrNull(r?.kind),
      modality: codeOrNull(r?.modality),
      instanceCount: numberOrNull(r?.instanceCount),
      status: codeOrNull(r?.status),
      algorithms: (r?.algorithms ?? []).slice(0, 32).map((a) => ({ type: codeOrNull(a?.type), name: text(a?.name, 64), version: text(a?.version, 64) })),
      decidedAt: r?.latest && r.status !== "UNREVIEWED" ? text(r.latest.recordedAt, 40) : null,
      // 修正量: 人が直して採用した版との差と、AI の分割で確定してから保存するまでの差
      revision: r?.status === "UNREVIEWED" ? null : projectRevision(r?.latest?.revision, P),
      editedBeforeSave: projectRevision(r?.savedRevision?.revision, P),
      ...(P.includePhi
        ? {
            seriesDescription: text(r?.seriesDescription, 256),
            operator: r?.status === "UNREVIEWED" ? null : text(r?.latest?.operatorName, 64),
            comment: r?.status === "UNREVIEWED" ? null : text(r?.latest?.comment, 512),
          }
        : {}),
    })),
    truncated: (d?.results?.length ?? 0) > 500,
  };
}

/** 所見の一覧。新しい実行から、所見は合わせて 500 件まで。自由記述は患者情報の設定がオンのときだけ。 */
function projectAiFindings(d, P) {
  const text = (v, max) => (typeof v === "string" ? v.slice(0, max) : null);
  const all = Array.isArray(d) ? [...d].reverse() : [];
  let left = 500;
  let truncated = all.length > 200;
  const runs = all.slice(0, 200).map((r) => {
    const rows = (r?.findings ?? []).slice(0, left);
    left -= rows.length;
    if (rows.length < (r?.findings?.length ?? 0)) truncated = true;
    return {
      runId: numberOrNull(r?.id),
      recordedAt: text(r?.recordedAt, 40),
      pluginId: text(r?.pluginId, 128),
      model: { id: text(r?.modelId, 64), name: text(r?.modelName, 64), version: text(r?.modelVersion, 64) },
      study: P.ref("study", r?.studyInstanceUid),
      series: P.ref("series", r?.seriesInstanceUid),
      findingCount: numberOrNull(r?.findingCount),
      findings: rows.map((f) => ({
        probability: numberOrNull(f?.probability),
        shape: codeOrNull(f?.shape),
        points: typeof f?.points === "string" ? f.points.split(";").slice(0, 500).map((q) => q.split(",").map(Number)) : [],
        instance: f?.sopInstanceUid ? P.ref("instance", f.sopInstanceUid) : null,
        frameNumber: numberOrNull(f?.frameNumber),
        needsReview: typeof f?.needsReview === "boolean" ? f.needsReview : null,
        status: codeOrNull(f?.status),
        decidedAt: f?.latest && f.status !== "UNREVIEWED" ? text(f.latest.recordedAt, 40) : null,
        // 分類名もモデルの出力の文字列なので、自由記述と同じに扱う
        ...(P.includePhi
          ? {
              className: text(f?.className, 128),
              note: text(f?.note, 512),
              operator: f?.status === "UNREVIEWED" ? null : text(f?.latest?.operatorName, 64),
              comment: f?.status === "UNREVIEWED" ? null : text(f?.latest?.comment, 512),
            }
          : {}),
      })),
    };
  });
  return { runs, truncated };
}

/** 検査ごとの件数。数だけを返す。 */
function projectAiFindingCounts(d, P) {
  const all = Array.isArray(d) ? d : [];
  return {
    studies: all.slice(0, 500).map((s) => ({
      study: P.ref("study", s?.studyInstanceUid),
      findingCount: numberOrNull(s?.findingCount),
      unreviewed: numberOrNull(s?.unreviewed),
      accepted: numberOrNull(s?.accepted),
      rejected: numberOrNull(s?.rejected),
      needsReview: numberOrNull(s?.needsReview),
    })),
    truncated: all.length > 500,
  };
}

/** モデルの一覧。確認した人の名前と、利用者が書いた条文の場所は返さない。 */
function projectAiModels(d) {
  const text = (v) => (typeof v === "string" ? v.slice(0, 512) : null);
  const list = (v) => (Array.isArray(v) ? v.slice(0, 16).map(text) : []);
  return {
    confirmedOnly: d?.confirmedOnly === true,
    models: (d?.models ?? []).slice(0, 500).map((m) => ({
      pluginId: text(m?.pluginId),
      modelId: text(m?.modelId),
      name: text(m?.name),
      version: text(m?.version),
      capabilities: list(m?.capabilities),
      weightsLicense: text(m?.weightsLicense),
      codeLicense: text(m?.codeLicense),
      modalities: list(m?.modalities),
      gpu: text(m?.gpu),
      nonCommercial: m?.nonCommercial === true,
      status: codeOrNull(m?.status),
      selectable: m?.selectable === true,
    })),
  };
}

function projectResult(name, data, projector) {
  const P = projector;
  let out;
  switch (name) {
    case "get_status":
      out = { app: data?.app ?? null, version: data?.version ?? null, mode: data?.mode ?? null };
      break;
    case "list_albums":
      out = (Array.isArray(data) ? data : []).map((d) => P.album(d));
      break;
    case "get_facility_resources":
      out = projectFacility(data);
      break;
    case "list_album_studies":
      out = { studies: (Array.isArray(data) ? data : []).map((u) => P.ref("study", u)).filter(Boolean) };
      break;
    case "search_studies":
      out = (Array.isArray(data) ? data : []).map((d) => P.study(d));
      break;
    case "list_series":
      out = (Array.isArray(data) ? data : []).map((d) => P.series(d));
      break;
    case "list_instances":
      out = (Array.isArray(data) ? data : []).map((d) => P.instance(d));
      break;
    case "get_tags":
      out = P.tags(data);
      break;
    case "get_rt_dose_summary":
      out = projectRtDose(data);
      break;
    case "get_rt_plan_summary":
      out = projectRtPlan(data, P.includePhi === true);
      break;
    case "list_ai_results":
      out = projectAiResults(data, P);
      break;
    case "list_ai_models":
      out = projectAiModels(data);
      break;
    case "list_ai_findings":
      out = projectAiFindings(data, P);
      break;
    case "list_ai_finding_counts":
      out = projectAiFindingCounts(data, P);
      break;
    case "compute_roi_series_table":
      out = projectRoiSeriesTable(data, P);
      break;
    case "db_copy_submit":
    case "db_import_submit":
    case "db_transfer_status":
      out = projectTransfer(data, P);
      break;
    case "export_dicom_studies":
    case "export_anonymized_dicom":
    case "import_dicom_folder":
    case "dicom_io_status":
    case "dicom_io_cancel":
      out = projectDicomIo(data, P);
      break;
    case "send_dicom_studies":
    case "dicom_send_status":
    case "dicom_send_cancel":
      out = projectDicomSend(data);
      break;
    case "list_recipes":
    case "run_recipe":
    case "recipe_run_status":
    case "recipe_run_cancel":
      out = projectRecipe(name, data);
      break;
    case "list_dicom_destinations":
    case "get_dicom_node_status":
    case "echo_dicom_destination":
      out = projectDicom(name, data);
      break;
    case "pacs_find_studies":
    case "pacs_find_series":
    case "pacs_retrieve_submit":
    case "pacs_retrieve_status":
    case "pacs_retrieve_cancel":
      out = projectPacs(name, data, P);
      break;
    case "list_3d_presets":
      out = projectPresets3d(data, P.includePhi === true);
      break;
    case "list_3d_shading_presets":
      out = projectShadingPresets(data);
      break;
    case "create_masked_series":
      out = projectMaskedSeries(data, P);
      break;
    case "save_view_as_sc":
      out = projectSavedSc(data, P);
      break;
    case "export_view_image":
      out = projectExportImage(data);
      break;
    case "save_3d_cut_as_seg":
      out = projectSavedCutSeg(data, P);
      break;
    default:
      out = P.deep(data); // get_series_layout・list_compute_jobs・radiomics_*・get_viewer_state・get_measurements：形が一定でないので構造ごと射影
  }
  return P.guard(out);
}

module.exports = { TOOLS, VIEWER_KINDS, VIEWER_ACTIONS, VIEWER_WRITE_ACTIONS, UNDO_ONLY_ACTIONS, DISPLAY_TOOLS, listTools, validateArgs, buildRequest, projectResult, projectExportImage, checkBackendCall, ALLOWED, DENIED, UID_RE };
