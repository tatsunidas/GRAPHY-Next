/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;

/** 登録した推論サーバーへの HTTP。リダイレクトは追わない（画像や鍵が別の宛先へ出ないように）。応答は上限つき。 */
final class InferenceHttp {

    private static final HttpClient CLIENT = HttpClient.newBuilder()
            .followRedirects(HttpClient.Redirect.NEVER)
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(10))
            .build();

    record Response(int status, String contentType, String meta, byte[] body) {
    }

    private InferenceHttp() {
    }

    static HttpRequest.Builder request(InferenceServerRegistry.Entry server, String path, Duration timeout) {
        HttpRequest.Builder b = HttpRequest.newBuilder(URI.create(server.base() + path)).timeout(timeout);
        if (server.token() != null) {
            b.header("Authorization", "Bearer " + server.token());
        }
        return b;
    }

    /** 送って受ける。2xx 以外は理由つきで断る。 */
    static Response send(HttpRequest.Builder req, int maxBytes) {
        try {
            HttpResponse<InputStream> r = CLIENT.send(req.build(), HttpResponse.BodyHandlers.ofInputStream());
            try (InputStream in = r.body()) {
                int status = r.statusCode();
                if (status < 200 || status >= 300) {
                    throw new InferenceException(switch (status) {
                        case 401, 403 -> "server-unauthorized";
                        case 410 -> "session-expired";
                        case 503 -> "server-busy";
                        case 413 -> "too-large";
                        default -> "server-error";
                    }, "HTTP " + status);
                }
                byte[] body = in.readNBytes(maxBytes + 1);
                if (body.length > maxBytes) {
                    throw new InferenceException("too-large", "response");
                }
                return new Response(status, r.headers().firstValue("content-type").orElse(""),
                        r.headers().firstValue("x-meta").orElse(null), body);
            }
        } catch (IOException e) {
            throw new InferenceException("server-unreachable", e.getClass().getSimpleName());
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new InferenceException("server-unreachable", "interrupted");
        }
    }
}
