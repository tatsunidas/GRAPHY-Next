/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import com.vis.graphynext.dicom.AiAlgorithm;
import com.vis.graphynext.dicom.EquipmentIdentity;
import com.vis.graphynext.dicom.Utf8Output;
import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.tracking.TrackingUidService;
import com.vis.graphynext.dicom.web.WebDicomDataService;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.dcm4che3.io.DicomOutputStream;
import org.dcm4che3.util.UIDUtils;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.LocalDateTime;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * 計測レポート（DICOM SR）の生成・保存。
 *
 * <p><b>何を作るか</b>: TID 1500（Imaging Measurement Report）の形に沿った Comprehensive SR。
 * 病変ごとに Measurement Group を作り、**Tracking Identifier / Tracking Unique Identifier** と
 * 長径・短径、計測した画像への参照を入れる。時系列の判定（RECIST の効果判定など）は
 * 所見テキストとして同じ文書に入れる。
 *
 * <p><b>正直に言う制限</b>:
 * <ul>
 *   <li><b>TID 1500 完全準拠は主張しない。</b> 構造は TID 1500 に沿えているが、
 *       テンプレート識別（ContentTemplateSequence）を付けたうえでの完全な検証
 *       （dciodvfy 等）は通していない。相互運用の主眼は「計測値と追跡 ID が機械可読に残ること」。</li>
 *   <li><b>効果判定（CR/PR/SD/PD）はコード化していない</b>（自由文の所見として入れる）。
 *       手元に PS3.16 の該当 CID を確認できていないため、**確認できないコードを書かない**。
 *       誤ったコード値は、正しい値が無いことより有害である。</li>
 *   <li>長径・短径のコードは実務で広く使われている SRT の {@code G-A185 / G-A186} を使う
 *       （dcmjs / OHIF と同じ）。</li>
 * </ul>
 */
@Service
public class MeasurementReportService {

    private static final Logger log = LoggerFactory.getLogger(MeasurementReportService.class);

    /** プラグイン出力の SeriesDescription 接頭辞（派生シリーズと揃える）。 */
    static final String PLUGIN_PREFIX = "[Plugin] ";

    /**
     * 対応する計測種別は {@link SrMeasurementConcepts} の表が単一の出所（これ以外は拒否する。
     * 知らない種別を無言で落とさない）。
     */

    private static final DateTimeFormatter DA = DateTimeFormatter.ofPattern("yyyyMMdd");
    private static final DateTimeFormatter TM = DateTimeFormatter.ofPattern("HHmmss");

    private final DicomStorageService storage;
    /** web モードのときだけ有る。web では保管庫に画像が無いので、雛形の取得も保存も PACS（QIDO・STOW-RS）で行う。 */
    private final ObjectProvider<WebDicomDataService> webProvider;

    /** 追跡 UID の記録。null（単体テストなど）のときは、省略された追跡 UID をそのつど採番する。 */
    private final TrackingUidService tracking;

    public MeasurementReportService(DicomStorageService storage) {
        this(storage, null, null);
    }

    public MeasurementReportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider) {
        this(storage, webProvider, null);
    }

    @Autowired
    public MeasurementReportService(DicomStorageService storage, ObjectProvider<WebDicomDataService> webProvider,
                                    TrackingUidService tracking) {
        this.storage = storage;
        this.webProvider = webProvider;
        this.tracking = tracking;
    }

    /** 生成結果。 */
    public record Result(String seriesInstanceUid, String sopInstanceUid) {}

    /**
     * 参照する画像 1 枚の SOP クラスとフレーム数。{@code numberOfFrames} が null は「不明」
     * （索引にまだ NumberOfFrames が入っていない古い行）。
     */
    public record SopRef(String sopClassUid, Integer numberOfFrames) {}

    /** 改訂の元になった SR（前版）。 */
    public record Predecessor(String studyInstanceUid, String seriesInstanceUid, String sopClassUid, String sopInstanceUid) {}

    /**
     * 改訂版を作る。前版は変えず、同じ検査に<b>新しい SOP インスタンス</b>として保存し、
     * Predecessor Documents Sequence（0040,A360）で前版に繋ぐ。VerificationFlag は常に UNVERIFIED。
     *
     * @param predecessorSopInstanceUid   前版の SOP インスタンス UID
     * @param predecessorSeriesInstanceUid 前版のシリーズ UID。standalone では省略可（保管庫の索引から引く）。web では必須
     */
    public Result revise(String predecessorSopInstanceUid, String predecessorSeriesInstanceUid,
                         MeasurementReportRequest req) throws IOException {
        validate(req);
        if (predecessorSopInstanceUid == null || predecessorSopInstanceUid.isBlank()) {
            throw new IllegalArgumentException("前版の SOP インスタンス UID が必要です");
        }
        WebDicomDataService web = webProvider != null ? webProvider.getIfAvailable() : null;
        Predecessor pred = web != null
                ? webPredecessor(web, req.studyInstanceUid(), predecessorSeriesInstanceUid, predecessorSopInstanceUid)
                : localPredecessor(req.studyInstanceUid(), predecessorSopInstanceUid);
        return save(req, web, pred);
    }

    public Result create(MeasurementReportRequest req) throws IOException {
        validate(req);
        return save(req, webProvider != null ? webProvider.getIfAvailable() : null, null);
    }

    private Result save(MeasurementReportRequest req, WebDicomDataService web, Predecessor pred) throws IOException {

        Attributes tmpl = web != null ? webTemplate(web, req.studyInstanceUid()) : localTemplate(req.studyInstanceUid());

        Map<String, SopRef> refs = web != null ? webReferences(web, req) : localReferences(req);
        Attributes sr = build(tmpl, req, LocalDateTime.now(), refs, pred);
        if (web != null) {
            web.storeDatasets(List.of(sr)); // STOW-RS で PACS へ保存（保管庫へは入れない）
        } else {
            ingest(sr);
        }
        log.info("SR {}: study={} series={} sop={} groups={} findings={}",
                pred == null ? "created" : "revised from " + pred.sopInstanceUid(),
                req.studyInstanceUid(),
                sr.getString(Tag.SeriesInstanceUID),
                sr.getString(Tag.SOPInstanceUID),
                req.groups() == null ? 0 : req.groups().size(),
                req.findings() == null ? 0 : req.findings().size());
        return new Result(sr.getString(Tag.SeriesInstanceUID), sr.getString(Tag.SOPInstanceUID));
    }

    // ------------------------------------------------------------------
    // 構築（テストしやすいよう保管庫から切り離してある）
    // ------------------------------------------------------------------

    /**
     * SR の Attributes を組み立てる。{@code tmpl} は同じスタディの代表インスタンスのヘッダ。
     *
     * @param refs 計測が参照する画像（SOP Instance UID → 実際の SOP クラスとフレーム数）。
     *             参照する画像が 1 枚でも欠けていれば断る（Secondary Capture を代わりに書かない）
     */
    Attributes build(Attributes tmpl, MeasurementReportRequest req, LocalDateTime now, Map<String, SopRef> refs) {
        return build(tmpl, req, now, refs, null);
    }

    /** {@code predecessor} が null でなければ、前版を Predecessor Documents Sequence で参照する改訂版にする。 */
    Attributes build(Attributes tmpl, MeasurementReportRequest req, LocalDateTime now, Map<String, SopRef> refs,
                     Predecessor predecessor) {
        checkReferences(req, refs);
        Attributes a = new Attributes();

        // 患者・検査は元スタディから引き継ぐ（別患者の SR を作らないための単一の出所）。
        int[] inherit = {
                Tag.SpecificCharacterSet,
                Tag.PatientID, Tag.PatientName, Tag.PatientBirthDate, Tag.PatientSex,
                Tag.StudyInstanceUID, Tag.StudyDate, Tag.StudyTime, Tag.StudyID,
                Tag.AccessionNumber, Tag.StudyDescription, Tag.ReferringPhysicianName,
        };
        for (int tag : inherit) {
            copyTag(tmpl, a, tag);
        }
        if (a.getString(Tag.StudyInstanceUID) == null) {
            a.setString(Tag.StudyInstanceUID, VR.UI, req.studyInstanceUid());
        }

        a.setString(Tag.Modality, VR.CS, "SR");
        a.setString(Tag.SOPClassUID, VR.UI, UID.ComprehensiveSRStorage);
        a.setString(Tag.SOPInstanceUID, VR.UI, UIDUtils.createUID());
        a.setString(Tag.SeriesInstanceUID, VR.UI, UIDUtils.createUID());
        a.setInt(Tag.SeriesNumber, VR.IS, 9000);
        a.setInt(Tag.InstanceNumber, VR.IS, 1);
        a.setString(Tag.SeriesDescription, VR.LO, seriesDescription(req));
        a.setString(Tag.ContentDate, VR.DA, now.format(DA));
        a.setString(Tag.ContentTime, VR.TM, now.format(TM));
        EquipmentIdentity.apply(a);

        // 文書としての状態。**未検証（UNVERIFIED）**として出す。読影医の確認行為を
        // アプリが勝手に「検証済み」と記録してはいけない。
        a.setString(Tag.CompletionFlag, VR.CS, "COMPLETE");
        a.setString(Tag.VerificationFlag, VR.CS, "UNVERIFIED");
        if (predecessor != null) {
            a.newSequence(Tag.PredecessorDocumentsSequence, 1).add(predecessorItem(predecessor));
        }

        MeasurementReportRequest.Producer p = req.producer();
        if (p != null) {
            Attributes eq = new Attributes(4);
            eq.setString(Tag.Manufacturer, VR.LO, "GRAPHY-Next plugin");
            eq.setString(Tag.ManufacturerModelName, VR.LO,
                    p.name() != null && !p.name().isBlank() ? p.name() : p.id());
            eq.setString(Tag.SoftwareVersions, VR.LO, p.version() != null ? p.version() : "");
            eq.setString(Tag.ContributionDescription, VR.ST, "Measurement report produced by plugin " + p.id());
            a.newSequence(Tag.ContributingEquipmentSequence, 1).add(eq);
            if (p.algorithm() != null) {
                a.getSequence(Tag.ContributingEquipmentSequence).add(p.algorithm().equipmentItem());
            }
        }

        // 私用コードを使ったときだけ、スキームの素性を明示する（DICOM の要求）。
        addCodingSchemeIdentification(a, req);

        // 参照している画像（Current Requested Procedure Evidence Sequence）。
        // これが無いと、SR を受け取った側が元画像へ辿れない。
        addEvidence(a, req, refs);

        // --- 内容ツリー（root は CONTAINER） ---
        a.setString(Tag.ValueType, VR.CS, "CONTAINER");
        a.newSequence(Tag.ConceptNameCodeSequence, 1)
                .add(code("126000", "DCM", "Imaging Measurement Report"));
        a.setString(Tag.ContinuityOfContent, VR.CS, "SEPARATE");

        Sequence content = a.newSequence(Tag.ContentSequence, 8);

        // 言語（TID 1204）。
        Attributes lang = item("HAS CONCEPT MOD", "CODE",
                code("121049", "DCM", "Language of Content Item and Descendants"));
        lang.newSequence(Tag.ConceptCodeSequence, 1).add(code("eng", "RFC5646", "English"));
        content.add(lang);

        // 観測者（任意）。
        if (req.observerName() != null && !req.observerName().isBlank()) {
            Attributes obs = item("HAS OBS CONTEXT", "PNAME", code("121008", "DCM", "Person Observer Name"));
            obs.setString(Tag.PersonName, VR.PN, req.observerName().trim());
            content.add(obs);
        }

        // 文書タイトル（自由文）。TID 1500 のタイトルは概念名で表すが、
        // 人が一覧で見分けられるよう本文にも残す。
        String title = req.documentTitle() != null && !req.documentTitle().isBlank()
                ? req.documentTitle().trim()
                : "Imaging Measurement Report";
        content.add(text(code("121106", "DCM", "Comment"), title));

        // 画像ライブラリ（TID 1600）。
        content.add(imageLibrary(req, refs));

        // 計測（TID 1500 の Imaging Measurements）。
        content.add(imagingMeasurements(req, refs));

        // 所見（経時判定のまとめ等）。
        if (req.findings() != null && !req.findings().isEmpty()) {
            Attributes findings = container(code("121070", "DCM", "Findings"));
            Sequence fs = findings.newSequence(Tag.ContentSequence, req.findings().size());
            for (MeasurementReportRequest.Finding f : req.findings()) {
                if (f == null || f.text() == null || f.text().isBlank()) {
                    continue;
                }
                String label = f.label() == null || f.label().isBlank() ? "" : f.label().trim() + ": ";
                fs.add(text(code("121106", "DCM", "Comment"), label + f.text().trim()));
            }
            content.add(findings);
        }

        Utf8Output.apply(a); // 元からの写しがすべて終わった後で呼ぶ
        return a;
    }

    /** 画像ライブラリ。計測が参照する画像を 1 か所に列挙する。 */
    private Attributes imageLibrary(MeasurementReportRequest req, Map<String, SopRef> refs) {
        Attributes lib = container(code("111028", "DCM", "Image Library"));
        Sequence libSeq = lib.newSequence(Tag.ContentSequence, 1);
        Attributes group = container(code("126200", "DCM", "Image Library Group"));
        Sequence images = group.newSequence(Tag.ContentSequence, 4);
        for (String sop : referencedSops(req)) {
            images.add(imageItem("CONTAINS", sop, refs.get(sop), null));
        }
        libSeq.add(group);
        return lib;
    }

    /** 追跡 UID。明示があればそれ、無ければ（検査・出所・追跡 ID）で記録した値、記録の仕組みが無ければ採番。 */
    private String trackingUid(MeasurementReportRequest req, MeasurementReportRequest.MeasurementGroup g) {
        if (tracking == null) {
            return g.trackingUid() != null && !g.trackingUid().isBlank() ? g.trackingUid() : UIDUtils.createUID();
        }
        String origin = req.producer() != null ? req.producer().id() : null;
        return tracking.resolve(req.studyInstanceUid(), origin, g.trackingId(), g.trackingUid());
    }

    /** 計測本体。病変ごとに Measurement Group を作る。 */
    private Attributes imagingMeasurements(MeasurementReportRequest req, Map<String, SopRef> refs) {
        Attributes measurements = container(code("126010", "DCM", "Imaging Measurements"));
        Sequence groups = measurements.newSequence(Tag.ContentSequence,
                req.groups() == null ? 0 : req.groups().size());
        if (req.groups() == null) {
            return measurements;
        }
        for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
            Attributes group = container(code("125007", "DCM", "Measurement Group"));
            Sequence gs = group.newSequence(Tag.ContentSequence, 6);

            // 追跡 ID / 追跡 UID。**時系列で同じ病変を結ぶ鍵**なので必ず入れる。
            gs.add(text2("HAS OBS CONTEXT", code("112039", "DCM", "Tracking Identifier"), g.trackingId()));
            String uid = trackingUid(req, g);
            Attributes tuid = item("HAS OBS CONTEXT", "UIDREF", code("112040", "DCM", "Tracking Unique Identifier"));
            tuid.setString(Tag.UID, VR.UI, uid);
            gs.add(tuid);

            if (g.findingText() != null && !g.findingText().isBlank()) {
                gs.add(text(code("121071", "DCM", "Finding"), g.findingText().trim()));
            }

            // 計測した画像（この計測がどの画像に由来するか）。
            if (g.sopInstanceUid() != null && !g.sopInstanceUid().isBlank()) {
                SopRef ref = refs.get(g.sopInstanceUid());
                Attributes src = imageItem("CONTAINS", g.sopInstanceUid(), ref, frameToWrite(g, ref));
                src.newSequence(Tag.ConceptNameCodeSequence, 1)
                        .add(code("121112", "DCM", "Source of Measurement"));
                gs.add(src);
            }

            // ROI の図形（TID 1410 の Image Region の形）。計測値が無くても落とさない。
            if (g.shape() != null) {
                gs.add(imageRegion(g, refs));
            }

            if (g.measurements() != null) {
                for (MeasurementReportRequest.Measurement m : g.measurements()) {
                    gs.add(num(m, req.producer() == null ? null : req.producer().algorithm()));
                }
            }
            groups.add(group);
        }
        return measurements;
    }

    /**
     * ROI の図形（SCOORD）と、その図形を描いた画像（SELECTED FROM → IMAGE。マルチフレームならフレーム付き）。
     * 座標は画素 index に 0.5 を足して書く（{@link SrScoord}）。
     */
    private Attributes imageRegion(MeasurementReportRequest.MeasurementGroup g, Map<String, SopRef> refs) {
        Attributes sc = item("CONTAINS", "SCOORD", code("111030", "DCM", "Image Region"));
        sc.setString(Tag.GraphicType, VR.CS, SrScoord.graphicType(g.shape()));
        sc.setFloat(Tag.GraphicData, VR.FL, SrScoord.graphicData(g.shape()));
        SopRef ref = refs.get(g.sopInstanceUid());
        sc.newSequence(Tag.ContentSequence, 1)
                .add(imageItem("SELECTED FROM", g.sopInstanceUid(), ref, frameToWrite(g, ref)));
        return sc;
    }

    /** 数値計測 1 個（NUM）。 */
    private Attributes num(MeasurementReportRequest.Measurement m, AiAlgorithm ai) {
        Attributes n = item("CONTAINS", "NUM", measurementCode(m.type()));
        Attributes measured = new Attributes(2);
        measured.setString(Tag.NumericValue, VR.DS, trimNumber(m.value()));
        measured.setDouble(Tag.FloatingPointValue, VR.FD, m.value()); // 丸めない値
        measured.newSequence(Tag.MeasurementUnitsCodeSequence, 1).add(unitCode(SrUnits.of(unitOf(m))));
        n.newSequence(Tag.MeasuredValueSequence, 1).add(measured);
        if (m.name() != null && !m.name().isBlank()) {
            // 量の名前。NUM の修飾（HAS CONCEPT MOD → TEXT。PS3.3 Table A.35.3-2 の any type → TEXT, CODE）。
            Sequence content = n.newSequence(Tag.ContentSequence, 1);
            content.add(text2("HAS CONCEPT MOD",
                    code(SrMeasurementConcepts.QUANTITY_NAME_CODE, SrMeasurementConcepts.PRIVATE_SCHEME,
                            SrMeasurementConcepts.QUANTITY_NAME_MEANING),
                    m.name().trim()));
        }
        if (ai != null) {
            // TID 4019 Algorithm Identification（TID 301 の行 19。NUM の HAS CONCEPT MOD）
            Sequence content = n.getSequence(Tag.ContentSequence);
            if (content == null) {
                content = n.newSequence(Tag.ContentSequence, 3);
            }
            content.add(text2("HAS CONCEPT MOD", code("111001", "DCM", "Algorithm Name"), ai.name()));
            content.add(text2("HAS CONCEPT MOD", code("111003", "DCM", "Algorithm Version"), ai.version()));
            if (ai.parameters() != null) {
                content.add(text2("HAS CONCEPT MOD", code("111002", "DCM", "Algorithm Parameters"), ai.parameters()));
            }
        }
        return n;
    }

    /**
     * 単位（UCUM）。呼び出し側が明示したらそれを優先し、無ければ種別ごとの既定を使う。
     *
     * <p>**換算はしない**。値はそのまま入れて単位だけを書く（数値と単位を食い違わせない）。
     */
    private static String unitOf(MeasurementReportRequest.Measurement m) {
        if (m.unit() != null && !m.unit().isBlank()) {
            return m.unit().trim();
        }
        SrMeasurementConcepts.Concept c = SrMeasurementConcepts.of(m.type());
        return c != null ? c.defaultUnit() : "mm";
    }

    /**
     * 計測種別のコード。表（{@link SrMeasurementConcepts}）を引くだけ。
     *
     * <p>長径・短径は実務で広く使われている SRT のコード（受け側がこの値で判別している）。
     * 標準コードを確認できていない種別は**私用スキームで私用と分かるように**書く（表の javadoc）。
     */
    private static Attributes measurementCode(String type) {
        SrMeasurementConcepts.Concept c = SrMeasurementConcepts.of(type);
        if (c == null) {
            // validate() で弾いているのでここには来ない。
            throw new IllegalArgumentException("未知の計測種別: " + type);
        }
        return code(c.codeValue(), c.scheme(), c.meaning());
    }

    /**
     * 私用コーディングスキームを使った場合に、その素性を書く（{@code CodingSchemeIdentificationSequence}）。
     *
     * <p>私用コードを**素性を書かずに**出すと、受け側は designator しか手掛かりが無く、
     * どこの誰の定義なのか辿れない。使ったときだけ付ける（標準コードだけなら書かない）。
     */
    private static void addCodingSchemeIdentification(Attributes a, MeasurementReportRequest req) {
        boolean usesPrivate = false;
        if (req.groups() != null) {
            for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
                if (g.measurements() == null) {
                    continue;
                }
                for (MeasurementReportRequest.Measurement m : g.measurements()) {
                    SrMeasurementConcepts.Concept c = SrMeasurementConcepts.of(m.type());
                    if (c != null && c.isPrivate()) {
                        usesPrivate = true;
                    }
                }
            }
        }
        if (!usesPrivate) {
            return;
        }
        Attributes scheme = new Attributes(4);
        scheme.setString(Tag.CodingSchemeDesignator, VR.SH, SrMeasurementConcepts.PRIVATE_SCHEME);
        scheme.setString(Tag.CodingSchemeUID, VR.UI, SrMeasurementConcepts.PRIVATE_SCHEME_UID);
        scheme.setString(Tag.CodingSchemeName, VR.ST, SrMeasurementConcepts.PRIVATE_SCHEME_NAME);
        scheme.setString(Tag.CodingSchemeResponsibleOrganization, VR.ST,
                "Visionary Imaging Services, Inc.");
        a.newSequence(Tag.CodingSchemeIdentificationSequence, 1).add(scheme);
    }

    /** 参照している SOP Instance UID を重複なく集める（列挙順は入力順）。 */
    private static Set<String> referencedSops(MeasurementReportRequest req) {
        Set<String> out = new LinkedHashSet<>();
        if (req.groups() == null) {
            return out;
        }
        for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
            if (g.sopInstanceUid() != null && !g.sopInstanceUid().isBlank()) {
                out.add(g.sopInstanceUid());
            }
        }
        return out;
    }

    /**
     * 参照画像の証跡（Current Requested Procedure Evidence Sequence）。
     * SR だけを受け取った側が、元のスタディ/シリーズ/インスタンスへ辿れるようにする。
     */
    private void addEvidence(Attributes a, MeasurementReportRequest req, Map<String, SopRef> refs) {
        if (req.groups() == null || req.groups().isEmpty()) {
            return;
        }
        // series UID → SOP UID の集合。
        java.util.Map<String, Set<String>> bySeries = new java.util.LinkedHashMap<>();
        for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
            if (g.seriesInstanceUid() == null || g.seriesInstanceUid().isBlank()
                    || g.sopInstanceUid() == null || g.sopInstanceUid().isBlank()) {
                continue;
            }
            bySeries.computeIfAbsent(g.seriesInstanceUid(), k -> new LinkedHashSet<>()).add(g.sopInstanceUid());
        }
        if (bySeries.isEmpty()) {
            return;
        }
        Attributes study = new Attributes(2);
        study.setString(Tag.StudyInstanceUID, VR.UI, req.studyInstanceUid());
        Sequence seriesSeq = study.newSequence(Tag.ReferencedSeriesSequence, bySeries.size());
        for (var e : bySeries.entrySet()) {
            Attributes series = new Attributes(2);
            series.setString(Tag.SeriesInstanceUID, VR.UI, e.getKey());
            Sequence sops = series.newSequence(Tag.ReferencedSOPSequence, e.getValue().size());
            for (String sop : e.getValue()) {
                Attributes ref = new Attributes(2);
                // 元画像の実際の SOP クラス（索引から引いたもの）。ReferencedSOPClassUID は Type 1 で空にできない。
                ref.setString(Tag.ReferencedSOPClassUID, VR.UI, refs.get(sop).sopClassUid());
                ref.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sop);
                sops.add(ref);
            }
            seriesSeq.add(series);
        }
        a.newSequence(Tag.CurrentRequestedProcedureEvidenceSequence, 1).add(study);
    }

    // ------------------------------------------------------------------
    // 小道具
    // ------------------------------------------------------------------

    private static Attributes code(String value, String scheme, String meaning) {
        Attributes c = new Attributes(3);
        c.setString(Tag.CodeValue, VR.SH, value);
        c.setString(Tag.CodingSchemeDesignator, VR.SH, scheme);
        c.setString(Tag.CodeMeaning, VR.LO, meaning);
        return c;
    }

    /** 単位（UCUM の式）。16 文字を超える式は CodeValue でなく LongCodeValue（0008,0119）に入れる。 */
    private static Attributes unitCode(SrUnits.UnitCode u) {
        Attributes c = new Attributes(3);
        if (u.codeValue() != null) {
            c.setString(Tag.CodeValue, VR.SH, u.codeValue());
        } else {
            c.setString(Tag.LongCodeValue, VR.UC, u.longCodeValue());
        }
        c.setString(Tag.CodingSchemeDesignator, VR.SH, "UCUM");
        c.setString(Tag.CodeMeaning, VR.LO, u.meaning());
        return c;
    }

    private static Attributes item(String relationship, String valueType, Attributes conceptName) {
        Attributes i = new Attributes(6);
        i.setString(Tag.RelationshipType, VR.CS, relationship);
        i.setString(Tag.ValueType, VR.CS, valueType);
        if (conceptName != null) {
            i.newSequence(Tag.ConceptNameCodeSequence, 1).add(conceptName);
        }
        return i;
    }

    private static Attributes container(Attributes conceptName) {
        Attributes c = item("CONTAINS", "CONTAINER", conceptName);
        c.setString(Tag.ContinuityOfContent, VR.CS, "SEPARATE");
        return c;
    }

    private static Attributes text(Attributes conceptName, String value) {
        return text2("CONTAINS", conceptName, value);
    }

    private static Attributes text2(String relationship, Attributes conceptName, String value) {
        Attributes t = item(relationship, "TEXT", conceptName);
        t.setString(Tag.TextValue, VR.UT, value == null ? "" : value);
        return t;
    }

    /** IMAGE 項目。{@code frame} が null なら ReferencedFrameNumber は書かない（単一フレーム・画像全体の参照）。 */
    private static Attributes imageItem(String relationship, String sopInstanceUid, SopRef sop, Integer frame) {
        Attributes img = item(relationship, "IMAGE", null);
        Attributes ref = new Attributes(3);
        ref.setString(Tag.ReferencedSOPClassUID, VR.UI, sop.sopClassUid());
        ref.setString(Tag.ReferencedSOPInstanceUID, VR.UI, sopInstanceUid);
        if (frame != null) {
            ref.setInt(Tag.ReferencedFrameNumber, VR.IS, frame);
        }
        img.newSequence(Tag.ReferencedSOPSequence, 1).add(ref);
        return img;
    }

    /**
     * 書くフレーム番号。マルチフレームの画像で、番号が指定されたときだけ。単一フレームの画像では書かない
     * （Type 1C。単一フレームの SR は従来と 1 バイトも変えない）。フレーム数が不明（null）のときは、
     * 呼び出し側の指定をそのまま書く。
     */
    private static Integer frameToWrite(MeasurementReportRequest.MeasurementGroup g, SopRef ref) {
        if (g.frameNumber() == null) {
            return null;
        }
        if (ref.numberOfFrames() != null && ref.numberOfFrames() <= 1) {
            return null;
        }
        return g.frameNumber();
    }

    /** 参照する画像がすべて解決済みで、フレーム番号が範囲内であることを確かめる。 */
    static void checkReferences(MeasurementReportRequest req, Map<String, SopRef> refs) {
        if (req.groups() == null) {
            return;
        }
        for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
            if (g.sopInstanceUid() == null || g.sopInstanceUid().isBlank()) {
                continue;
            }
            SopRef ref = refs == null ? null : refs.get(g.sopInstanceUid());
            if (ref == null || ref.sopClassUid() == null || ref.sopClassUid().isBlank()) {
                throw new IllegalArgumentException("参照する画像の SOP クラスを引けません（保管庫に無い画像は参照できません）: "
                        + g.sopInstanceUid());
            }
            Integer n = ref.numberOfFrames();
            if (g.frameNumber() != null && n != null && n > 1 && g.frameNumber() > n) {
                throw new IllegalArgumentException("frameNumber がフレーム数を超えています: " + g.frameNumber()
                        + " > " + n + "（" + g.sopInstanceUid() + "）");
            }
        }
    }

    /** Hierarchical SOP Instance Reference（検査 → シリーズ → インスタンス）で前版を指す。 */
    private static Attributes predecessorItem(Predecessor p) {
        Attributes item = new Attributes(2);
        item.setString(Tag.StudyInstanceUID, VR.UI, p.studyInstanceUid());
        Attributes series = new Attributes(2);
        series.setString(Tag.SeriesInstanceUID, VR.UI, p.seriesInstanceUid());
        Attributes sop = new Attributes(2);
        sop.setString(Tag.ReferencedSOPClassUID, VR.UI, p.sopClassUid());
        sop.setString(Tag.ReferencedSOPInstanceUID, VR.UI, p.sopInstanceUid());
        series.newSequence(Tag.ReferencedSOPSequence, 1).add(sop);
        item.newSequence(Tag.ReferencedSeriesSequence, 1).add(series);
        return item;
    }

    private static void requireSr(String sopClassUid, String sop) {
        if (!SrContentReader.isSrClass(sopClassUid)) {
            throw new IllegalArgumentException("前版が SR ではありません（SOP クラス: " + sopClassUid + "）: " + sop);
        }
    }

    /** standalone: 同じ検査の中から前版を引く（別の検査の SR は前版にできない）。 */
    Predecessor localPredecessor(String studyUid, String sop) {
        for (DicomInstance inst : storage.findMatches(null, studyUid, null, sop)) {
            requireSr(inst.getSopClassUid(), sop);
            return new Predecessor(studyUid, inst.getSeriesInstanceUid(), inst.getSopClassUid(), sop);
        }
        throw new IllegalArgumentException("前版の SR がこの検査に見つかりません: " + sop);
    }

    private static Predecessor webPredecessor(WebDicomDataService web, String studyUid, String seriesUid, String sop) {
        if (seriesUid == null || seriesUid.isBlank()) {
            throw new IllegalArgumentException("web では前版のシリーズ UID が必要です");
        }
        for (Attributes m : web.seriesMetadata(studyUid, seriesUid)) {
            if (sop.equals(m.getString(Tag.SOPInstanceUID))) {
                requireSr(m.getString(Tag.SOPClassUID), sop);
                return new Predecessor(studyUid, seriesUid, m.getString(Tag.SOPClassUID), sop);
            }
        }
        throw new IllegalArgumentException("前版の SR がこの検査に見つかりません: " + sop);
    }

    /** standalone: 保管庫の索引（DicomInstance）から、参照する画像の実クラスとフレーム数を引く。 */
    Map<String, SopRef> localReferences(MeasurementReportRequest req) {
        Map<String, SopRef> out = new LinkedHashMap<>();
        for (String sop : referencedSops(req)) {
            for (DicomInstance inst : storage.findMatches(null, req.studyInstanceUid(), null, sop)) {
                out.put(sop, new SopRef(inst.getSopClassUid(), inst.getNumberOfFrames()));
                break;
            }
        }
        return out;
    }

    /** web: 参照するシリーズのメタデータ（WADO-RS）から引く。シリーズ UID が無い参照は引けない。 */
    private static Map<String, SopRef> webReferences(WebDicomDataService web, MeasurementReportRequest req) {
        Map<String, SopRef> out = new LinkedHashMap<>();
        Map<String, List<Attributes>> bySeries = new LinkedHashMap<>();
        if (req.groups() == null) {
            return out;
        }
        for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
            if (g.sopInstanceUid() == null || g.sopInstanceUid().isBlank()) {
                continue;
            }
            if (g.seriesInstanceUid() == null || g.seriesInstanceUid().isBlank()) {
                throw new IllegalArgumentException("web では参照する画像のシリーズ UID が必要です: " + g.sopInstanceUid());
            }
            List<Attributes> metas = bySeries.computeIfAbsent(g.seriesInstanceUid(),
                    k -> web.seriesMetadata(req.studyInstanceUid(), k));
            for (Attributes m : metas) {
                if (g.sopInstanceUid().equals(m.getString(Tag.SOPInstanceUID))) {
                    out.put(g.sopInstanceUid(), new SopRef(m.getString(Tag.SOPClassUID),
                            m.contains(Tag.NumberOfFrames) ? Math.max(1, m.getInt(Tag.NumberOfFrames, 1)) : 1));
                    break;
                }
            }
        }
        return out;
    }

    /**
     * 表示用の DS（16 文字まで）の書式。絶対値が 1 以上 100 万未満（と 0）は小数第 2 位まで、それ以外は
     * 有効数字 3 桁の指数表記（固定小数では小さな値の桁が落ち、大きな値は長くなる）。丸める前の値は
     * FloatingPointValue に入れる。
     */
    static String trimNumber(double v) {
        if (v == 0) {
            return "0.00"; // -0.0 も同じ表記にする。
        }
        if (Math.abs(v) >= 1) {
            String s = String.format(Locale.ROOT, "%.2f", v);
            // 丸めた後の値で見る（999999.996 を "1000000.00" と書かない）。
            if (Math.abs(Double.parseDouble(s)) < 1_000_000) {
                return s;
            }
        }
        // "1.23E-04" → "1.23E-4"、"1.00E+15" → "1.00E15"
        return String.format(Locale.ROOT, "%.2E", v).replaceFirst("E\\+?(-?)0*(?=\\d)", "E$1");
    }

    static String seriesDescription(MeasurementReportRequest req) {
        String desc = req.seriesDescription() != null && !req.seriesDescription().isBlank()
                ? req.seriesDescription().trim()
                : "Measurement Report";
        if (req.producer() == null || desc.startsWith(PLUGIN_PREFIX)) {
            return desc;
        }
        String out = PLUGIN_PREFIX + desc;
        return out.length() <= 64 ? out : out.substring(0, 64);
    }

    void validate(MeasurementReportRequest req) {
        if (req == null || req.studyInstanceUid() == null || req.studyInstanceUid().isBlank()) {
            throw new IllegalArgumentException("studyInstanceUid は必須です");
        }
        boolean noGroups = req.groups() == null || req.groups().isEmpty();
        boolean noFindings = req.findings() == null || req.findings().isEmpty();
        if (noGroups && noFindings) {
            // 中身の無い SR を保管庫に増やさない。
            throw new IllegalArgumentException("groups か findings のどちらかは必要です");
        }
        if (req.groups() != null) {
            for (MeasurementReportRequest.MeasurementGroup g : req.groups()) {
                if (g.trackingId() == null || g.trackingId().isBlank()) {
                    throw new IllegalArgumentException("trackingId は必須です（時系列で病変を結ぶ鍵）");
                }
                boolean noMeasurements = g.measurements() == null || g.measurements().isEmpty();
                if (noMeasurements && g.shape() == null) {
                    // 図形があれば、計測値が無くてもグループを残す（図形だけの ROI を落とさない）。
                    throw new IllegalArgumentException("計測が空のグループがあります: " + g.trackingId());
                }
                if (g.shape() != null) {
                    SrScoord.validate(g.shape());
                    if (g.sopInstanceUid() == null || g.sopInstanceUid().isBlank()) {
                        throw new IllegalArgumentException("図形には sopInstanceUid が必要です（どの画像上の図形かを残す）: "
                                + g.trackingId());
                    }
                }
                if (g.frameNumber() != null) {
                    if (g.frameNumber() < 1) {
                        throw new IllegalArgumentException("frameNumber は 1 以上です: " + g.frameNumber());
                    }
                    if (g.sopInstanceUid() == null || g.sopInstanceUid().isBlank()) {
                        throw new IllegalArgumentException("frameNumber には sopInstanceUid が必要です: " + g.trackingId());
                    }
                }
                for (MeasurementReportRequest.Measurement m : noMeasurements
                        ? List.<MeasurementReportRequest.Measurement>of() : g.measurements()) {
                    SrMeasurementConcepts.Concept concept = SrMeasurementConcepts.of(m.type());
                    if (concept == null) {
                        // **知らない種別を黙って落とさない。** 落とすと「入れたはずの計測が無い」SR ができる。
                        throw new IllegalArgumentException("未知の計測種別: " + m.type()
                                + "（対応: " + SrMeasurementConcepts.supportedTypes() + "）");
                    }
                    if (concept.defaultUnit() == null && (m.unit() == null || m.unit().isBlank())) {
                        throw new IllegalArgumentException("計測種別 " + m.type() + " は単位が必須です");
                    }
                    SrUnits.of(unitOf(m)); // UCUM の式として書けない単位は、ここで断る
                    if (concept.nameRequired() && (m.name() == null || m.name().isBlank())) {
                        // 割合・比・スコアは「何の値か」が名前でしか決まらない。黙って名無しで保存しない。
                        throw new IllegalArgumentException("計測種別 " + m.type() + " は量の名前（name）が必須です");
                    }
                    if (m.value() == null || !Double.isFinite(m.value()) || (m.value() < 0 && !concept.signed())) {
                        // 負値は「引き算の向きを間違えた」等の取り違えでしか出ない。
                        // 線量・体積・半減期はいずれも非負なので、ここで落として気付かせる。
                        throw new IllegalArgumentException("計測値が不正です: " + m.value());
                    }
                }
            }
        }
    }

    private static void copyTag(Attributes from, Attributes to, int tag) {
        if (!from.contains(tag)) {
            return;
        }
        VR vr = from.getVR(tag);
        String[] v = from.getStrings(tag);
        if (v != null && v.length > 0) {
            to.setString(tag, vr, v);
        }
    }

    Attributes localTemplate(String studyUid) throws IOException {
        List<Path> files = storage.resolveFiles(studyUid, null);
        if (files.isEmpty()) {
            throw new IllegalArgumentException("スタディが見つかりません: " + studyUid);
        }
        return readHeader(files.get(0));
    }

    /** web: スタディの最初のシリーズの最初のインスタンスのメタデータを、患者・検査のタグの雛形にする。 */
    static Attributes webTemplate(WebDicomDataService web, String studyUid) {
        for (Attributes se : web.searchSeries(studyUid, java.util.Map.of())) {
            String seriesUid = se.getString(Tag.SeriesInstanceUID);
            if (seriesUid == null) {
                continue;
            }
            List<Attributes> metas = web.seriesMetadata(studyUid, seriesUid);
            if (!metas.isEmpty()) {
                return metas.get(0);
            }
        }
        throw new IllegalArgumentException("スタディが見つかりません (web): " + studyUid);
    }

    private Attributes readHeader(Path p) throws IOException {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            return in.readDataset();
        }
    }

    /** Part-10 一時ファイルに書き出してから保管庫へ取り込む。 */
    void ingest(Attributes attrs) throws IOException {
        Path tmp = Files.createTempFile("sr-", ".dcm");
        boolean consumed = false;
        try {
            Attributes fmi = attrs.createFileMetaInformation(UID.ExplicitVRLittleEndian);
            try (DicomOutputStream dos = new DicomOutputStream(tmp.toFile())) {
                dos.writeDataset(fmi, attrs);
            }
            storage.ingest(tmp, true);
            consumed = true;
        } finally {
            if (!consumed) {
                Files.deleteIfExists(tmp);
            }
        }
    }
}
