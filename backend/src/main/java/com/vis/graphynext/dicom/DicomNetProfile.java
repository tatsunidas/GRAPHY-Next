/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import org.dcm4che3.net.ApplicationEntity;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.Connection;
import org.dcm4che3.net.pdu.AAssociateRJ;
import org.dcm4che3.net.pdu.AAssociateRQ;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * 相手先（リモート AE）ごとの通信パラメータ。null の項目は既定のまま（従来どおり）。
 *
 * @param connectTimeoutMs  TCP 接続を待つ時間（ミリ秒）
 * @param responseTimeoutMs DIMSE の応答を待つ時間（ミリ秒）。送信・疎通確認のとき効く
 * @param maxPduLength      送受信する P-DATA-TF PDU の最大長（バイト）
 * @param retries           接続に失敗したときの再試行の回数（相手が AE タイトルや認可で拒否した場合は再試行しない）
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
@JsonIgnoreProperties(ignoreUnknown = true)
public record DicomNetProfile(Integer connectTimeoutMs, Integer responseTimeoutMs, Integer maxPduLength,
                              Integer retries) {

    public static final DicomNetProfile DEFAULT = new DicomNetProfile(null, null, null, null);

    /** 設定できる範囲。相手の機器に負荷をかけすぎない上限を置く。 */
    public static final int MIN_TIMEOUT_MS = 1_000;
    public static final int MAX_CONNECT_TIMEOUT_MS = 120_000;
    public static final int MAX_RESPONSE_TIMEOUT_MS = 600_000;
    public static final int MIN_PDU = 4_096;
    public static final int MAX_PDU = 1_048_576;
    public static final int MAX_RETRIES = 5;

    private static final long RETRY_WAIT_MS = 1_000;

    public static DicomNetProfile orDefault(DicomNetProfile p) {
        return p == null ? DEFAULT : p;
    }

    /** 範囲外の項目名。無ければ空。 */
    public List<String> problems() {
        List<String> out = new ArrayList<>();
        if (connectTimeoutMs != null && (connectTimeoutMs < MIN_TIMEOUT_MS || connectTimeoutMs > MAX_CONNECT_TIMEOUT_MS)) {
            out.add("connectTimeoutMs");
        }
        if (responseTimeoutMs != null
                && (responseTimeoutMs < MIN_TIMEOUT_MS || responseTimeoutMs > MAX_RESPONSE_TIMEOUT_MS)) {
            out.add("responseTimeoutMs");
        }
        if (maxPduLength != null && (maxPduLength < MIN_PDU || maxPduLength > MAX_PDU)) {
            out.add("maxPduLength");
        }
        if (retries != null && (retries < 0 || retries > MAX_RETRIES)) {
            out.add("retries");
        }
        return out;
    }

    public int connectTimeoutOr(int fallback) {
        return connectTimeoutMs == null ? fallback : connectTimeoutMs;
    }

    public int retriesOrNone() {
        return retries == null ? 0 : Math.max(0, Math.min(MAX_RETRIES, retries));
    }

    /** 指定のある項目だけ、自局側の接続（local）へ反映する。範囲外の値は黙って丸めず、既定のままにする。 */
    public void apply(Connection local) {
        if (responseTimeoutMs != null && !problems().contains("responseTimeoutMs")) {
            // 関連の確立（A-ASSOCIATE-AC）と DIMSE の応答の、どちらの待ちにも同じ時間を使う。
            // 相手が TCP だけ受けて黙っている場合に、いつまでも待たないため。
            local.setAcceptTimeout(responseTimeoutMs);
            local.setResponseTimeout(responseTimeoutMs);
        }
        if (maxPduLength != null && !problems().contains("maxPduLength")) {
            local.setReceivePDULength(maxPduLength);
            local.setSendPDULength(maxPduLength);
        }
    }

    /**
     * 関連（アソシエーション）を結ぶ。接続に失敗したら、指定の回数だけ待って再試行する。
     * 相手が拒否した（AE タイトル違い・認可）ときは、何度やっても同じなので再試行しない。
     */
    public Association connect(ApplicationEntity ae, Connection local, Connection remote, AAssociateRQ rq)
            throws Exception {
        int max = retriesOrNone();
        for (int attempt = 0; ; attempt++) {
            try {
                return ae.connect(local, remote, rq);
            } catch (AAssociateRJ rj) {
                throw rj;
            } catch (IOException e) {
                if (attempt >= max) {
                    throw e;
                }
                Thread.sleep(RETRY_WAIT_MS);
            }
        }
    }
}
