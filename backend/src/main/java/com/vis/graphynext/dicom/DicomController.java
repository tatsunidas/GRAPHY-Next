/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.vis.graphynext.dicom.qr.DimseOutcome;
import com.vis.graphynext.dicom.qr.DimseQrService;
import com.vis.graphynext.dicom.qr.QrFindException;
import com.vis.graphynext.dicom.qr.QrProbeService;
import com.vis.graphynext.dicom.qr.QrRetrieveService;
import com.vis.graphynext.dicom.qr.QrSeriesRow;
import com.vis.graphynext.dicom.qr.QrStudyRow;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.DicomSendService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * DICOM 通信の REST エンドポイント。当面は C-ECHO 疎通確認のみ。
 */
@RestController
@RequestMapping("/api/dicom")
public class DicomController {

    /** この処理が読んでいる検査（一括の削除・移動と、自動削除から守る）。手で組み立てた場合は自前の入れ物。 */
    private com.vis.graphynext.activity.BusyStudies busy = new com.vis.graphynext.activity.BusyStudies();

    @org.springframework.beans.factory.annotation.Autowired
    void setBusyStudies(com.vis.graphynext.activity.BusyStudies busy) {
        this.busy = busy;
    }

    private static final Logger log = LoggerFactory.getLogger(DicomController.class);

    /** Settings(H2) に送信先 Remote AE を JSON 配列で保存するキー。frontend と一致させること。 */
    public static final String REMOTE_AES_KEY = "dicom.remoteAes";

    private final DicomEchoScu echoScu;
    private final DicomProperties props;
    private final DicomLocalAeService localAe;
    private final DicomTlsService tlsService;
    private final DimseQrService qr;
    private final QrRetrieveService qrRetrieve;
    private final DicomSendService send;
    private final DicomStorageService storage;
    private final org.springframework.beans.factory.ObjectProvider<WebDicomDataService> webProvider;
    private final DicomScpLifecycle scp; // scp.enabled=false のとき null
    private final DicomRemoteAeService remoteAeService;
    private final DicomQrAccess qrAccess;
    private final QrProbeService qrProbe;

    public DicomController(DicomEchoScu echoScu, DicomProperties props, DicomLocalAeService localAe,
                           DicomTlsService tlsService, DimseQrService qr,
                           QrRetrieveService qrRetrieve, DicomSendService send, DicomStorageService storage,
                           org.springframework.beans.factory.ObjectProvider<WebDicomDataService> webProvider,
                           org.springframework.beans.factory.ObjectProvider<DicomScpLifecycle> scpProvider,
                           DicomRemoteAeService remoteAeService, DicomQrAccess qrAccess, QrProbeService qrProbe) {
        this.echoScu = echoScu;
        this.props = props;
        this.localAe = localAe;
        this.tlsService = tlsService;
        this.qr = qr;
        this.qrRetrieve = qrRetrieve;
        this.send = send;
        this.storage = storage;
        this.webProvider = webProvider;
        this.scp = scpProvider.getIfAvailable();
        this.remoteAeService = remoteAeService;
        this.qrAccess = qrAccess;
        this.qrProbe = qrProbe;
    }

    /**
     * 相手が検索を断った・エラーを返した・応答せず切った、を画面が区別できる形で返す
     * （{@code kind}・{@code status}・{@code errorComment}・{@code reason}。患者の値は含まない）。
     */
    @org.springframework.web.bind.annotation.ExceptionHandler(QrFindException.class)
    public org.springframework.http.ResponseEntity<Map<String, Object>> onQrFailure(QrFindException e) {
        DimseOutcome o = e.outcome();
        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("error", "qr-find-failed");
        body.put("kind", o.kind().name());
        body.put("status", o.status() == null ? null : String.format("%04XH", o.status()));
        body.put("errorComment", o.errorComment());
        body.put("reason", o.reason());
        body.put("message", e.getMessage());
        return org.springframework.http.ResponseEntity.status(org.springframework.http.HttpStatus.BAD_GATEWAY)
                .body(body);
    }

    /** リモート AE へ C-ECHO（callingAet 省略時は自局 AE。tls=true で TLS 接続）。 */
    @PostMapping("/echo")
    public EchoResult echo(@RequestBody EchoRequest req) {
        String callingAet = (req.callingAet() == null || req.callingAet().isBlank())
                ? localAe.aeTitle() : req.callingAet();
        DicomProperties.Tls tls = req.tls() ? tlsService.effective() : null;
        return echoScu.echo(req.host(), req.port(), req.calledAet(), callingAet, tls,
                remoteAeService.netFor(req.host(), req.port(), req.calledAet()));
    }

    /** グローバル DIMSE TLS 設定（自局の鍵材料）の取得。 */
    @GetMapping("/tls-config")
    public DicomTlsService.TlsConfigDto tlsConfig() {
        return tlsService.get();
    }

    /** グローバル DIMSE TLS 設定の保存。SCU 送信は即時反映、SCP リスナーは再起動後に反映。 */
    @PostMapping("/tls-config")
    public DicomTlsService.TlsConfigDto saveTlsConfig(@RequestBody DicomTlsService.TlsConfigDto req)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        return tlsService.save(req);
    }

    /** ローカル SCP リスナーの状態。 */
    @GetMapping("/scp")
    public Map<String, Object> scpStatus() {
        boolean enabled = scp != null;
        return Map.of(
                "enabled", enabled,
                "running", enabled && scp.getServer().isRunning(),
                "aeTitle", enabled ? scp.getServer().getAeTitle() : localAe.aeTitle(),
                "port", enabled ? scp.getServer().getPort() : localAe.scpPort(),
                // enabled=設定上の ON/OFF、active=いまのリスナーが実際に応答するか（設定の変更は再起動後に反映）
                "queryRetrieve", Map.of(
                        "enabled", qrAccess.enabled(),
                        "active", enabled && scp.isQueryRetrieveActive(),
                        "allowAll", qrAccess.allowAll()));
    }

    /** C-FIND: リモート PACS をクエリしてスタディ一覧を返す。 */
    @PostMapping("/qr/find")
    public List<StudyDto> find(@RequestBody QrFindRequest req) throws IOException {
        return qr.findStudies(req.host(), req.port(), req.calledAet(),
                req.matchKeys() == null ? Map.of() : req.matchKeys(), req.tls());
    }

    /** C-GET: リモート PACS から study を取得しローカル索引へ取り込む。 */
    @PostMapping("/qr/get")
    public Map<String, Object> get(@RequestBody QrRequest req) throws IOException {
        int n = qr.getStudy(req.host(), req.port(), req.calledAet(), req.studyUid(), req.tls());
        return Map.of("retrieved", n, "studyUid", req.studyUid());
    }

    /** C-MOVE: リモート PACS から指定 AE（既定は自局）へ study を送らせる。 */
    @PostMapping("/qr/move")
    public Map<String, Object> move(@RequestBody QrMoveRequest req) throws IOException {
        String dest = (req.destAet() == null || req.destAet().isBlank())
                ? localAe.aeTitle() : req.destAet();
        int exit = qr.moveStudy(req.host(), req.port(), req.calledAet(), req.studyUid(), dest, req.tls());
        return Map.of("exitCode", exit, "destAet", dest, "studyUid", req.studyUid());
    }

    // ── QR ウィンドウ（Query/Retrieve） ─────────────────────────────

    /** QR: STUDY レベル C-FIND（生年月日/性別/受付番号/シリーズ数を含む拡張版）。 */
    @PostMapping("/qr/find-studies")
    public List<QrStudyRow> qrFindStudies(@RequestBody QrFindRequest req) throws IOException {
        return qr.findStudiesForQr(req.host(), req.port(), req.calledAet(),
                req.matchKeys() == null ? Map.of() : req.matchKeys(), req.tls());
    }

    /**
     * QR: STUDY レベル C-FIND に、あいまい一致の要求と相手の受け入れ結果（警告）を付けた版。
     * 相手があいまい一致を受け入れなかったとき、{@code warnings} に {@code fuzzy-refused} を入れる。
     */
    @PostMapping("/qr/find-studies-detailed")
    public QrFindResult qrFindStudiesDetailed(@RequestBody QrFindRequest req) throws IOException {
        var fuzzy = new com.vis.graphynext.dicom.qr.DimseQrService.FuzzyRequest(req.fuzzyName());
        List<QrStudyRow> rows = qr.findStudiesForQr(req.host(), req.port(), req.calledAet(),
                req.matchKeys() == null ? Map.of() : req.matchKeys(), req.tls(), null, fuzzy);
        return new QrFindResult(rows, fuzzy.warnings());
    }

    /** 通信テスト: 試す段の一覧（実行順）。 */
    @GetMapping("/qr/probe/plan")
    public List<QrProbeService.Step> qrProbePlan() {
        return qrProbe.plan();
    }

    /** 通信テスト: 1 段を実行する（疎通・検索のパターン・GET の許可・MOVE の許可）。 */
    @PostMapping("/qr/probe/run")
    public QrProbeService.Result qrProbeRun(@RequestBody ProbeRunRequest req) {
        return qrProbe.run(req.stepId(), new QrProbeService.Request(req.host(), req.port(), req.calledAet(),
                req.tls(), req.patientId(), req.studyDate(), req.studyUid()));
    }

    /** QR: SERIES レベル C-FIND（指定スタディ内のシリーズ）。 */
    @PostMapping("/qr/find-series")
    public List<QrSeriesRow> qrFindSeries(@RequestBody QrSeriesRequest req) throws IOException {
        return qr.findSeries(req.host(), req.port(), req.calledAet(), req.studyUid(),
                req.matchKeys() == null ? Map.of() : req.matchKeys(), req.tls());
    }

    /**
     * QR: リトリーブ開始（非同期）。両モードとも C-GET で取得し、standalone は索引へ取込・web は dcm4chee へ
     * STOW する。返り値の jobId を {@code GET /qr/retrieve/{jobId}} でポーリングして進捗を取得する。
     */
    @PostMapping("/qr/retrieve")
    public Map<String, String> qrRetrieve(@RequestBody QrRetrieveRequest req) {
        String jobId = qrRetrieve.start(req.host(), req.port(), req.calledAet(),
                req.studyUid(), req.seriesUid(), req.expected(), req.tls());
        return Map.of("jobId", jobId);
    }

    /** QR: リトリーブ進捗。 */
    @GetMapping("/qr/retrieve/{jobId}")
    public QrRetrieveService.JobStatus qrRetrieveStatus(@PathVariable String jobId) {
        QrRetrieveService.JobStatus s = qrRetrieve.status(jobId);
        if (s == null) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.NOT_FOUND, "unknown jobId: " + jobId);
        }
        return s;
    }

    /**
     * QR: 保存済み件数の問い合わせ（バッチ）。standalone はローカル索引、web は dcm4chee QIDO で数える。
     * 各要素 {@code {studyUid, seriesUid?}} に対し {@code {studyUid, seriesUid, storedCount}} を返す。
     */
    @PostMapping("/qr/stored")
    public List<StoredResult> qrStored(@RequestBody List<StoredQuery> queries) {
        WebDicomDataService web = webProvider.getIfAvailable();
        List<StoredResult> out = new ArrayList<>();
        for (StoredQuery q : queries) {
            long count = (web != null)
                    ? web.storedCount(q.studyUid(), q.seriesUid())
                    : storage.storedCount(q.studyUid(), q.seriesUid());
            out.add(new StoredResult(q.studyUid(), q.seriesUid(), count));
        }
        return out;
    }

    /**
     * 設定済みリモート AE 一覧（DICOM Send / C-MOVE 宛先の選択肢として frontend が使う）。
     * application.yml の {@code graphy.dicom.remote-aes}（運用配布の既定値）と、Settings(H2) に
     * GUI から保存された分（{@link #REMOTE_AES_KEY}）を<b>マージ</b>して返す。AE タイトル重複は
     * Settings 側で上書きする。
     */
    @GetMapping("/remote-aes")
    public List<RemoteAeDto> remoteAes() {
        return remoteAeService.list();
    }

    /** 設定済みの接続先（通信パラメータを含む）をファイルに保存できる形で返す。 */
    @GetMapping("/remote-aes/export")
    public java.util.Map<String, Object> exportRemoteAes() {
        return java.util.Map.of("format", DicomRemoteAeService.EXPORT_FORMAT, "version", 1, "nodes",
                remoteAeService.list());
    }

    public record ImportNodesRequest(List<RemoteAeDto> nodes) {
    }

    /**
     * 接続先の一覧を取り込む（AE タイトルが同じものは上書き、無いものは追加）。1 件でも不正なら何も反映せず、
     * 400 で行ごとの理由を返す。
     */
    @PostMapping("/remote-aes/import")
    public DicomRemoteAeService.ImportResult importRemoteAes(@RequestBody ImportNodesRequest req)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        return remoteAeService.importNodes(req == null ? null : req.nodes());
    }

    @org.springframework.web.bind.annotation.ExceptionHandler(DicomRemoteAeService.InvalidNodesException.class)
    public org.springframework.http.ResponseEntity<java.util.Map<String, Object>> invalidNodes(
            DicomRemoteAeService.InvalidNodesException e) {
        return org.springframework.http.ResponseEntity.badRequest()
                .body(java.util.Map.of("error", "invalid-nodes", "problems", e.problems()));
    }

    /**
     * DICOM Send: 選択スタディ/シリーズをリモート AE へ C-STORE する（standalone のローカル索引が前提）。
     * callingAet 省略時は自局 AE。tls=true で TLS 接続（設定が揃っている場合のみ実効）。
     */
    @PostMapping("/send")
    public DicomSendService.SendSummary send(@RequestBody SendRequest req) {
        List<DicomSendService.Selection> selections = selectionsOf(req);
        var options = optionsOf(req);
        try (com.vis.graphynext.activity.BusyStudies.Hold hold = busy.hold(
                selections.stream().map(DicomSendService.Selection::studyUid).toList())) {
            return send.send(selections, req.host(), req.port(), req.calledAet(), callingAetOf(req, localAe), req.tls(), options);
        }
    }

    /**
     * DICOMweb の宛先（STOW-RS）へ送る。トークンは保存せず、毎回この要求で受け取る。
     * 宛先 URL が不正（平文の外部通信・URL に秘密を含む等）なら 400。
     */
    @PostMapping("/send/stow")
    public DicomSendService.SendSummary sendStow(@RequestBody StowSendRequest req) {
        List<DicomSendService.Selection> selections = (req.selections() == null ? List.<SendSelection>of() : req.selections())
                .stream().map(s -> new DicomSendService.Selection(s.studyUid(), s.seriesUids())).toList();
        try (com.vis.graphynext.activity.BusyStudies.Hold hold = busy.hold(
                selections.stream().map(DicomSendService.Selection::studyUid).toList())) {
            return send.sendStow(selections, req.url(), req.token());
        } catch (com.vis.graphynext.dicom.store.StowRsSender.InvalidTargetException e) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.BAD_REQUEST, e.getMessage());
        }
    }

    public record StowSendRequest(List<SendSelection> selections, String url, String token) {
        /** トークンを誤ってログへ出さない。 */
        @Override
        public String toString() {
            return "StowSendRequest[url=" + url + ", token=" + (token == null || token.isBlank() ? "なし" : "***") + "]";
        }
    }

    /** 送信の依頼から、送る対象・付加指定・自局 AE を取り出す（同期版とジョブ版で共通）。 */
    static List<DicomSendService.Selection> selectionsOf(SendRequest req) {
        return (req.selections() == null ? List.<SendSelection>of() : req.selections())
                .stream()
                .map(s -> new DicomSendService.Selection(s.studyUid(), s.seriesUids()))
                .toList();
    }

    static String callingAetOf(SendRequest req, DicomLocalAeService localAe) {
        return (req.callingAet() == null || req.callingAet().isBlank()) ? localAe.aeTitle() : req.callingAet();
    }

    /** @throws org.springframework.web.server.ResponseStatusException 転送構文が不正なとき（400） */
    static DicomSendService.Options optionsOf(SendRequest req) {
        com.vis.graphynext.dicom.store.DicomStoreScu.TsPolicy policy;
        try {
            policy = req.transferSyntax() == null || req.transferSyntax().isBlank()
                    ? com.vis.graphynext.dicom.store.DicomStoreScu.TsPolicy.STORED
                    : com.vis.graphynext.dicom.store.DicomStoreScu.TsPolicy.valueOf(req.transferSyntax());
        } catch (IllegalArgumentException e) {
            throw new org.springframework.web.server.ResponseStatusException(
                    org.springframework.http.HttpStatus.BAD_REQUEST, "transferSyntax が不正です: " + req.transferSyntax());
        }
        return new DicomSendService.Options(policy, req.keyImagesOnly(),
                req.includeKeyObject() == null || req.includeKeyObject(),
                req.includeDraftKeyImages() == null || req.includeDraftKeyImages(),
                Boolean.TRUE.equals(req.requestCommitment()));
    }

    /**
     * 「キー画像のみ」送信が使えるか: スタディのレポート（確定済み＋既定では下書き）が参照するキー画像の数と、
     * KO の数、特定フレームを指すキー画像の数（インスタンス全体を送るので利用者へ注記する）。
     */
    @GetMapping("/send/key-images")
    public KeyImageAvailability sendKeyImages(@org.springframework.web.bind.annotation.RequestParam String studyUid,
                                              @org.springframework.web.bind.annotation.RequestParam(defaultValue = "true") boolean includeDraft) {
        var ki = send.sendableKeyImages(studyUid, includeDraft);
        return new KeyImageAvailability(ki.imageSopUids().size(), ki.koSopUids().size(), ki.frameRefSopUids().size());
    }

    public record KeyImageAvailability(int keyImages, int keyObjects, int frameRefs) {
    }

    public record EchoRequest(String host, int port, String calledAet, String callingAet, boolean tls) {
    }

    /**
     * @param find この通信先の検索（C-FIND）の方式。null なら従来どおり（{@link FindProfile#DEFAULT}）。
     */
    public record RemoteAeDto(String aeTitle, String host, int port, boolean tls,
                              com.vis.graphynext.dicom.qr.FindProfile find, DicomNetProfile net) {
        public RemoteAeDto(String aeTitle, String host, int port, boolean tls) {
            this(aeTitle, host, port, tls, null, null);
        }

        public RemoteAeDto(String aeTitle, String host, int port, boolean tls,
                           com.vis.graphynext.dicom.qr.FindProfile find) {
            this(aeTitle, host, port, tls, find, null);
        }
    }

    public record SendSelection(String studyUid, List<String> seriesUids) {
    }

    public record SendRequest(List<SendSelection> selections, String host, int port, String calledAet,
                              String callingAet, boolean tls, String transferSyntax, boolean keyImagesOnly,
                              Boolean includeKeyObject, Boolean includeDraftKeyImages, Boolean requestCommitment) {
    }

    public record ProbeRunRequest(String stepId, String host, int port, String calledAet, boolean tls,
                                  String patientId, String studyDate, String studyUid) {
    }

    public record QrFindRequest(String host, int port, String calledAet, Map<String, String> matchKeys, boolean tls,
                                boolean fuzzyName) {
        public QrFindRequest(String host, int port, String calledAet, Map<String, String> matchKeys, boolean tls) {
            this(host, port, calledAet, matchKeys, tls, false);
        }
    }

    public record QrFindResult(List<QrStudyRow> studies, List<String> warnings) {
    }

    public record QrRequest(String host, int port, String calledAet, String studyUid, boolean tls) {
    }

    public record QrMoveRequest(String host, int port, String calledAet, String studyUid, String destAet, boolean tls) {
    }

    public record QrSeriesRequest(String host, int port, String calledAet, String studyUid,
                                  Map<String, String> matchKeys, boolean tls) {
    }

    public record QrRetrieveRequest(String host, int port, String calledAet, String studyUid, String seriesUid,
                                    int expected, boolean tls) {
    }

    public record StoredQuery(String studyUid, String seriesUid) {
    }

    public record StoredResult(String studyUid, String seriesUid, long storedCount) {
    }
}
