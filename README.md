<p align="center">
  <img src="docs/images/splash.png" alt="GRAPHY-Next" width="560" />
</p>

<h1 align="center">
  <img src="docs/images/icon.png" alt="" width="28" height="28" align="absmiddle" />
  GRAPHY-Next
</h1>

<p align="center">
  <b>値を自分で確かめられる、拡張できる研究用 DICOM ワークステーション</b><br />
  The research DICOM workstation whose numbers you can verify — and extend.
</p>

- **確かめられる** — 画素値の復号・再スケール、座標の対応、SUV を、真値が解析的に分かるファントムで検証し、
  [論文](https://doi.org/10.1007/s12194-026-01185-0)として公開しています（検証した版は v0.4.0）。
  [ファントム・測定スクリプト・生の結果](https://doi.org/10.5281/zenodo.23223438)を使って、誰でも測り直せます。
  検証したのは試した条件でのこの範囲で、解析機能全般の正しさを示すものではありません。
- **ひと揃い** — Windows / macOS / Linux とブラウザで、2D・MPR・3D・定量解析・匿名化まで使えます。
- **拡張できる** — プラグイン、外部 GPU（Jupyter / Google Colab）での計算、外部 AI クライアント（MCP）に対応します。

動画（各約 1 分・英語）:
[CT の HU を解析ファントムで確かめる](https://youtu.be/u9wSOpEwCdk) ・
[PET の SUV を手計算と比べる](https://youtu.be/Ur19XMwK3bY) ・
[DICOM の匿名化と出力タグの確認](https://youtu.be/6fK8cjtDV-k)

研究・教育用で、医療機器ではありません。

Java Swing の DICOM ワークステーション **GRAPHY** の Web 化（リファクタリング版）。
Spring Boot バックエンド ＋ React フロントエンドを、**Web アプリ** と
**Electron デスクトップアプリ** の 2 モードで動かす。

**ユーザーマニュアル**: <https://tatsunidas.github.io/GRAPHY-Next/>（作成中。ソースは
[`docs/`](docs/)、`mkdocs build` で生成し GitHub Pages へ公開）

> 詳細設計と開発計画は、非公開の資料で管理しています。コードやコメントにある `fw/xxx.md` は、その設計資料のファイル名です。

## 主な機能

**画像ビューア**
- **2D ビューア** — スタック表示、W/L プリセット、シネ、輝度校正（HU / SUV を一元管理）。
- **MPR** — 直交 3 断面のリスライス。ガントリチルト対応。
- **Slicer** — 任意角オブリークのリスライス → セカンダリシリーズとして保存。
- **Curved MPR** — 芯線に沿った 3 種の CPR（ストレッチ / ストレートン / 回転アンフォールド）。
- **3D ビューア（VTK.js）** — ボリューム/サーフェスレンダリング、シネマティックレンダリング
  （WebGL2 散乱 ＋ パストレーサ）、3D 計測・3D カット・Undo、芯線解析、
  ROI ↔ メッシュ変換、メッシュ修復、方向ギズモ。
- **Virtual endoscopy** — 断面の上で経路を作り、管の中を内視鏡のように進んで見る（複数の経路、経路の保存、動画の保存）。

**解析・定量**
- **ROI / マスク** — 2D ROI 描画・管理、マスク塗り。
- **SUV 校正** — PET の SUV 換算（body weight ほか）。
- **Fusion オーバーレイ** — PET/CT 等のフュージョン（LUT 継承・オーバーレイ W/L 上書き）。
- **テクスチャ解析（Radiomics）** — バックエンド RadiomicsJ 連携（設定 UI）。

**データ管理・通信**
- DICOM 保管庫（H2 ＋ ファイルシステム）、DIMSE（C-STORE SCP 等）、DICOMweb、REST。
- **Query / Retrieve**、リモート AE 送信、非 DICOM（動画等）取り込み。
- プラグイン機構、環境設定 / システム / ヘルプメニュー、日英 i18n。
- **Art of Imaging** — 表示中の画像をパブリックドメインの画家の作風へ翻案する（別リポジトリのプラグイン・**0.3.0 以降**）。下記参照。

> 座標・計測の実装方針は
> 設計資料 `fw/cornerstone-3d-geometry-caveat.md` を必読
> （3D ジオメトリは自前の患者 LPS mm 幾何で計算、cornerstone は表示のみ）。

## 構成

```
backend/    Spring Boot (Java 21)  — profile: web / standalone
frontend/   React + TypeScript + Vite — UI 全体
desktop/    Electron — standalone backend を spawn して UI をラップ
scripts/    開発起動・バージョン更新スクリプト
```

| モード | 構成 | backend profile |
|---|---|---|
| Web アプリ | ブラウザ + backend（外部 PACS via DICOMweb/BFF） | `web` |
| デスクトップ | Electron + backend（ローカル H2/FS） | `standalone` |

`GET /api/status` がアクティブな profile とバージョンを返し、UI（ステータスバー /
環境設定＞情報）に表示される。新機能は原則 standalone 前提、web 対応は機能ごとに後追い。

## 必要環境

- JDK 21 / Maven 3.6.3+
- Node.js 20+ / npm

## インストール / 起動（配布物）

### スタンドアロン版（デスクトップ / Electron）

[Releases](../../releases) から OS 別インストーラを入手して実行するだけ。バックエンド
（H2 ＋ ファイルシステム）・Java ランタイム・ffmpeg をすべて同梱するので、追加インストールは不要。

| OS | 成果物 | 備考 |
|---|---|---|
| Windows | `GRAPHY-Next.Setup.<ver>.exe`（NSIS） | 実行してインストール。初回は SmartScreen の警告が出るので「詳細情報 ＞ 実行」 |
| macOS（Apple Silicon） | `GRAPHY-Next-<ver>-arm64.dmg` | マウントして Applications へ。Intel Mac は下の行の `-x64.dmg`。初回は「開いていません」と出るので、「システム設定 ＞ プライバシーとセキュリティ ＞ このまま開く」で開く（Apple の公証はまだ受けていない。画面つきの手順は docs/install.md） |
| macOS（Intel） | `GRAPHY-Next-<ver>-x64.dmg` | 手順は Apple Silicon 版と同じ。M1 以降の Mac には `-arm64.dmg`、Intel Mac には `-x64.dmg`（「このMacについて」のチップで確認） |
| Linux（Ubuntu / Debian） | `graphy-next-desktop_<ver>_amd64.deb` | `sudo apt install ./graphy-next-desktop_<ver>_amd64.deb`（推奨） |
| Linux（その他） | `GRAPHY-Next-<ver>.AppImage` | `chmod +x` して実行。libfuse2 が要る。Ubuntu 24.04 などでは sandbox の制限で起動しないことがあるので `.deb` を使う |

初回起動時にローカルへデータ保管フォルダ / H2 データベースを作成する。DICOM 受信(SCP)・
ローカル保管・全ビューア機能がオフラインで動作する（`standalone` プロファイル）。

保存データ（DICOM 保管庫・H2 データベース・plugins）は OS 標準のユーザーデータ領域
`GRAPHY-Next/` に作成される（インストール先ではなくユーザー領域なので、アンインストール時に
巻き添えで消えない）:

| OS | データ保管場所 |
|---|---|
| Windows | `%APPDATA%\GRAPHY-Next` |
| macOS | `~/Library/Application Support/GRAPHY-Next` |
| Linux | `~/.config/GRAPHY-Next` |

#### アンインストール

アプリ内の **Help ＞ アンインストール（Uninstall）** に、OS 別のアンインストーラの場所と手順を
表示する。いずれも保存データは**既定で保持**され、削除するかどうかは確認のうえ選べる（誤削除防止）。

| OS | アンインストーラ / 手順 |
|---|---|
| Windows | 「設定 ＞ アプリ ＞ GRAPHY-Next ＞ アンインストール」。ウィザードが保存データも削除するか確認する |
| macOS | GRAPHY-Next.app をゴミ箱へ。保存データも消すには同梱スクリプト `Contents/Resources/uninstall/uninstall-macos.command` を実行 |
| Linux | `.deb`: `sudo apt remove graphy-next-desktop`。AppImage: `.AppImage` を削除。保存データ / デスクトップ統合も消すには同梱スクリプト `resources/uninstall/uninstall-linux.sh` を実行 |

#### 更新の確認

起動時に GitHub Releases の最新版を確認し、新しいバージョンがあればダイアログで通知する
（メニュー **Help ＞ 更新を確認（Check for updates）** から手動確認も可能）。通知のみで、
入れ替えは新しいインストーラを実行しての**上書きアップグレード**（データは保持）で行う。
「このバージョンをスキップ」を選ぶと、その版は起動時に再通知しない。

> 参照リポジトリは `desktop/config.json` の `update.repo`。CSP の都合で最新版の取得は
> Electron の main プロセス経由（`api.github.com`）で行う。差分ダウンロードを伴うアプリ内
> 自動更新（electron-updater）は、コード署名体制の整備後に追加予定。

### Web 版（dcm4chee 連携）

Web 版は **UI 同梱 jar を `web` プロファイルで起動**し、外部 PACS（**dcm4chee**）に
**DICOMweb（QIDO/WADO）** で接続する BFF。GRAPHY 自身は画像を保管せず、dcm4chee 側の
Study を参照表示する。

**前提**: JDK 21 ／ Docker（dcm4chee 用）。jar は Releases の `graphy-next-backend.jar`、
または `cd backend && mvn -B clean package` で生成。

**1) dcm4chee-arc を起動**（同梱 compose）

```bash
docker compose -f deploy/dcm4chee/docker-compose.yml up -d
# 初回は WildFly 初期化に数分。UI: http://localhost:8080/dcm4chee-arc/ui2/
```

DICOMweb ベース URL: `http://localhost:8080/dcm4chee-arc/aets/DCM4CHEE/rs`
（テストデータ投入・停止手順など詳細は [`deploy/dcm4chee/README.md`](deploy/dcm4chee/README.md)）

**2) GRAPHY-Next（web）を起動**

dcm4chee が 8080 を使うため、GRAPHY 側は**別ポート（例: 8090）**で起動し、接続先を指定する:

```bash
java -jar graphy-next-backend.jar \
  --spring.profiles.active=web \
  --server.port=8090 \
  --graphy.dicom.dicomweb.base-url=http://localhost:8080/dcm4chee-arc/aets/DCM4CHEE/rs
```

> 恒久設定にするなら `backend/src/main/resources/application-web.yml` の
> `graphy.dicom.dicomweb.base-url`（必要なら `bearer-token`）に記載する。

**3) ブラウザでアクセス**: <http://localhost:8090/>（`GET /api/status` の mode が `web`）

## Art of Imaging（プラグイン）

表示中の DICOM 画像を、パブリックドメインの画家の作風による作品へ翻案し、鑑賞のための
説明を添えて出力します。**本体には同梱されていません**——別リポジトリのプラグインです。

- リポジトリ: <https://github.com/tatsunidas/graphy-next-plugin-art>
- ギャラリー（投稿先）: <https://vis-ionary.com/art-of-graphy/>

> 研究・教育・芸術表現のためのものです。**診断機器ではありません。**
> 生成された画像を診断・臨床判断に用いないでください。

### 必要なもの

- **GRAPHY-Next 0.3.0 以降。** 外部 AI への送信（`host.ai`）・名前を付けて保存
  （`host.file`）・画面に見えている範囲（`getViewState().visibleRegion`）はいずれも
  0.3.0 で入るホスト API です。満たさない版では**導入時に弾かれます**。
- **Gemini の API キー。** 環境設定 ＞ **外部 AI** で設定します。キーは OS のキーチェーンへ
  預けられ、プラグインからは読めません（`GET /api/settings` にも含まれません）。

### 使い方

1. プラグインマネージャから上記リポジトリの URL で導入し、本体を開き直す
2. 環境設定 ＞ **外部 AI** で API キーを設定する
3. 2D ビューアで画像を開き、**解析 ＞ Art of Imaging**
4. 画家を選んで生成する。**ビューアで拡大・パン・回転・W/L を変えると、送る画像もそれに
   追従します**（画面で構図を決めてから生成できます）

### 🔴 外部送信について

このプラグインは**患者由来の画素を第三者（Google）のクラウドへ送ります。**

- 送信のたびに、**実際に送る画像とプロンプト全文**を示す同意ダイアログを本体が出します。
  内容を確認してから許可してください。同意はセッション内・同一シリーズにのみ効きます。
- `ai-egress` 権限を宣言していないプラグインは、同意を求める前に拒否されます
  （**実際に強制される数少ない権限のひとつ**です）。
- 送信画像に DICOM タグは含まれませんが、**画素に焼き込まれた患者情報は消えません**。
  必要なら 匿名化 ＞ **ピクセル焼き込み除去** で消してから使ってください。
- 無料枠では入力が Google のモデル改善に利用され得ます。患者由来の画像は有料ティアで
  扱ってください。
- 院内規程・倫理審査・患者同意の範囲内でご判断ください。

設計の詳細と外部送信の設計判断は、設計資料（`fw/art-of-imaging-design.md`、`fw/security.md`）にあります。

## クイックスタート（開発）

```bash
make install        # frontend / desktop の依存をインストール

# デスクトップモード開発（Electron ウィンドウ、mode: standalone）— 主な検証方法
make dev-desktop        # または: bash scripts/dev-desktop.sh / npm run dev-desktop

# Web モード開発（ブラウザ http://localhost:5173、mode: web）
make dev-web            # または: bash scripts/dev-web.sh

# 本番 web jar 単体起動（UI 同梱、http://localhost:8080）
make run-web
```

> ルートで `npm run build` は禁止（Maven が走る）。フロントの型/ビルド確認は
> `cd frontend && npx tsc --noEmit` / `npx vite build`。

### Windows（PowerShell / コマンドプロンプト）から起動する場合

`make` は GNU Make 前提、`bash scripts/*.sh` は bash 前提のため、素の Windows
（WSL 無し）ではどちらも動かない。**デスクトップモードは `npm run dev-desktop` を使う**
（`scripts\dev-desktop.bat` を呼ぶので Windows ネイティブに動く）:

```
npm run dev-desktop
```

これで自動的に: ① backend を Maven でビルド（初回は数分） → ② `frontend`/`desktop` の
npm 依存が無ければインストール → ③ Vite dev server を `:5173` で起動 → ④
`GRAPHY_DEV=1` で Electron を起動（DevTools 付き）、まで行われる。Electron
ウィンドウを閉じると Vite サーバーも自動停止する。

**前提**: JDK 21 / Maven（`mvn` が PATH にある）、Node.js 20+ / npm。`JAVA_HOME` が
設定されていればそちらの java が優先される（未設定でも PATH 上の java にフォールバック）。

Web モード開発（`npm run dev-web`）は `bash scripts/dev-web.sh` を呼ぶため、Git Bash
（Git for Windows 同梱）等の bash 実行環境が別途必要。

## バージョン変更

唯一のソースは `backend/pom.xml` の `<version>`。1 コマンドで全体（pom /
各 `package.json`）を同期する。`application.yml` の `@project.version@` フィルタで
表示バージョンは pom に自動追従する。

```bash
npm run set-version 1.2.3     # pom / frontend / desktop / root を一括更新
```

## リリース（GitHub Actions 自動）

- `push` / `PR` → CI（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）が
  backend ビルド＆テスト、frontend ビルド。
- タグ `v*` を push → [`release.yml`](.github/workflows/release.yml) が
  **UI 同梱 web jar** と **各 OS の Electron インストーラ**（AppImage / deb / exe / dmg）を
  GitHub Release に自動添付。

```bash
npm run set-version 0.1.0 && git commit -am "release 0.1.0"
git tag v0.1.0 && git push && git push origin v0.1.0
```

## 引用（Citation）

GRAPHY-Next を研究で使う場合は、次の論文を引用してください。

> Kobayashi T. GRAPHY-Next: a web-native, extensible open-source DICOM workstation, with verification of its decoded values and coordinate mapping against analytic phantoms. *Radiological Physics and Technology*. 2026. <https://doi.org/10.1007/s12194-026-01185-0>

## ライセンス

GRAPHY-Next は **デュアルライセンス**で提供されます。

1. **オープンソース — GNU AGPL-3.0**（[`LICENSE`](LICENSE)）。
   自由に利用・改変・再配布できます。ただし AGPL-3.0 の条件（特に、**改変版をネットワーク越しのサービスとして提供する場合は、その完全な対応ソースコードを利用者に公開する義務**）に従う必要があります。研究・教育・評価目的の利用はこのライセンスで無償で行えます。
2. **商用ライセンス**（[`COMMERCIAL-LICENSE.md`](COMMERCIAL-LICENSE.md)）。
   AGPL-3.0 のコピーレフト義務を負わずに、クローズドソース製品への組み込みや独自 SaaS 提供を行いたい組織向けの有償ライセンス。クラウド/エンタープライズ機能や一部の高度プラグインは商用ライセンス下の**別配布**です。

コントリビュートには [`CLA.md`](CLA.md) への同意が必要です（デュアルライセンス運用のため）。第三者ソフトウェアのライセンスは [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md) を参照。

商用ライセンスの問い合わせ: **customerservices@vis-ionary.com**

> **医療機器ではありません / Not for diagnostic use** — GRAPHY-Next は研究・教育目的で提供され、一次診断や臨床的意思決定を目的としたものではありません。
