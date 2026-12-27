# スタディ検索の規則（4 経路）

スタディの検索には 4 つの経路がある: ローカル索引（standalone）・web の QIDO-RS・QR の C-FIND（外部 PACS へ）・自局の C-FIND SCP（外部から受ける）。同じ文字を同じ欄に打てば、経路によらず同じ結果になることを目標にする。

## 規則

| 条件 | 規則 | 経路ごとの実現 |
|---|---|---|
| モダリティ（複数選択） | 選んだもののどれかを含む検査（OR）。上限 8 | ローカル: 索引の絞り込み。web・QR: 値ごとに 1 回ずつ問い合わせ、StudyInstanceUID で束ねる（超過は 1 回も送らず画面に出す）。自局 SCP: キーの値のどれかが一致すれば一致（OR を意図として固定。標準の複数値 CS（AND）からの意図的な逸脱） |
| 患者名・患者 ID | 大文字小文字を無視した部分一致（既定）。前方一致・完全一致は通信先の設定 | ローカル: 部分一致。web・QR: 前後に `*` を足す |
| 名前のあいまい一致 | 既定オフ。要求しても、相手が受け入れなければ通常の照合になり、画面に知らせる | web: `fuzzymatching=true` と応答の `Warning`。QR: findscu の `--fuzzy`、応答（A-ASSOCIATE-AC）の拡張ネゴシエーションの 3 つ目が 1 なら受け入れ。自局 SCP: 受け入れず、通常の照合で応答 |
| 性別（M/F/O）・生年月日（1 日・範囲） | 任意キー。相手が無視した結果は本体側で再確認して絞る。値を返さない行は残す | 3 経路（自局 SCP は返す側） |
| シリーズの既定の並び | 番号の昇順。番号なしは 0 と同じ扱い（取り込みが 0 で保存するため）。同じ番号は SeriesInstanceUID の昇順 | ローカル・web・QR で同じ比較器（`SeriesDto.DEFAULT_ORDER`）。画面は列の見出しで並べ替えられる |

## 送信の保管確認（Storage Commitment）

送信後に N-ACTION（Storage Commitment Push Model）で相手に保管の確認を要求できる（既定オフ）。結果の通知（N-EVENT-REPORT）は、要求した関連の上、または自局 SCP で受ける。Transaction UID と送り先の AE が台帳と一致し、成功／失敗の区分が矛盾しない通知だけを受け付ける。台帳の状態は 要求済み・保管の確約あり・一部失敗・要求できず（相手が非対応など）で、一定時間（既定 300 秒）通知が無いものは画面で「未応答」と表示する。送信そのものの成否は変えない。

## 取り込みの並列化

走査は 1 回で、ファイルの複製だけを並列にする（索引への書き込みは直列）。並列数は環境設定 `import.parallelism`（既定は自動＝コア数、上限 16。次の取り込みから反映）。

## 検証

- 単体・結合: `WebStudySearchTest`・`PatientSexBirthSearchTest`・`DicomFindScpTest`・`SeriesOrderTest`・`ImportParallelismTest`・`StorageCommitmentTest`・`DicomSendStorageCommitmentTest`・`FuzzyNegotiationTest`・`QrFuzzyIntegrationTest`（実物の findscu と偽の Q/R SCP。受け入れる相手・受け入れない相手の両方）。
- 実アプリ: `automator/src/spike/searchRulesCheck.ts`（合成データ）。
- 未達: 実 PACS との相互接続（手元に無い）。
