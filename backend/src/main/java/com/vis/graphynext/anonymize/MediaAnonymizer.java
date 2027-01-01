/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import com.vis.graphynext.dicom.Mosaic;
import com.vis.graphynext.dicom.video.VideoFragmentExtractor;
import com.vis.graphynext.nondicom.FfmpegLocator;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.BulkData;
import org.dcm4che3.data.Fragments;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.springframework.stereotype.Component;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/**
 * 媒体（CD/DVD/USB）へ書き出す 1 ファイルずつの匿名化。
 *
 * <p>属性の匿名化と焼き込みは {@link AnonymizeService} と同じ処理を通し、その後に
 * {@link MediaMetadataScrubber} で追加の消去をする。<b>消せたと言えないものは出力しない</b>。
 */
@Component
public class MediaAnonymizer {

    /** 1 インスタンスの扱い。 */
    public enum Verdict {
        /** そのまま（属性を匿名化して）入れる。 */
        INCLUDE,
        /** 登録されたマスクを塗って入れる。 */
        BURN,
        /** 焼き込みの疑いがあり、塗れるマスクが無い。 */
        EXCLUDE_BURN,
        /** SR・表示状態（PR）・埋め込み文書。 */
        EXCLUDE_DOCUMENT,
        /** 画素の中の付帯情報を消せない（動画の変換ツールが無い・未対応の圧縮形式）。 */
        EXCLUDE_OTHER;

        public boolean included() {
            return this == INCLUDE || this == BURN;
        }
    }

    /** @param file 匿名化した Part 10 ファイル（除いたときは null）。呼び出し側が消す。 */
    public record Output(Verdict verdict, Path file, String newPatientId) {
    }

    private static final String SR_PREFIX = "1.2.840.10008.5.1.4.1.1.88.";
    private static final String KO_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.88.59";
    private static final String PR_PREFIX = "1.2.840.10008.5.1.4.1.1.11.";
    private static final long FFMPEG_TIMEOUT_SEC = 600;

    private final AnonymizeService service;
    private final AnonymizeMaskStore masks;
    private final FfmpegLocator ffmpeg;
    private final DicomAnonymizerEngine engine = new DicomAnonymizerEngine();

    public MediaAnonymizer(AnonymizeService service, AnonymizeMaskStore masks, FfmpegLocator ffmpeg) {
        this.service = service;
        this.masks = masks;
        this.ffmpeg = ffmpeg;
    }

    /** ヘッダだけを読んで扱いを決める（書き出す前の件数表示と、書き出しの両方が使う）。 */
    public Verdict classify(Path src) throws IOException {
        Attributes ds;
        String tsuid;
        try (DicomInputStream in = new DicomInputStream(src.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.NO);
            in.readFileMetaInformation();
            ds = in.readDataset(-1, Tag.PixelData);
            tsuid = in.getTransferSyntax();
        }
        return classify(ds, tsuid);
    }

    private Verdict classify(Attributes ds, String tsuid) {
        String sop = ds.getString(Tag.SOPClassUID, "");
        String modality = ds.getString(Tag.Modality, "");
        if (ds.contains(Tag.EncapsulatedDocument) || sop.startsWith("1.2.840.10008.5.1.4.1.1.104.")
                || (sop.startsWith(SR_PREFIX) && !KO_SOP_CLASS.equals(sop)) || sop.startsWith(PR_PREFIX)
                || "SR".equals(modality) || "PR".equals(modality)) {
            return Verdict.EXCLUDE_DOCUMENT;
        }
        boolean video = isVideo(tsuid);
        AnonymizeMaskStore.SeriesMask mask = masks.get(ds.getString(Tag.SeriesInstanceUID, ""));
        String sopUid = ds.getString(Tag.SOPInstanceUID, "");
        if (mask != null && mask.allPolygons().stream().anyMatch(p -> p.appliesTo(sopUid))) {
            // 塗れない・一部のフレームしか指定が無いものは、焼き込みが残るとみなす
            if (video || service.burnBlockerOf(ds, tsuid, mask, sopUid) != null || !coversAllFrames(ds, mask, sopUid)) {
                return Verdict.EXCLUDE_BURN;
            }
            return supportedSyntax(tsuid) ? Verdict.BURN : Verdict.EXCLUDE_OTHER;
        }
        // 受信時の匿名化（ReceiveAnonymizer）と同じ規則
        String burned = ds.getString(Tag.BurnedInAnnotation);
        if ("YES".equalsIgnoreCase(burned)
                || (burned == null && ReceiveAnonymizer.BURN_PRONE_MODALITIES.contains(modality))) {
            return Verdict.EXCLUDE_BURN;
        }
        if (video) {
            return ffmpegUsable() ? Verdict.INCLUDE : Verdict.EXCLUDE_OTHER;
        }
        return supportedSyntax(tsuid) ? Verdict.INCLUDE : Verdict.EXCLUDE_OTHER;
    }

    private static boolean coversAllFrames(Attributes ds, AnonymizeMaskStore.SeriesMask mask, String sopUid) {
        int frames = Math.max(1, ds.getInt(Tag.NumberOfFrames, 1));
        int rows = ds.getInt(Tag.Rows, 0);
        int cols = ds.getInt(Tag.Columns, 0);
        // タイル内の座標の多角形があるモザイクは、全タイルに当たるかを見る
        Mosaic.Tiles tiles = mask.allPolygons().stream().anyMatch(p -> p.mosaicTile() && p.appliesTo(sopUid))
                ? Mosaic.tiles(ds) : null;
        if (tiles != null) {
            for (int k = 0; k < tiles.count(); k++) {
                int tile = k;
                if (mask.allPolygons().stream().noneMatch(p -> p.mosaicTile() && p.appliesTo(sopUid)
                        && p.appliesToFrame(tile, mask.frames())
                        && !PolygonRasterizer.runsFor(p, tiles.width(), tiles.height(), 0).isEmpty())) {
                    return false;
                }
            }
            return true;
        }
        for (int f = 0; f < frames; f++) {
            int frame = f;
            if (mask.allPolygons().stream().noneMatch(p -> p.appliesTo(sopUid)
                    && p.appliesToFrame(frame, mask.frames())
                    && !PolygonRasterizer.runsFor(p, cols, rows, 0).isEmpty())) {
                return false;
            }
        }
        return true;
    }

    private static boolean isVideo(String ts) {
        return ts != null && ts.startsWith("1.2.840.10008.1.2.4.10");
    }

    private static boolean isJpeg(String ts) {
        return ts.matches("1\\.2\\.840\\.10008\\.1\\.2\\.4\\.(5\\d|6\\d|70|80|81)");
    }

    private static boolean isJpeg2000(String ts) {
        return ts.matches("1\\.2\\.840\\.10008\\.1\\.2\\.4\\.(9[0-3]|20[1-3])");
    }

    /** 画素の中の付帯情報を扱える転送構文（非圧縮・RLE は付帯情報の入る場所が無い）。 */
    private static boolean supportedSyntax(String ts) {
        return ts == null || PixelCodec.isUncompressed(ts) || UID.RLELossless.equals(ts)
                || UID.DeflatedExplicitVRLittleEndian.equals(ts) || UID.DeflatedImageFrameCompression.equals(ts)
                || isJpeg(ts) || isJpeg2000(ts);
    }

    public Session session(AnonymizeConfig cfg, String patientName, String patientId) {
        return new Session(cfg, patientName, patientId);
    }

    /** 1 回の書き出し。UID の付け替えと患者の番号を、全ファイルでそろえる。 */
    public final class Session {
        private final AnonymizeConfig cfg;
        private final String patientName;
        private final String firstPatientId;
        private final Map<String, String> uidMap = new HashMap<>();
        private final Map<String, String> patients = new HashMap<>();

        private Session(AnonymizeConfig cfg, String patientName, String patientId) {
            this.cfg = cfg;
            this.patientName = patientName;
            this.firstPatientId = patientId;
        }

        /** 元の UID → 付け替えた UID（出力していないものは null）。 */
        public String mappedUid(String original) {
            return original == null ? null : uidMap.get(original);
        }

        public Output process(Path src, Path workDir) throws IOException {
            try (DicomInputStream in = new DicomInputStream(src.toFile())) {
                in.setIncludeBulkData(IncludeBulkData.URI);
                in.readFileMetaInformation();
                Attributes ds = in.readDataset(-1, -1);
                String tsuid = in.getTransferSyntax();
                Verdict verdict = classify(ds, tsuid);
                if (!verdict.included()) {
                    return new Output(verdict, null, null);
                }
                boolean cleaned = false;
                String outTs = tsuid;
                if (verdict == Verdict.BURN) {
                    AnonymizeService.BurnOutcome b = service.burnInto(ds, tsuid,
                            masks.get(ds.getString(Tag.SeriesInstanceUID)), ds.getString(Tag.SOPInstanceUID),
                            cfg.getBurnDilatePx());
                    if (!b.fullyCleaned()) {
                        return new Output(Verdict.EXCLUDE_BURN, null, null);
                    }
                    cleaned = true;
                    if (b.decompressed()) {
                        outTs = UID.ExplicitVRLittleEndian;
                    }
                }
                if (isVideo(outTs)) {
                    cleanVideo(ds, src, outTs, workDir);
                } else if (outTs != null && (isJpeg(outTs) || isJpeg2000(outTs))) {
                    cleanFragments(ds, isJpeg(outTs));
                }
                String newId = anonymize(ds, cleaned);
                Path out = workDir.resolve(UUID.randomUUID() + ".dcm");
                try (OutputStream os = Files.newOutputStream(out)) {
                    AnonymizeService.writeDicom(ds, outTs, os);
                }
                return new Output(verdict, out, newId);
            }
        }

        /** 欠けた位置を埋める空白画像（画素は本体が作った一定値）のヘッダを匿名化する。 */
        public byte[] anonymizeBytes(byte[] part10) throws IOException {
            try (DicomInputStream in = new DicomInputStream(new ByteArrayInputStream(part10))) {
                in.setIncludeBulkData(IncludeBulkData.YES);
                in.readFileMetaInformation();
                Attributes ds = in.readDataset(-1, -1);
                String tsuid = in.getTransferSyntax();
                anonymize(ds, false);
                ByteArrayOutputStream bos = new ByteArrayOutputStream();
                AnonymizeService.writeDicom(ds, tsuid, bos);
                return bos.toByteArray();
            }
        }

        private String anonymize(Attributes ds, boolean cleaned) {
            String pid = ds.getString(Tag.PatientID, "");
            String key = pid.isEmpty() ? "\u0000" + ds.getString(Tag.PatientName, "") : pid;
            String newId = patients.computeIfAbsent(key, k -> numbered(firstPatientId, patients.size()));
            List<String> identifiers = MediaMetadataScrubber.identifiersOf(ds);
            engine.deidentify(ds, cfg, new DicomAnonymizerEngine.PatientMapping(newId, patientName), uidMap,
                    new DicomAnonymizerEngine.InstanceDeidFacts(cleaned));
            MediaMetadataScrubber.scrub(ds, identifiers);
            return newId;
        }
    }

    /** n 人目（0 始まり）の ID。末尾が数字なら桁をそろえて足す（ANON-0001 → ANON-0002）。 */
    static String numbered(String first, int n) {
        if (n == 0) {
            return first;
        }
        int i = first.length();
        while (i > 0 && first.charAt(i - 1) >= '0' && first.charAt(i - 1) <= '9' && first.length() - i < 9) {
            i--;
        }
        if (i == first.length()) {
            return first + "-" + String.format("%04d", n + 1);
        }
        long v = Long.parseLong(first.substring(i)) + n;
        return first.substring(0, i) + String.format("%0" + (first.length() - i) + "d", v);
    }

    /** フレームごとに中身を潰す。長さもフラグメントの区切りも変えない。 */
    private static void cleanFragments(Attributes ds, boolean jpeg) throws IOException {
        Object value = ds.getValue(Tag.PixelData);
        if (!(value instanceof Fragments frags)) {
            throw new IOException("圧縮画素の形ではありません");
        }
        List<byte[]> parts = new ArrayList<>();
        for (int i = 1; i < frags.size(); i++) {
            Object f = frags.get(i);
            parts.add(f instanceof byte[] a ? a.clone() : ((BulkData) f).toBytes(VR.OB, false));
        }
        int start = 0;
        for (int i = 1; i <= parts.size(); i++) {
            if (i < parts.size() && !startsFrame(parts.get(i), jpeg)) {
                continue;
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            for (int k = start; k < i; k++) {
                bos.write(parts.get(k));
            }
            byte[] frame = bos.toByteArray();
            if (jpeg) {
                MediaMetadataScrubber.blankJpegMetadata(frame);
            } else {
                MediaMetadataScrubber.blankJpeg2000Comments(frame);
            }
            int off = 0;
            for (int k = start; k < i; k++) {
                System.arraycopy(frame, off, parts.get(k), 0, parts.get(k).length);
                off += parts.get(k).length;
            }
            start = i;
        }
        Fragments out = ds.newFragments(Tag.PixelData, frags.vr(), parts.size() + 1);
        Object table = frags.get(0);
        out.add(table instanceof BulkData bd ? bd.toBytes(VR.OB, false) : table);
        parts.forEach(out::add);
    }

    private static boolean startsFrame(byte[] b, boolean jpeg) {
        return b.length > 1 && (b[0] & 0xFF) == 0xFF && (b[1] & 0xFF) == (jpeg ? 0xD8 : 0x4F);
    }

    private volatile Boolean ffmpegUsable;

    /** 動画を含むときだけ確かめる（1 回だけ）。 */
    private boolean ffmpegUsable() {
        Boolean known = ffmpegUsable;
        if (known == null) {
            known = probeFfmpeg();
            ffmpegUsable = known;
        }
        return known;
    }

    private boolean probeFfmpeg() {
        try {
            Process p = new ProcessBuilder(ffmpeg.resolve(), "-version").redirectErrorStream(true)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            return p.waitFor(10, TimeUnit.SECONDS) && p.exitValue() == 0;
        } catch (IOException e) {
            return false;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    /**
     * 動画の付帯情報（コンテナの題名・撮影日時、映像の利用者データ）と音声を落とす。映像は再圧縮しない。
     * 元が MP4 なら MP4、基本ストリームなら同じ基本ストリームで戻す。
     */
    private void cleanVideo(Attributes ds, Path src, String tsuid, Path workDir) throws IOException {
        Path raw = workDir.resolve(UUID.randomUUID() + ".video");
        Path out = workDir.resolve(UUID.randomUUID() + ".clean");
        try {
            VideoFragmentExtractor.extractTo(src, raw);
            byte[] head = new byte[8];
            try (var in = Files.newInputStream(raw)) {
                in.readNBytes(head, 0, 8);
            }
            boolean mp4 = head[4] == 'f' && head[5] == 't' && head[6] == 'y' && head[7] == 'p';
            boolean h264 = tsuid.matches(".*\\.10[2-6]");
            boolean hevc = tsuid.matches(".*\\.10[78]");
            String es = h264 ? "h264" : hevc ? "hevc" : "mpegvideo";
            List<String> cmd = new ArrayList<>(List.of(ffmpeg.resolve(), "-y", "-v", "error"));
            if (!mp4) {
                cmd.addAll(List.of("-f", es));
            }
            cmd.addAll(List.of("-i", raw.toString(), "-map", "0:v:0", "-an", "-sn", "-dn",
                    "-map_metadata", "-1", "-map_chapters", "-1", "-c:v", "copy",
                    "-bsf:v", "filter_units=remove_types=" + (h264 ? "6" : hevc ? "39|40" : "178"),
                    "-fflags", "+bitexact", "-flags:v", "+bitexact",
                    "-f", mp4 ? "mp4" : h264 ? "h264" : hevc ? "hevc" : "mpeg2video", out.toString()));
            Process p = new ProcessBuilder(cmd).redirectErrorStream(true)
                    .redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            try {
                if (!p.waitFor(FFMPEG_TIMEOUT_SEC, TimeUnit.SECONDS)) {
                    p.destroyForcibly();
                    throw new IOException("動画の変換が時間内に終わりません");
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                p.destroyForcibly();
                throw new IOException("動画の変換が中断されました", e);
            }
            if (p.exitValue() != 0 || !Files.exists(out) || Files.size(out) == 0) {
                throw new IOException("動画の付帯情報を消せませんでした（ffmpeg の終了コード " + p.exitValue() + "）");
            }
            Fragments frags = ds.newFragments(Tag.PixelData, VR.OB, 2);
            frags.add(new byte[0]);
            frags.add(Files.readAllBytes(out));
            ds.remove(Tag.ExtendedOffsetTable);
            ds.remove(Tag.ExtendedOffsetTableLengths);
        } finally {
            Files.deleteIfExists(raw);
            Files.deleteIfExists(out);
        }
    }
}
