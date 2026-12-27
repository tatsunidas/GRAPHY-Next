/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.util.Locale;
import java.util.Set;

/**
 * このアプリが作る DICOM（SR・SEG・派生画像・RT など）の「機器の名乗り」を 1 か所で決める。
 *
 * <p>Manufacturer = {@value #MANUFACTURER}、ManufacturerModelName = {@value #MODEL}、
 * SoftwareVersions = アプリの版（{@code graphy.version}）。以前は書き手ごとに
 * {@code GRAPHY-Next}・{@code Visionary Imaging Services}・{@code Visionary Imaging Services, Inc.} などまちまちで、
 * 版は書かれていなかった。
 *
 * <p>元の画像を作った装置の名乗りは引き継がない（派生物を作った機器はこのアプリ）。
 * プラグインが作ったものは、従来どおり ContributingEquipmentSequence に別に書く。
 *
 * <p>DeviceSerialNumber は書かない。ただし Enhanced General Equipment を使う IOD（SEG・Parametric Map）では
 * DeviceSerialNumber が Type 1（空にできない）ので、機器を特定しない固定値 {@value #ENHANCED_SERIAL} を書く。
 *
 * <p>版は Spring が起動時に {@link Config} 経由で入れる。書き手の多くがテストで直接 {@code new} されるため、
 * 各書き手に注入せず静的に持つ（既定は {@code dev}）。
 */
public final class EquipmentIdentity {

    public static final String MANUFACTURER = "Visionary Imaging Services, Inc.";
    public static final String MODEL = "GRAPHY-Next";
    /** Enhanced General Equipment の IOD で DeviceSerialNumber を空にできないときだけ書く、機器を特定しない値。 */
    public static final String ENHANCED_SERIAL = "GRAPHY-NEXT";

    private static final int LO_MAX = 64;

    /** 過去の版が Manufacturer に書いた綴り（読む側が「自社が作ったもの」と判定するための表）。比較は大文字小文字・前後の空白を無視。 */
    private static final Set<String> OWN_MANUFACTURERS = Set.of(
            "visionary imaging services, inc.",
            "visionary imaging services",
            "graphy-next",
            "graphy-next plugin");

    private static volatile String softwareVersion = "dev";

    private EquipmentIdentity() {
    }

    /** 名乗り（Manufacturer・ManufacturerModelName・SoftwareVersions）を書く。DeviceSerialNumber は消す。 */
    public static void apply(Attributes a) {
        apply(a, false);
    }

    /**
     * 名乗りを書く。
     *
     * @param enhanced Enhanced General Equipment を使う IOD（SEG・Parametric Map）なら true。
     *                 DeviceSerialNumber（Type 1）に固定値を書く。
     */
    public static void apply(Attributes a, boolean enhanced) {
        a.setString(Tag.Manufacturer, VR.LO, MANUFACTURER);
        a.setString(Tag.ManufacturerModelName, VR.LO, MODEL);
        a.setString(Tag.SoftwareVersions, VR.LO, clip(softwareVersion));
        if (enhanced) {
            a.setString(Tag.DeviceSerialNumber, VR.LO, ENHANCED_SERIAL);
        } else {
            a.remove(Tag.DeviceSerialNumber);
        }
    }

    /** 書いた Manufacturer の綴りが、このアプリ（過去の版を含む）のものか。 */
    public static boolean isOwnManufacturer(String manufacturer) {
        return manufacturer != null && OWN_MANUFACTURERS.contains(manufacturer.trim().toLowerCase(Locale.ROOT));
    }

    /** 版を入れる（起動時に 1 回。テストでは既定の {@code dev} のまま）。 */
    static void setSoftwareVersion(String version) {
        softwareVersion = version == null || version.isBlank() ? "dev" : version.trim();
    }

    public static String softwareVersion() {
        return clip(softwareVersion);
    }

    private static String clip(String s) {
        return s.length() <= LO_MAX ? s : s.substring(0, LO_MAX);
    }

    /** 起動時に {@code graphy.version} を取り込む。 */
    @Component
    static class Config {
        Config(@Value("${graphy.version:dev}") String version) {
            setSoftwareVersion(version);
        }
    }
}
