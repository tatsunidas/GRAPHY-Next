/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import jakarta.json.Json;
import jakarta.json.stream.JsonParser;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.json.JSONReader;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/**
 * DICOMweb の宛先（STOW-RS）へ、保管庫の Part-10 ファイルを送る。宛先の URL と認証トークンは呼び出しごとに受け取り、
 * <b>保存もログ出力もしない</b>（トークンは {@code Authorization} ヘッダにだけ載せる）。
 *
 * <p>応答の区分: 200 は全件保存、202 は一部（応答の Failed SOP Sequence と警告）、409 は全件失敗、401/403 は認証・認可の失敗、
 * それ以外の 4xx/5xx はその束の失敗。失敗は SOP Instance UID と理由コードで返す。
 */
public final class StowRsSender {

    /** 1 回の要求に載せる最大のファイル数・バイト数（メモリを抑える）。 */
    static final int BATCH_FILES = 50;
    static final long BATCH_BYTES = 32L * 1024 * 1024;

    /** 結果。{@code failures} は SOP ごとの失敗（理由つき）、{@code messages} はそれ以外の説明。 */
    public record Result(int total, int stored, int warnings, int failed, List<String> failures, List<String> messages) {
    }

    /** 宛先の入力が不正（URL の形・平文の外部通信など）。 */
    public static final class InvalidTargetException extends IllegalArgumentException {
        public InvalidTargetException(String message) {
            super(message);
        }
    }

    private final HttpClient http;

    public StowRsSender() {
        this(HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build());
    }

    StowRsSender(HttpClient http) {
        this.http = http;
    }

    /**
     * 宛先 URL を検査して、{@code .../studies} の形に正規化する。https を要し（自局の loopback だけ http を許す）、
     * ユーザー情報（user:pass@）・クエリ・フラグメントは拒否する（秘密が URL に載るのを防ぐ）。
     */
    public static URI endpoint(String url) {
        if (url == null || url.isBlank()) {
            throw new InvalidTargetException("宛先の URL がありません");
        }
        URI u;
        try {
            u = URI.create(url.trim());
        } catch (IllegalArgumentException e) {
            throw new InvalidTargetException("宛先の URL の形が不正です");
        }
        String scheme = u.getScheme() == null ? "" : u.getScheme().toLowerCase();
        String host = u.getHost();
        if (host == null || (!scheme.equals("https") && !scheme.equals("http"))) {
            throw new InvalidTargetException("宛先は http(s)://ホスト/... の形で指定してください");
        }
        if (u.getRawUserInfo() != null) {
            throw new InvalidTargetException("URL にユーザー名・パスワードを含められません（トークンは専用の欄に入力してください）");
        }
        if (u.getRawQuery() != null || u.getRawFragment() != null) {
            throw new InvalidTargetException("URL に ? や # を含められません（トークンを URL に載せないでください）");
        }
        boolean loopback = host.equals("localhost") || host.equals("127.0.0.1") || host.equals("[::1]") || host.equals("::1");
        if (scheme.equals("http") && !loopback) {
            throw new InvalidTargetException("平文の http は、この PC 内の宛先（localhost）にだけ使えます。https を指定してください");
        }
        String path = u.getRawPath() == null ? "" : u.getRawPath().replaceAll("/+$", "");
        if (!path.endsWith("/studies")) {
            path = path + "/studies";
        }
        return URI.create(scheme + "://" + u.getRawAuthority() + path);
    }

    /** ファイルを束ねて送る。{@code token} は空なら認証ヘッダを付けない。 */
    public Result send(List<Path> files, String url, String token) {
        URI target = endpoint(url);
        List<String> failures = new ArrayList<>();
        List<String> messages = new ArrayList<>();
        int stored = 0;
        int warnings = 0;
        int failed = 0;
        List<byte[]> batch = new ArrayList<>();
        long bytes = 0;
        List<Path> pending = new ArrayList<>();
        for (Path f : files) {
            byte[] data;
            try {
                data = Files.readAllBytes(f);
            } catch (IOException e) {
                failed++;
                messages.add("ファイルを読めません: " + f.getFileName());
                continue;
            }
            batch.add(data);
            pending.add(f);
            bytes += data.length;
            if (batch.size() >= BATCH_FILES || bytes >= BATCH_BYTES) {
                int[] c = post(target, token, batch, failures, messages);
                stored += c[0]; warnings += c[1]; failed += c[2];
                batch = new ArrayList<>();
                pending = new ArrayList<>();
                bytes = 0;
            }
        }
        if (!batch.isEmpty()) {
            int[] c = post(target, token, batch, failures, messages);
            stored += c[0]; warnings += c[1]; failed += c[2];
        }
        return new Result(files.size(), stored, warnings, failed, List.copyOf(failures), List.copyOf(messages));
    }

    /** 1 束を送り、{保存, 警告つき, 失敗} の件数を返す。 */
    private int[] post(URI target, String token, List<byte[]> parts, List<String> failures, List<String> messages) {
        String boundary = "graphyStow" + Long.toHexString(System.nanoTime());
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : parts) {
            out.writeBytes(("--" + boundary + "\r\nContent-Type: application/dicom\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            out.writeBytes(part);
            out.writeBytes("\r\n".getBytes(StandardCharsets.US_ASCII));
        }
        out.writeBytes(("--" + boundary + "--").getBytes(StandardCharsets.US_ASCII));
        HttpRequest.Builder rq = HttpRequest.newBuilder(target)
                .timeout(Duration.ofSeconds(120))
                .header("Content-Type", "multipart/related; type=\"application/dicom\"; boundary=" + boundary)
                .header("Accept", "application/dicom+json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(out.toByteArray()));
        if (token != null && !token.isBlank()) {
            rq.header("Authorization", "Bearer " + token.trim());
        }
        HttpResponse<byte[]> resp;
        try {
            resp = http.send(rq.build(), HttpResponse.BodyHandlers.ofByteArray());
        } catch (IOException e) {
            messages.add("宛先に接続できません（" + target.getHost() + "）: " + e.getClass().getSimpleName());
            return new int[]{0, 0, parts.size()};
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            messages.add("送信が中断されました");
            return new int[]{0, 0, parts.size()};
        }
        int code = resp.statusCode();
        if (code == 401 || code == 403) {
            messages.add("認証・認可に失敗しました（HTTP " + code + "）。トークンと宛先の権限を確かめてください");
            return new int[]{0, 0, parts.size()};
        }
        if (code != 200 && code != 202 && code != 409) {
            messages.add("宛先がエラーを返しました（HTTP " + code + "）");
            return new int[]{0, 0, parts.size()};
        }
        List<String> fails = new ArrayList<>();
        int warn = parseResponse(resp.body(), fails);
        failures.addAll(fails);
        int failed = code == 409 && fails.isEmpty() ? parts.size() : Math.min(fails.size(), parts.size());
        if (code == 202 && fails.isEmpty() && warn == 0) {
            messages.add("宛先が一部のみ受理しました（HTTP 202）が、失敗の内訳が応答にありません");
        }
        return new int[]{parts.size() - failed, warn, failed};
    }

    /** 応答（DICOM JSON）の Failed SOP Sequence を {@code failures} へ「SOP: 理由 xxxx」で足し、警告つき件数を返す。 */
    static int parseResponse(byte[] json, List<String> failures) {
        if (json == null || json.length == 0) {
            return 0;
        }
        String text = new String(json, StandardCharsets.UTF_8).trim();
        byte[] arr = text.startsWith("[") ? json : ("[" + text + "]").getBytes(StandardCharsets.UTF_8);
        List<Attributes> ds = new ArrayList<>();
        try (JsonParser p = Json.createParser(new ByteArrayInputStream(arr))) {
            new JSONReader(p).readDatasets((fmi, d) -> ds.add(d));
        } catch (RuntimeException e) {
            return 0;
        }
        int warn = 0;
        for (Attributes a : ds) {
            Sequence failed = a.getSequence(Tag.FailedSOPSequence);
            if (failed != null) {
                for (Attributes f : failed) {
                    failures.add(f.getString(Tag.ReferencedSOPInstanceUID, "?") + ": 理由 "
                            + Integer.toHexString(f.getInt(Tag.FailureReason, 0)));
                }
            }
            Sequence ok = a.getSequence(Tag.ReferencedSOPSequence);
            if (ok != null) {
                for (Attributes r : ok) {
                    if (r.contains(Tag.WarningReason)) {
                        warn++;
                    }
                }
            }
        }
        return warn;
    }
}
