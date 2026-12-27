/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.DicomTlsService;
import com.vis.graphynext.report.ReportService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * DICOM Send（C-STORE SCU）のオーケストレーション。
 *
 * <p>選択されたスタディ／シリーズに属するローカル DICOM ファイルを {@link DicomStorageService} で解決し、
 * {@link DicomStoreScu#storeAll} で<b>単一アソシエーション</b>としてリモート AE へ送る。standalone 専用
 * （ローカル索引＝H2+FS が前提。web モードでは索引が無いため送信対象を解決できない）。
 */
@Service
public class DicomSendService {

    private static final Logger log = LoggerFactory.getLogger(DicomSendService.class);

    private final DicomStorageService storage;
    private final DicomTlsService tlsService;
    private final DicomStoreScu scu;
    private final ReportService reports;

    public DicomSendService(DicomStorageService storage, DicomTlsService tlsService,
                            com.vis.graphynext.anonymize.PixelCodec codec, ReportService reports) {
        this.storage = storage;
        this.tlsService = tlsService;
        this.scu = new DicomStoreScu(codec);
        this.reports = reports;
    }

    private com.vis.graphynext.dicom.commitment.StorageCommitmentService commitment;
    private com.vis.graphynext.dicom.DicomRemoteAeService remoteAes;

    /** 送信先ごとの通信パラメータを引くため（無ければ既定の通信条件）。 */
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setRemoteAes(com.vis.graphynext.dicom.DicomRemoteAeService remoteAes) {
        this.remoteAes = remoteAes;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    void setCommitment(com.vis.graphynext.dicom.commitment.StorageCommitmentService commitment) {
        this.commitment = commitment;
    }

    /**
     * 送信の付加指定。
     *
     * @param tsPolicy         転送構文の方針
     * @param keyImagesOnly    true なら、選択スタディのレポートのキー画像だけを送る（シリーズの選択は問わない）
     * @param includeKeyObject keyImagesOnly のとき、確定時に作られた KO も送るか
     * @param includeDraftKeyImages keyImagesOnly のとき、下書きのキー画像も送るか（確定前の登録も送れる）
     * @param requestCommitment 送った画像を相手が保管したことの確認（Storage Commitment）も要求するか
     */
    public record Options(DicomStoreScu.TsPolicy tsPolicy, boolean keyImagesOnly, boolean includeKeyObject,
                          boolean includeDraftKeyImages, boolean requestCommitment) {
        /** 保管の確認は要求しない（既定）。 */
        public Options(DicomStoreScu.TsPolicy tsPolicy, boolean keyImagesOnly, boolean includeKeyObject,
                       boolean includeDraftKeyImages) {
            this(tsPolicy, keyImagesOnly, includeKeyObject, includeDraftKeyImages, false);
        }

        /** 下書きのキー画像も含める（既定）。 */
        public Options(DicomStoreScu.TsPolicy tsPolicy, boolean keyImagesOnly, boolean includeKeyObject) {
            this(tsPolicy, keyImagesOnly, includeKeyObject, true);
        }

        public static Options defaults() {
            return new Options(DicomStoreScu.TsPolicy.STORED, false, true);
        }
    }

    /** 送信対象（1 スタディと、その中で送る対象シリーズ。空なら当該スタディ全体）。 */
    public record Selection(String studyUid, List<String> seriesUids) {
    }

    /**
     * 送信結果サマリ。
     *
     * @param total    解決された送信対象ファイル数
     * @param sent     送信成功数
     * @param failed   失敗数
     * @param messages 失敗/警告メッセージ（先頭から最大数件）
     * @param commitmentTransactionUid 保管の確認を要求したときの Transaction UID（要求していない・できなかったときは null）
     */
    public record SendSummary(int total, int sent, int failed, List<String> messages, String commitmentTransactionUid) {
        public SendSummary(int total, int sent, int failed, List<String> messages) {
            this(total, sent, failed, messages, null);
        }
    }

    /** 保存どおりの転送構文で送る。 */
    public SendSummary send(List<Selection> selections, String host, int port, String calledAet,
                            String callingAet, boolean tls) {
        return send(selections, host, port, calledAet, callingAet, tls, Options.defaults());
    }

    /**
     * 選択スタディ/シリーズをリモート AE へ C-STORE する。
     *
     * @param tls true なら TLS（設定が揃っている場合のみ実効。未整備なら平文）。
     */
    public SendSummary send(List<Selection> selections, String host, int port, String calledAet,
                            String callingAet, boolean tls, Options options) {
        return send(selections, host, port, calledAet, callingAet, tls, options, DicomStoreScu.SendListener.NONE);
    }

    /** 進み具合の通知と中止の口つき。解決できなかった分は失敗として数え、通知にも含める。 */
    public SendSummary send(List<Selection> selections, String host, int port, String calledAet,
                            String callingAet, boolean tls, Options options, DicomStoreScu.SendListener listener) {
        List<Path> files = new ArrayList<>();
        List<String> notes = new ArrayList<>();
        int unresolved = 0;
        for (Selection sel : selections) {
            if (sel == null || sel.studyUid() == null || sel.studyUid().isBlank()) {
                continue;
            }
            if (options.keyImagesOnly()) {
                unresolved += resolveKeyImages(sel.studyUid(), options.includeKeyObject(), options.includeDraftKeyImages(), files, notes);
            } else {
                files.addAll(storage.resolveFiles(sel.studyUid(), sel.seriesUids()));
            }
        }
        if (files.isEmpty()) {
            log.warn("DICOM Send: 送信対象ファイルが 0 件（selections={}）", selections.size());
            List<String> msgs = new ArrayList<>(notes);
            if (msgs.isEmpty()) {
                msgs.add("送信対象が見つかりませんでした");
            }
            listener.onTotal(unresolved);
            listener.onProgress(0, unresolved);
            return new SendSummary(unresolved, 0, unresolved, msgs);
        }
        DicomProperties.Tls tlsCfg = tls ? tlsService.effective() : null;
        final int missing = unresolved;
        listener.onTotal(files.size() + missing);
        DicomStoreScu.BatchResult r = scu.storeAll(host, port, calledAet, callingAet, files, tlsCfg, options.tsPolicy(),
                new DicomStoreScu.SendListener() {
                    @Override
                    public void onProgress(int sent, int failed) {
                        listener.onProgress(sent, failed + missing);
                    }

                    @Override
                    public void onConnectFailed() {
                        listener.onConnectFailed();
                    }

                    @Override
                    public boolean cancelled() {
                        return listener.cancelled();
                    }
                }, remoteAes == null ? null : remoteAes.netFor(host, port, calledAet));
        List<String> msgs = new ArrayList<>(notes);
        msgs.addAll(r.messages());
        String commitmentTx = null;
        if (options.requestCommitment() && !r.sentSops().isEmpty()) {
            if (commitment == null) {
                msgs.add("保管の確認を要求できませんでした（この構成では使えません）");
            } else {
                commitmentTx = requestCommitment(host, port, calledAet, callingAet, tlsCfg, r.sentSops(), msgs);
            }
        }
        return new SendSummary(r.total() + unresolved, r.sent(), r.failed() + unresolved, msgs, commitmentTx);
    }

    /**
     * 選択を DICOMweb の宛先（STOW-RS）へ送る。既定の C-STORE の送信は変えない（宛先に URL を選んだときだけ使う）。
     * URL とトークンは保存せず、ログにも出さない。失敗は SOP の UID と理由コードで messages に入れる。
     */
    public SendSummary sendStow(List<Selection> selections, String url, String token) {
        List<Path> files = new ArrayList<>();
        for (Selection sel : selections) {
            if (sel != null && sel.studyUid() != null && !sel.studyUid().isBlank()) {
                files.addAll(storage.resolveFiles(sel.studyUid(), sel.seriesUids()));
            }
        }
        if (files.isEmpty()) {
            return new SendSummary(0, 0, 0, List.of("送信対象が見つかりませんでした"));
        }
        StowRsSender.Result r = new StowRsSender().send(files, url, token);
        List<String> msgs = new ArrayList<>(r.messages());
        msgs.addAll(r.failures().stream().limit(50).toList());
        if (r.failures().size() > 50) {
            msgs.add("ほか " + (r.failures().size() - 50) + " 件の失敗は省略");
        }
        if (r.warnings() > 0) {
            msgs.add("警告つきで保存された画像: " + r.warnings() + " 件");
        }
        return new SendSummary(r.total(), r.stored(), r.failed(), msgs);
    }

    /**
     * 送れた SOP について、相手へ保管の確認を要求する。要求の失敗は送信の成否を変えない（メッセージに足すだけ）。
     * 送ったインスタンスのクラス UID は索引から引く（引けないものは確認の対象にできないので数を伝える）。
     */
    private String requestCommitment(String host, int port, String calledAet, String callingAet,
                                     DicomProperties.Tls tlsCfg, List<String> sentSops, List<String> msgs) {
        List<com.vis.graphynext.dicom.commitment.StorageCommitmentService.SopRef> refs = new ArrayList<>();
        int unknown = 0;
        for (String sop : sentSops) {
            String cls = storage.sopClassOf(sop);
            if (cls == null) {
                unknown++;
            } else {
                refs.add(new com.vis.graphynext.dicom.commitment.StorageCommitmentService.SopRef(cls, sop));
            }
        }
        if (unknown > 0) {
            msgs.add("保管の確認の対象にできない画像が " + unknown + " 件あります（SOP クラスが分かりません）");
        }
        if (refs.isEmpty()) {
            return null;
        }
        try {
            return commitment.request(host, port, calledAet, callingAet, tlsCfg, refs);
        } catch (RuntimeException e) {
            log.warn("Storage Commitment の要求に失敗", e);
            msgs.add("保管の確認を要求できませんでした: " + e.getMessage());
            return null;
        }
    }

    /** 「キー画像のみ」で送れるキー画像と KO（確定済みレポートが参照するもの。下書きは {@code includeDraft} で足す）。 */
    public ReportService.SendableKeyImages sendableKeyImages(String studyUid, boolean includeDraft) {
        return reports.sendableKeyImages(studyUid, includeDraft);
    }

    /**
     * 1 スタディ分のキー画像（と KO）のファイルを files へ足す。保管庫に無いものは足さず、その数を返す（失敗として数える）。
     * キー画像の無いスタディは notes に理由を書くだけで、送信対象にしない。
     */
    private int resolveKeyImages(String studyUid, boolean includeKo, boolean includeDraft, List<Path> files, List<String> notes) {
        ReportService.SendableKeyImages ki = reports.sendableKeyImages(studyUid, includeDraft);
        if (ki.imageSopUids().isEmpty()) {
            notes.add("キー画像がないため送りません（キー画像が未登録）: " + studyUid);
            return 0;
        }
        Set<String> sops = new LinkedHashSet<>(ki.imageSopUids());
        if (includeKo) {
            sops.addAll(ki.koSopUids());
        }
        int missing = 0;
        for (String sop : sops) {
            Path p = storage.resolveInstanceFile(sop);
            if (p == null) {
                missing++;
                notes.add("保管庫に無いため送れません: " + sop);
            } else {
                files.add(p);
            }
        }
        for (String sop : ki.frameRefSopUids()) {
            notes.add("特定フレームのキー画像のため、インスタンス全体を送ります: " + sop);
        }
        return missing;
    }
}
