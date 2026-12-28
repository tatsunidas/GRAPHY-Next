/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * 結果を計算したアルゴリズム（AI のモデルなど）の来歴。入力の画像は、各書き手が参照として別に書く。
 *
 * @param type          生成方法。{@code AUTOMATIC}（計算だけ）か {@code SEMIAUTOMATIC}（利用者の手が入る）
 * @param name          モデル（アルゴリズム）の名前
 * @param version       モデルの版
 * @param weightsSha256 重みの SHA-256（16 進 64 文字。省略可）
 * @param environment   実行環境（省略可）。例 {@code local GPU, torch 2.5}
 */
public record AiAlgorithm(String type, String name, String version, String weightsSha256, String environment) {

    private static final Pattern SHA256 = Pattern.compile("[0-9a-fA-F]{64}");

    public AiAlgorithm {
        if (!"AUTOMATIC".equals(type) && !"SEMIAUTOMATIC".equals(type)) {
            throw new IllegalArgumentException("algorithm.type は AUTOMATIC か SEMIAUTOMATIC です: " + type);
        }
        name = required(name, "algorithm.name");
        version = required(version, "algorithm.version");
        if (weightsSha256 != null && !weightsSha256.isBlank() && !SHA256.matcher(weightsSha256).matches()) {
            throw new IllegalArgumentException("algorithm.weightsSha256 は 16 進 64 文字です");
        }
        if (environment != null && environment.length() > 512) {
            throw new IllegalArgumentException("algorithm.environment は 512 文字までです");
        }
    }

    private static String required(String s, String field) {
        String v = s == null ? "" : s.trim();
        // LO の上限と、値の区切りの "\" を守る。黙って切らない（版やモデル名が別のものに読める）
        if (v.isEmpty() || v.length() > 64 || v.indexOf('\\') >= 0) {
            throw new IllegalArgumentException(field + " は 1〜64 文字で、\\ は使えません");
        }
        return v;
    }

    /** 重みのハッシュと実行環境。どちらも無ければ null。 */
    public String parameters() {
        List<String> p = new ArrayList<>();
        if (weightsSha256 != null && !weightsSha256.isBlank()) {
            p.add("weightsSha256=" + weightsSha256.toLowerCase(java.util.Locale.ROOT));
        }
        if (environment != null && !environment.isBlank()) {
            p.add("environment=" + environment.trim());
        }
        return p.isEmpty() ? null : String.join("; ", p);
    }

    /** Algorithm Identification Macro（PS3.3 Table 10-19）の 1 項目。系統は 123110 "Artificial Intelligence"（CID 7162）。 */
    public Attributes identificationItem() {
        Attributes item = new Attributes(4);
        Attributes family = new Attributes(3);
        family.setString(Tag.CodeValue, VR.SH, "123110");
        family.setString(Tag.CodingSchemeDesignator, VR.SH, "DCM");
        family.setString(Tag.CodeMeaning, VR.LO, "Artificial Intelligence");
        item.newSequence(Tag.AlgorithmFamilyCodeSequence, 1).add(family);
        item.setString(Tag.AlgorithmName, VR.LO, name);
        item.setString(Tag.AlgorithmVersion, VR.LO, version);
        if (parameters() != null) {
            item.setString(Tag.AlgorithmParameters, VR.LT, parameters());
        }
        return item;
    }

    /** 派生画像のように専用の場所が無い IOD で、ContributingEquipmentSequence に足す 1 項目。 */
    public Attributes equipmentItem() {
        Attributes eq = new Attributes(5);
        Attributes purpose = new Attributes(3);
        purpose.setString(Tag.CodeValue, VR.SH, "109102");
        purpose.setString(Tag.CodingSchemeDesignator, VR.SH, "DCM");
        purpose.setString(Tag.CodeMeaning, VR.LO, "Processing Equipment");
        eq.newSequence(Tag.PurposeOfReferenceCodeSequence, 1).add(purpose);
        eq.setString(Tag.Manufacturer, VR.LO, "AI algorithm");
        eq.setString(Tag.ManufacturerModelName, VR.LO, name);
        eq.setString(Tag.SoftwareVersions, VR.LO, version);
        String detail = "AI algorithm (" + type + ")" + (parameters() == null ? "" : "; " + parameters());
        eq.setString(Tag.ContributionDescription, VR.ST, detail);
        return eq;
    }
}
