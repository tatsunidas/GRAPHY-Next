/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.sr;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * SR の数値計測（NUM）で使う**計測種別 → 概念コード・既定単位**の表（host API の H16）。
 *
 * <h3>なぜ表を 1 か所に置くか</h3>
 *
 * <p>計測種別が増えるたびに {@code switch} が 3 か所（検証・コード・単位）に散ると、
 * 「検証は通るがコードが無い」種別が生まれる。表を単一の出所にして、
 * <b>表に無い種別は受け付けない</b>（＝黙って落とさない）で通す。
 *
 * <h3>🔴 確認できない標準コードを書かない</h3>
 *
 * <p>標準コードは <b>PS3.16 の CID の表を取得して、コード値・意味を確かめたものだけ</b>を使う
 * （2026e の CID 3488・7464・7470・7471）。長径・短径は実務で広く使われている SRT の
 * {@code G-A185 / G-A186}（dcmjs / OHIF と同じ）のまま書く。同じ概念の SCT コード
 * （{@code 103339001 / 103340004}、CID 7470）は読むときだけ受ける（受け側が SCT を受けるかは未確認）。
 * 一方、<b>吸収線量・時間積分放射能・有効半減期・質量・BED / EQD2 などに対応する標準コードは
 * 確認できていない</b>。ここで「それらしい標準コード」を書くと、受け側は標準コードとして解釈するので、
 * <b>誤った標準コードは、標準コードが無いことより有害</b>である
 * （{@code MeasurementReportService} の冒頭に書いた方針と同じ）。
 *
 * <p>そこで確認できないものは <b>私用コーディングスキーム {@value #PRIVATE_SCHEME}</b> で書く。
 * 私用であることが designator から明白なので、受け側が標準コードと取り違えることはない。
 * DICOM の要求どおり {@code CodingSchemeIdentificationSequence} も併せて書く
 * （{@link MeasurementReportService} が、私用コードを 1 つでも使ったときだけ付ける）。
 *
 * <p>⚠ <b>書き方を変えると、既存の SR と新しい SR でコードが変わる。</b>過去に書いた SR は読めなくしない
 * （{@link #typeOf} が旧コードも同じ量として受ける）。変えたときは {@code fw/} の計測 SR の設計書に書き残す。
 *
 * <h3>単位</h3>
 *
 * <p>単位は <b>UCUM</b>（{@code mm} / {@code mL} / {@code Gy} / {@code Bq.s} / {@code h} / {@code g}）。
 * 呼び出し側が単位を明示したらそれを優先する（換算はしない＝値と単位を食い違わせない）。
 */
final class SrMeasurementConcepts {

    private SrMeasurementConcepts() {}

    /** 私用コーディングスキームの designator（DICOM の規則で "99" 始まり）。 */
    static final String PRIVATE_SCHEME = "99GRAPHY";

    /**
     * 私用コーディングスキームの UID。
     *
     * <p>登録済みの OID を持たないので、UUID から導出した {@code 2.25.…}（DICOM PS3.5 B.2 が
     * 認めている採番）を<b>1 度だけ生成して固定</b>してある。値を変えると、過去に出した SR と
     * 同じ私用コードが別スキームに見えるので<b>変更しないこと</b>。
     */
    static final String PRIVATE_SCHEME_UID = "2.25.53431882557562859552419770557916361725";

    static final String PRIVATE_SCHEME_NAME = "GRAPHY-Next private measurement concepts";

    /**
     * 計測種別 1 つ。
     *
     * @param codeValue   CodeValue (0008,0100)
     * @param scheme      CodingSchemeDesignator (0008,0102)
     * @param meaning     CodeMeaning (0008,0104)
     * @param defaultUnit 呼び出し側が単位を指定しなかったときの UCUM 単位。null なら単位は必須
     *                    （値の単位がモダリティで変わる種別。HU と SUV を取り違えて書かない）
     * @param signed      負の値を受け付けるか（平均 CT 値は脂肪などで負になる）
     * @param nameRequired 量の名前（{@code Measurement.name}）が必須か。割合・比・スコアのような
     *                    汎用の種別は、名前が無いと何の値か分からない
     */
    record Concept(String codeValue, String scheme, String meaning, String defaultUnit, boolean signed,
            boolean nameRequired) {
        Concept(String codeValue, String scheme, String meaning, String defaultUnit) {
            this(codeValue, scheme, meaning, defaultUnit, false, false);
        }

        Concept(String codeValue, String scheme, String meaning, String defaultUnit, boolean signed) {
            this(codeValue, scheme, meaning, defaultUnit, signed, false);
        }

        boolean isPrivate() {
            return PRIVATE_SCHEME.equals(scheme);
        }
    }

    private static final Map<String, Concept> TABLE = new LinkedHashMap<>();

    private static void put(String type, Concept c) {
        TABLE.put(type, c);
    }

    static {
        // --- 実務で広く使われている SRT。受け側がこの値で長径・短径を判別している ---
        put("longAxis", new Concept("G-A185", "SRT", "Long Axis", "mm"));
        put("shortAxis", new Concept("G-A186", "SRT", "Short Axis", "mm"));

        // --- 標準コード（PS3.16 2026e の CID の表で確かめた SCT。2026-12-27）---
        // CID 3488 Min/Max/Mean と CID 7464 の Standard Deviation。値の単位はモダリティで変わるので単位は必須。
        put("meanValue", new Concept("373098007", "SCT", "Mean", null, true));
        put("stdDev", new Concept("386136009", "SCT", "Standard Deviation", null));
        put("minValue", new Concept("255605001", "SCT", "Minimum", null, true));
        put("maxValue", new Concept("56851009", "SCT", "Maximum", null, true));
        // CID 7471 Area Measurement・CID 7470 Linear Measurement。
        put("area", new Concept("42798000", "SCT", "Area", "cm2"));
        put("perimeter", new Concept("131191004", "SCT", "Perimeter", "mm"));
        put("diameter", new Concept("81827009", "SCT", "Diameter", "mm"));

        // --- 標準コードを確認できていないもの（私用スキームで明示的に私用として書く）---
        put("volume", new Concept("VOLUME", PRIVATE_SCHEME, "Volume", "mL"));
        put("mass", new Concept("MASS", PRIVATE_SCHEME, "Mass", "g"));
        put("absorbedDose", new Concept("ABSORBED_DOSE", PRIVATE_SCHEME, "Absorbed Dose", "Gy"));
        put("timeIntegratedActivity",
                new Concept("TIA", PRIVATE_SCHEME, "Time Integrated Activity", "Bq.s"));
        put("effectiveHalfLife", new Concept("T_EFF", PRIVATE_SCHEME, "Effective Half-Life", "h"));
        put("bed", new Concept("BED", PRIVATE_SCHEME, "Biologically Effective Dose", "Gy"));
        put("eqd2", new Concept("EQD2", PRIVATE_SCHEME, "Equivalent Dose in 2 Gy Fractions", "Gy"));

        // --- 汎用の種別（CA-CORE-008）。量ごとの種別（EF・ECV・Agatston…）は表に並べない ---
        // どの量かは Measurement.name（NUM の修飾）で書く。割合・比・スコアは名前が無いと意味が決まらないので必須。
        // 標準コードは確認していないので、ここも私用スキームで書く（誤った標準コードのほうが有害）。
        put("percent", new Concept("PERCENT", PRIVATE_SCHEME, "Percent", "%", true, true));
        put("ratio", new Concept("RATIO", PRIVATE_SCHEME, "Ratio", "1", false, true));
        put("score", new Concept("SCORE", PRIVATE_SCHEME, "Score", "{score}", false, true));
        // 符号付き距離（基準面の下側など）があるので負も受ける。
        put("distance", new Concept("DISTANCE", PRIVATE_SCHEME, "Distance", "mm", true));
        put("angle", new Concept("ANGLE", PRIVATE_SCHEME, "Angle", "deg"));
    }

    /** 量の名前（NUM の修飾 TEXT）の概念名コード。 */
    static final String QUANTITY_NAME_CODE = "QUANTITY_NAME";
    static final String QUANTITY_NAME_MEANING = "Quantity Name";

    /**
     * 過去に書いた SR で使っていたコード → 計測種別。<b>書くことはしない</b>が、読むときは今のコードと
     * 同じ量として受ける（既に書いた SR を読めなくしない）。
     *
     * <p>1 行目〜5 行目は、標準コードへ移す前の私用スキームの表。最後の 2 行は CID 7470 の SCT
     * （長径・短径。書き出しは SRT のまま）。
     */
    private static final List<String[]> READ_ALIASES = List.of(
            new String[] {PRIVATE_SCHEME, "AREA", "area"},
            new String[] {PRIVATE_SCHEME, "MEAN_VALUE", "meanValue"},
            new String[] {PRIVATE_SCHEME, "STD_DEV", "stdDev"},
            new String[] {PRIVATE_SCHEME, "PERIMETER", "perimeter"},
            new String[] {PRIVATE_SCHEME, "DIAMETER", "diameter"},
            new String[] {"SCT", "103339001", "longAxis"},
            new String[] {"SCT", "103340004", "shortAxis"});

    /** コード（コード値・スキーム）から計測種別を引く。今のコードも旧コードも受ける。表に無ければ null。 */
    static String typeOf(String codeValue, String scheme) {
        if (codeValue == null || scheme == null) {
            return null;
        }
        for (Map.Entry<String, Concept> e : TABLE.entrySet()) {
            Concept c = e.getValue();
            if (c.codeValue().equals(codeValue) && c.scheme().equals(scheme)) {
                return e.getKey();
            }
        }
        for (String[] a : READ_ALIASES) {
            if (a[1].equals(codeValue) && a[0].equals(scheme)) {
                return a[2];
            }
        }
        return null;
    }

    /** 表に無ければ null（＝呼び出し側が拒否する）。 */
    static Concept of(String type) {
        return type == null ? null : TABLE.get(type);
    }

    /** 受け付ける種別の一覧（エラーメッセージ用）。 */
    static String supportedTypes() {
        return String.join(", ", TABLE.keySet());
    }
}
