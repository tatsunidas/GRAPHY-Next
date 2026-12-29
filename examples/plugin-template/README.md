# GRAPHY-Next プラグイン テンプレート

GRAPHY-Next のプラグインを作るための最小の雛形です。GitHub の「**Use this template**」で自分のリポジトリを作り、
プラグインを書いて、**Release タグ**で配布します。GRAPHY-Next の利用者は、プラグインマネージャ
（環境設定 ＞ プラグイン）から導入できます。索引に載せると「見つける」の一覧にも出ます（下の「索引に載せる」）。

ライセンスは MIT です（`LICENSE`）。この雛形から作ったプラグインは、公開・非公開、オープンソース・商用を問わず、自由に配布できます。

## 中身

```
plugin.json                     ← 必須。マニフェスト（id/name/version/engines/contributes/ui …）
ui.js                           ← フロント面（ES モジュール・ビルド不要）。activate(host) を export
graphy-plugin.d.ts              ← エディタ型補完用（ビルド不要。ui.js から参照）
LICENSE                         ← MIT。自分のプラグイン用に年と名前を書き換える
.github/workflows/release.yml   ← タグ push で <id>-<version>.zip + .sha256（+ 署名）を作り Release に添付
backend-optional/               ← 任意。Java のバックエンド面（重い計算・standalone のみ）
```

## クイックスタート（署名つきで Release を出すまで）

1. 「**Use this template**」で自分のリポジトリを作る（**公開**リポジトリにする。索引に載せるのに必要）。
2. `plugin.json` を編集する（`id` を一意に、`name` / `version` / `author` / `homepage` / `license` を自分用に）。`LICENSE` の年と名前も直す。
3. `ui.js` の `activate(host)` を実装する。
4. **署名鍵を作る**（1 回だけ。下の「署名」）。公開鍵 `minisign.pub` をリポジトリ直下にコミットし、秘密鍵をリポジトリの secrets に登録する。
5. `plugin.json` の `version` を上げ、同じ版で**タグ `v<version>`** を push する（例 `v0.1.0`）。
   GitHub Actions が `<id>-<version>.zip`（直下に `plugin.json`）・`.sha256`・`.minisig`・`minisign.pub` を Release に添付する。
   タグと `plugin.json` の版が違うと CI が止まる。
6. Release の資産が 4 つ（zip・sha256・minisig・minisign.pub）揃っていることを確認する。
7. GRAPHY-Next の環境設定 ＞ プラグイン ＞「URL / ZIP」に `owner/repo` を入れて導入してみる（導入には「プラグインの導入を許可する」の ON が要る）。
8. 他の人に見つけてもらうには、索引に載せる（下の「索引に載せる」）。

> ローカルで試すだけなら、`plugin.json` と `ui.js` を GRAPHY-Next のプラグインフォルダ
> （`<appData>/GRAPHY-Next/plugins/<id>/`）へ直接置いてアプリを再起動してもよい。

## plugin.json のフィールド

| キー | 必須 | 説明 |
|---|---|---|
| `id` | ✅ | 一意な ID（`[A-Za-z0-9._-]`）。フォルダ名と揃えると分かりやすい |
| `name` | ✅ | メニュー表示名 |
| `version` | ✅ | 版（semver）。**リリースタグ `v<version>` と一致必須** |
| `engines.graphy` | 推奨 | 対応するコアの範囲（例 `">=0.1.0 <0.3.0"`）。マネージャが互換判定に使う |
| `engines.os` | 推奨 | 対応 OS（`win32` / `darwin` / `linux`）。GRAPHY-Next は OS ごとにリリースが分かれるため、**導入前に実行中の OS と突き合わせて非対応なら拒否**する。JNI やネイティブバイナリを含むなら必ず絞る。省略＝OS 非依存 |
| `contributes` | UI を出すなら | サーフェス配列。`"viewer2d.menu"` / `"viewer2d.menu.analysis"`（0.2.1 以降）/ `"mainscreen.menu"`（`"viewer2d.toolbar"` は予約） |
| `ui` | UI を出すなら | フロント面 ES モジュールのファイル名（例 `ui.js`） |
| `entrypoint` | backend 面を持つなら | `GraphyPlugin` 実装クラスの完全修飾名（`backend-optional/` 参照） |
| `permissions` | 任意 | 要求権限（例 `"read-pixels"`）。導入時の同意画面に表示される（**強制はまだ無い**。`ai-egress` と `ai-tools` は例外） |
| `aiTools` | 任意 | AI アシスタントから呼べるツール（下記）。`permissions` に `"ai-tools"` が無いと**ツールは出ない** |
| `network` | 任意 | 外部の公開データを探して取るときの通信先（下記）。`permissions` に `"network"` が無いと**通信できない** |
| `description`/`author`/`homepage`/`license` | 任意 | マネージャ一覧の表示・法務用 |

## 署名

署名は任意ですが、**索引に載せるには必須**です。署名があると、利用者の導入で次のようになります。

- **初回導入**: 署名が検証され、その鍵が記録される（確認画面が出る）
- **2 回目以降の更新**: 同じ鍵で署名されていれば**確認画面なしで導入**される
- **鍵が変わった / 署名が壊れている / 署名が無い**: 導入を**拒否**する（作者のすり替え・改竄の検知。実際の GitHub で確認済み）

### 鍵を作って登録する

```bash
minisign -G -p minisign.pub -s minisign.key   # 鍵を作る（1 回だけ。パスフレーズを聞かれる）
git add minisign.pub && git commit -m "add signing public key"   # 公開鍵はコミットしてよい
```

- `minisign.key`（秘密鍵）は**リポジトリに入れない**。中身を GitHub の secrets `MINISIGN_SECRET_KEY` に、パスフレーズを `MINISIGN_PASSWORD` に登録する（Settings ＞ Secrets and variables ＞ Actions）。
- 同梱の `release.yml` が、secrets があれば署名まで行う（未設定なら署名ステップは自動でスキップされ、署名なしの Release になる）。
- パスフレーズ無しの鍵（`minisign -G -W`）でも署名できる（`MINISIGN_PASSWORD` は未設定でよい。実際の Release で確認済み）。パスフレーズ付きの鍵での CI 署名は、この雛形では未検証。
- minisign は公式サイト（<https://jedisct1.github.io/minisign/>）から入れる。

### 守ること

- ⚠ **秘密鍵を失う・変える＝利用者は更新できなくなります**（拒否されます）。復旧は利用者がアンインストールして入れ直す以外にありません。鍵は必ず別の場所にも保管してください。
- 利用者側は**初回導入で見た鍵を固定する**方式です。**最初に導入される前にリポジトリが乗っ取られた場合は、この仕組みでは防げません**（初回の鍵が攻撃者のものになる）。リポジトリのアクセス権（2 段階認証など）を守ってください。
- 署名は「同じ作者の物であること」までの保証で、**プラグインの中身の安全は保証しません**。

## 索引に載せる

GRAPHY-Next の「見つける」一覧に出すには、公式の索引リポジトリ
[`tatsunidas/graphy-next-plugin-index`](https://github.com/tatsunidas/graphy-next-plugin-index) の `index.json` に 1 行足す Pull Request を出します
（申請の手順と検査の内容は、そのリポジトリの README を参照）。載っていなくても、`owner/repo` を直接入力すれば導入できます。

**索引に載っていることは、安全の保証ではありません。** 導入のたびに署名と中身が検査され、同意画面が出ます。

## サーフェス（`contributes`）と `host`

| サーフェス | 出る場所 | `host` の主なプロパティ |
|---|---|---|
| `viewer2d.menu` | 2D Viewer の **Plug-ins** メニュー | `actions`（`invert()` / `rotate90()` / `fit()` / `setWindowLevel()` …）<br>`getTargets()` / `getViewState()` / `getPixelData()` / `showOverlay()` / `clearOverlay()` / `saveDerivedSeries()` / `getRois()` / `getRoiMeta()` / `setRoiMeta()` / `subscribeRois()`（**0.1.9 以降**）<br>`saveStructuredReport()` / `loadStore()` / `saveStore()` / `deleteStore()`（**0.1.12 以降**）<br>`goTo()` / `selectRoi()`（**0.1.13 以降**）<br>`loadVolume()` / `estimateVolume()` / `registerVolumes()` / `resampleVolume()`（**0.2.0 以降**）<br>`listSegments()` / `loadSegmentMask()`（**H80・H81・本体の次の版以降**。Wand・ブラシ等のラベルマップのマスクを、`getRois()` と同じスタック順の疎なスライスで読む。`getRois()` には出ない）<br>`renderPdf()`（**0.6.7 以降**・HTML → PDF のバイト列。保存は `file.saveAs`） |
| `viewer2d.menu.analysis` | 2D Viewer の **解析**メニュー（**0.2.1 以降**） | `viewer2d.menu` と**完全に同じ**。違うのは出る場所だけ。本体機能と並ぶので、**本体が区切り線と「（プラグイン）」の印を付ける** — 名前に「プラグイン」と入れないこと（二重に出る） |
| `mainscreen.menu` | MainScreen の Plug-Ins メニュー | `selectedStudyUid`（選択中スタディ UID） |

`getTargets()` は操作対象タイル（選択→無ければ全）の
`{ tileId, studyUid, seriesUid, seriesLabel, imageId, sliceIndex, sliceCount, c, t, modality }` を、
`getViewState(tileId?)` は `{ windowCenter, windowWidth, unit, colormap, invert, flipH, flipV, rotation, zoom, pan }`
を返す。**呼ぶたびに現在値を読む**ので、活性化時のスナップショットを持ち回らないこと。
使う場合は `engines.graphy` を `">=0.1.9"` に上げる（古い本体には導入されなくなる＝意図した挙動）。

`getPixelData(tileId?, opts?)` は `Promise` で
`{ tileId, imageId, sliceIndex, rows, cols, data, unit, spacing }` を返す。`data` は
`Float32Array`（row-major・`data[y * cols + x]`）の**校正済み画素**＝CT なら HU で、
**表示 W/L は掛かっていない**（W/L や LUT を変えても値は不変）。カラー画像は輝度で `unit="raw"`。
**1 回 1 スライス**（`opts.sliceIndex` で指定。既定は表示中スライス、範囲外は `null`）。
画素を読むなら `permissions` に `"read-pixels"` を宣言する（同意画面に出る。現状強制ではない）。

`showOverlay(tileId?, { data, rows, cols, window?, colormap?, opacity? })` は処理結果を
**表示中スライスに重ねて見せる**。渡すのは値だけで、色付けは本体がする（`colormap` に本体の LUT 名、
例 `"Hot_Iron"`）。**`NaN` は透明**なのでマスクをそのまま渡せる。格子が現在スライスと不一致なら `false`。
オーバーレイは出したスライスに紐付き（他スライスでは隠れる）、本体が画像左下に
`プラグイン: <名前>` のラベルを出す。`clearOverlay(tileId?)` で消える。
`showOverlay()` は**表示だけ**。残したいときは次の保存を使う。

`saveDerivedSeries(tileId?, { seriesDescription, frames: [{ sliceIndex, data }], rows, cols, unit?, derivationDescription? })`
は処理結果を**派生シリーズとして保存**する（standalone はこの PC の保管庫、web は接続中の PACS）。
**本体が必ず確認ダイアログを出す**ので、プラグインが黙って保存することはできない（拒否されると
`{ ok: false, cancelled: true }`）。幾何は本体が元シリーズから引き継ぐため、`frames` は
「どの元スライスに対応するか」（`sliceIndex`）だけを申告する。画素は 16bit ＋ Rescale で保存され、
**`NaN`（データ無し）を含むなら `background` が必須**（未指定は拒否。CT のマスクなら空気の `-1000`
が素直で、指定値は `PixelPaddingValue` にも書かれる）。保存物には `[Plugin] ` 接頭辞とプラグイン
id・版が必ず残り、**元シリーズは変更されない**。

`getRois(tileId?)` は**ユーザーが描いた ROI（計測）**の配列を返す（`tileId` 省略時は**対象タイル全部**。
他の問い合わせ系と違う点に注意）。`subscribeRois(cb)` で編集に追随できる（**差分は渡らない**ので
通知が来たら読み直す。閉じるときに解除する）。`getRoiMeta()` / `setRoiMeta()` で ROI に自分の属性
（追跡 ID 等）を付けられる（キーは自動で `plugin.<id>.` 名前空間に入る）。

長径・短径は **2 系統返る**ので、取り違えないこと。ROI メニューの「長径・短径（RECIST）」
＝`Bidirectional` はユーザーが 2 軸を明示的に引くので `measurements.length` / `shortAxis` を使い、
楕円・矩形・自由曲線は `measurements.longAxisMm` / `shortAxisMm`（形状から本体が算出＝最遠 2 点と、
それに直交する広がり）を使う。画素間隔が不明なら算出値は `undefined`（mm は捏造されない）。

**`roiUid` はアプリを再起動しても同じ**（ROI は患者単位で永続化され、同じ `annotationUID` で
復元される）。時系列追跡の鍵に使える。`setRoiMeta()` の属性も一緒に保存される。
削除された ROI は復活しないので、`getRois()` に現れない `roiUid` は消えたものとして扱う。
`zScope === "all"` の ROI は `sliceIndex` が「いま見ているスライス」を指すだけなので、計測記録では弾く。
ROI の**書き込みはできない**（読影医の計測をプラグインが書き換えられないようにしてある）。

共通: `pluginId` / `t(key)`（i18n）/ `notify(msg)` / `runBackend(payload?)`（backend 面がある場合）。
型は `graphy-plugin.d.ts` を参照（`ui.js` 先頭の `/// <reference ...>` + `// @ts-check` で補完が効く）。

## 使うモデルの申告と、検出・分類の結果

`plugin.json` の `models[]` に使うモデルを書き、実行のときに同じ `id`・版を渡します。利用者が「確認済みのモデルだけ使う」をオンにしていて未確認なら、本体は画像を用意する前に止め、理由を表示します。渡さなければ止めず、同意の窓に「モデルの申告なし」と出ます。

```js
const model = { modelId: "nodule", version: "1.0" };
const check = await host.models.check(model); // { ok, allowed, registered, status, confirmedOnly }
await host.compute.runJob({ script, inputs, model });
await host.inference.open({ serverId, series, model });
```

検出・分類の結果は `host.findings.record` で記録します。位置は患者座標（LPS、mm）です。宣言していない分類名、画像の外の座標、NaN が 1 つでもあれば、何も記録しません。0 件も記録します。

```js
const r = await host.findings.record({
  series: { studyUid, seriesUid },
  model: { name: "nodule detector", version: "1.0" },
  allowedClasses: ["nodule"],
  findings: [{ className: "nodule", probability: 0.82, point: { lps: [12.5, -40.0, 88.0] }, needsReview: true }],
});
```

## 配布と信頼

- 配布は **GitHub Release のビルド済み zip 資産**（直下に `plugin.json`）。ソース tarball ではない。
- `.sha256` を添付すると、マネージャが取得時に完全性を検証する（推奨。無いと利用者は「承知のうえで導入」の確認が必要になる）。
- 署名（minisign）は上の「署名」。信頼の表示は、当社の公式鍵で署名されたものが「公式」、それ以外は初回に確認画面が出る。
- private リポジトリのプラグインは、マネージャ側の GitHub トークン設定（`graphy.plugins.github-token`）で取得できる。

## 参考

- GRAPHY-Next 本体: <https://github.com/tatsunidas/GRAPHY-Next>
- 型定義: `graphy-plugin.d.ts`（`host` の全 API。エディタで補完が効く）

## AI アシスタントに渡すツール（`aiTools`）

`permissions` に `"ai-tools"` を宣言し、`plugin.json` に `aiTools` を書き、`ui.js` から同名の関数を `export const aiTools` で公開します。

```json
"permissions": ["ai-tools"],
"aiTools": [
  {
    "name": "measure_lesion",
    "description": "Return the lesion size of the current tile (mm).",
    "effect": "read",
    "parameters": {
      "type": "object",
      "properties": { "label": { "type": "string", "maxLength": 40, "description": "Lesion label." } },
      "required": []
    }
  }
]
```

```js
export const aiTools = {
  measure_lesion: async (args, host) => ({ sizeMm: 12.5 }),
};
```

- `effect` は `"read"`（読むだけ）、`"display"`（表示だけ）、`"write"`（データを変える）のどれか。これ以外は本体が捨てます。
- **`"write"` のツールは、実行のたびに本体が確認ダイアログを出します**（既定は「取り消す」。同じ操作でも毎回聞く）。拒否されるとプラグインのコードは呼ばれず、AI には `declined` が返ります。確認の文面の主語は本体が決め、ツールの説明は「プラグインの記述」として引用されます。
- `effect` は**宣言**で、本体は実行中の host 呼び出しに対して強制します。`"read"` / `"display"` と宣言したツールが、それより強い効果を持つ host のメンバ（書き込み系など）に**触れた時点**で、本体が止めて AI に `effect-violation` を返します（`frontend/src/plugins/hostEffects.ts`）。ただし、プラグインのコードは 2D 窓と同じ環境で動くので、止められるのは host 経由の越権だけです（`fetch` や本体モジュールの直接 import は止められません）。隔離ではないので、署名・導入時の同意と、作者の責任は引き続き必要です。
- 書き込みを取り消せるかはプラグインの責任です（本体の 2D ビューアの元に戻す機能は ROI を対象にしません）。取り消す手段が無いなら、説明にそう書いてください（AI は取り消せると言いません）。
- `name` は `^[a-z][a-z0-9_]{0,39}$`、1 プラグイン 8 ツールまで、`description` は 300 文字まで。全プラグイン合計 32 ツールまで。
- `parameters` は `number` / `integer`（`minimum`・`maximum` 必須）、`string`（`maxLength` か `enum` が必須）だけ。入れ子・`additionalProperties`・`pattern` は不可。プロパティは 8 個まで。
- 利用者がアシスタントの「プラグインのツール」でオンにするまで呼ばれません（既定オフ）。呼び出しは 2D 窓で行われ、`activate` は呼ばれません。
- 戻り値は JSON にできる値（深さ 3、4 KB まで。超えた分は切り捨て）。**AI には「信用できないデータ」として渡り**、外部の AI へ送るときは利用者の確認が出ます。患者を特定できる値は返さないでください。

## 外部の公開データを探して取る（`network`）

プラグインの画面（`ui.js`）からは、外部へ通信できません（CSP）。公開データの配布元を検索・取得したいときは、通信先を
`plugin.json` に宣言して、本体に通信を代行させます（**本体の次の版以降・デスクトップ版だけ**）。

```json
"permissions": ["network"],
"network": {
  "hosts": ["zenodo.org"],
  "secrets": [{ "name": "apikey", "host": "api.example.org", "scheme": "bearer" }]
}
```

```js
const r = await host.net.request({ url: "https://zenodo.org/api/records?q=phantom", accept: "application/json" });
if (r.ok && r.status === 200) { /* JSON.parse(r.body) */ }

const d = await host.net.download({ url, expect: { size, md5 } }, { onProgress: (p) => {} });
if (d.ok) {
  const imp = await host.net.importDownload(d.downloadId, { label: "データセット名" });
  if (imp.ok) await host.saveSettings({ imported: imp.studyInstanceUIDs });
}
const here = await host.findStudies({ studyInstanceUIDs }); // 今も手元にあるか（有無と件数だけ）
```

本体が守ること（プラグインからは外せません）:

- **宣言したホストにだけ**出ます（完全一致。ワイルドカード・IP アドレスは不可）。https だけ。公開でないアドレス
  （この端末・施設内）へは出ません。リダイレクト先も同じ検査を通します（配布元が別のホストへ転送するなら、そのホストも宣言する）。
- 最初に使うとき、本体が**通信先の一覧を見せて利用者の許可を取ります**。宣言を変えると取り直します。
- GET だけで、送れるのは URL と `Accept` だけです。この端末の検査・患者の情報を外へ送る用途には使えません。
- 秘密（API キー）は `host.secrets.set(name, value)` で OS の保護領域に保存し、**読み戻せません**。`secret: name` を渡すと、
  `network.secrets` に宣言した相手のホストへの要求にだけ、本体が値を付けます（`basic` は値を `user:key` の形で保存）。
- 取得したものは、大きさとチェックサムを照合できます（`expect`）。**配布元が示すチェックサムがあれば、必ず渡してください。**
- 取り込めるのは DICOM の 1 ファイルか、DICOM を入れた ZIP です。取り込む前に本体が確認を出します。
  取得したものは、取り込み・取り消し・失敗のどれでも消えます（端末のパスはプラグインに渡りません）。

データの**ライセンス・利用の条件は、プラグインが利用者に示してください**（本体は中身の条件を知りません）。
