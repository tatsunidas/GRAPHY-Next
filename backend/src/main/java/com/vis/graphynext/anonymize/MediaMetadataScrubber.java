/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/**
 * 媒体に入れるデータの追加の消去。{@link DicomAnonymizerEngine}（PS3.15 の Basic プロファイル）の後に通す。
 *
 * <p>プロファイルの表に無い属性はエンジンが残すため、受け取る人へ渡す媒体では次も消す:
 * 患者の属性すべて、日付と時刻、患者名以外の人名、オーバーレイ・曲線・アイコン画像、
 * キー画像の一覧（KO）の文章、元の ID・氏名などを含む文字列、圧縮画素の中の付帯情報（EXIF・コメント）。
 */
final class MediaMetadataScrubber {

    private static final Set<String> CONTENT_KEPT = Set.of("IMAGE", "COMPOSITE", "CONTAINER", "WAVEFORM");

    private MediaMetadataScrubber() {
    }

    /** 元の値のうち、出力のどの文字列にも残してはいけないもの。匿名化の前に集める。 */
    static List<String> identifiersOf(Attributes ds) {
        List<String> out = new ArrayList<>();
        String name = ds.getString(Tag.PatientName, "");
        add(out, name, 3);
        for (String part : name.split("[\\^=]")) {
            add(out, part, 3);
        }
        add(out, ds.getString(Tag.PatientID, ""), 4);
        add(out, ds.getString(Tag.AccessionNumber, ""), 4);
        add(out, ds.getString(Tag.InstitutionName, ""), 4);
        for (int tag : new int[] {Tag.PatientBirthDate, Tag.StudyDate, Tag.SeriesDate, Tag.AcquisitionDate,
                Tag.ContentDate}) {
            add(out, ds.getString(tag, ""), 8);
        }
        return out;
    }

    private static void add(List<String> out, String value, int minLength) {
        String v = value == null ? "" : value.strip().toLowerCase(Locale.ROOT);
        if (v.length() >= minLength && !out.contains(v)) {
            out.add(v);
        }
    }

    static void scrub(Attributes ds, List<String> identifiers) {
        for (int tag : ds.tags()) {
            int group = tag >>> 16;
            int element = tag & 0xFFFF;
            if (element == 0) {
                ds.remove(tag); // グループ長（中身を消すと合わなくなる）
                continue;
            }
            // 患者モジュールは名前と ID だけ、臨床試験の識別は匿名化の申告（0012,006x）だけを残す。
            // 0x50xx=曲線、0x60xx=オーバーレイ（画素とは別に描かれた文字が入りうる）。
            boolean patient = group == 0x0010 && tag != Tag.PatientName && tag != Tag.PatientID
                    && tag != Tag.PatientBirthDate && tag != Tag.PatientSex;
            boolean trial = group == 0x0012 && (element < 0x0062 || element > 0x0064);
            if (patient || trial || (group & 0xFF00) == 0x5000 || (group & 0xFF00) == 0x6000
                    || tag == Tag.IconImageSequence) {
                ds.remove(tag);
                continue;
            }
            VR vr = ds.getVR(tag);
            if (vr == null) {
                continue;
            }
            if (vr == VR.SQ) {
                Sequence sq = ds.getSequence(tag);
                if (sq == null) {
                    continue;
                }
                if (tag == Tag.ContentSequence) {
                    // 文章・人名・日時の項目は落とし、画像への参照だけを残す
                    sq.removeIf(item -> !CONTENT_KEPT.contains(item.getString(Tag.ValueType, "")));
                }
                for (Attributes item : sq) {
                    scrub(item, identifiers);
                }
                continue;
            }
            if (tag == Tag.PatientName || tag == Tag.PatientID) {
                continue; // 匿名化後の値
            }
            switch (vr) {
                case DA, DT, TM, AS -> ds.setNull(tag, vr);
                case PN -> ds.setNull(tag, vr);
                case AE, CS, LO, LT, SH, ST, UC, UR, UT -> {
                    if (containsAny(ds.getStrings(tag), identifiers)) {
                        ds.setNull(tag, vr);
                    }
                }
                default -> {
                    // 数値・UID・バイナリはそのまま（UID はエンジンが付け替え済み）
                }
            }
        }
    }

    private static boolean containsAny(String[] values, List<String> identifiers) {
        if (values == null) {
            return false;
        }
        for (String v : values) {
            if (v == null) {
                continue;
            }
            String low = v.toLowerCase(Locale.ROOT);
            for (String id : identifiers) {
                if (low.contains(id)) {
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * JPEG・JPEG-LS の 1 フレーム分の APP と COM の中身を 0 で潰す（長さは変えない＝オフセット表はそのまま使える）。
     * 復号に要る JFIF（APP0）・Adobe（APP14）・ICC（APP2）・HP の色変換（APP8 "mrfx"）は残す。EOI より後も 0 にする。
     */
    static void blankJpegMetadata(byte[] b) throws IOException {
        if (b.length < 4 || (b[0] & 0xFF) != 0xFF || (b[1] & 0xFF) != 0xD8) {
            throw new IOException("JPEG の形ではありません");
        }
        int i = 2;
        while (i + 1 < b.length) {
            if ((b[i] & 0xFF) != 0xFF) {
                throw new IOException("JPEG のマーカーを読めません");
            }
            int m = b[i + 1] & 0xFF;
            if (m == 0xFF) {
                i++;
                continue;
            }
            if (m == 0xD9) { // EOI
                java.util.Arrays.fill(b, i + 2, b.length, (byte) 0);
                return;
            }
            if (m == 0x01 || (m >= 0xD0 && m <= 0xD8)) {
                i += 2;
                continue;
            }
            int end = segmentEnd(b, i);
            boolean app = m >= 0xE1 && m <= 0xEF && m != 0xEE
                    && !(m == 0xE2 && startsWith(b, i + 4, "ICC_PROFILE"))
                    && !(m == 0xE8 && startsWith(b, i + 4, "mrfx"));
            if (app || m == 0xFE || (m == 0xE0 && !startsWith(b, i + 4, "JFIF"))) {
                java.util.Arrays.fill(b, i + 4, end, (byte) 0);
            }
            i = end;
            if (m == 0xDA) { // SOS の後は符号データ。次のマーカー（0xC0 以上。RST を除く）まで進む
                while (i + 1 < b.length) {
                    int n = b[i + 1] & 0xFF;
                    if ((b[i] & 0xFF) == 0xFF && n >= 0xC0 && n != 0xFF && !(n >= 0xD0 && n <= 0xD7)) {
                        break;
                    }
                    i++;
                }
            }
        }
    }

    /** JPEG 2000（コードストリーム）の 1 フレーム分の COM の中身を潰す。JP2 の箱の形は扱わない（例外）。 */
    static void blankJpeg2000Comments(byte[] b) throws IOException {
        if (b.length < 4 || (b[0] & 0xFF) != 0xFF || (b[1] & 0xFF) != 0x4F) {
            throw new IOException("JPEG 2000 のコードストリームではありません");
        }
        int i = 2;
        int tileEnd = -1;
        while (i + 1 < b.length) {
            if ((b[i] & 0xFF) != 0xFF) {
                throw new IOException("JPEG 2000 のマーカーを読めません");
            }
            int m = b[i + 1] & 0xFF;
            if (m == 0xD9) { // EOC
                java.util.Arrays.fill(b, i + 2, b.length, (byte) 0);
                return;
            }
            if (m == 0x93) { // SOD: タイルの符号データを飛ばす
                if (tileEnd <= i || tileEnd > b.length) {
                    return; // Psot=0（最後のタイルが末尾まで）
                }
                i = tileEnd;
                continue;
            }
            int end = segmentEnd(b, i);
            if (m == 0x90) { // SOT
                if (i + 10 > b.length) {
                    throw new IOException("JPEG 2000 の SOT が切れています");
                }
                long psot = ((b[i + 6] & 0xFFL) << 24) | ((b[i + 7] & 0xFFL) << 16) | ((b[i + 8] & 0xFFL) << 8)
                        | (b[i + 9] & 0xFFL);
                tileEnd = psot == 0 ? -1 : (int) Math.min(b.length, i + psot);
            } else if (m == 0x64 && end >= i + 6) { // COM: Rcom（2 バイト）の後が本文
                java.util.Arrays.fill(b, i + 6, end, (byte) ' ');
            }
            i = end;
        }
    }

    private static int segmentEnd(byte[] b, int markerAt) throws IOException {
        if (markerAt + 4 > b.length) {
            throw new IOException("マーカーの長さが切れています");
        }
        int len = ((b[markerAt + 2] & 0xFF) << 8) | (b[markerAt + 3] & 0xFF);
        int end = markerAt + 2 + len;
        if (len < 2 || end > b.length) {
            throw new IOException("マーカーの長さが不正です");
        }
        return end;
    }

    private static boolean startsWith(byte[] b, int off, String s) {
        if (off + s.length() > b.length) {
            return false;
        }
        for (int i = 0; i < s.length(); i++) {
            if (b[off + i] != (byte) s.charAt(i)) {
                return false;
            }
        }
        return true;
    }
}
