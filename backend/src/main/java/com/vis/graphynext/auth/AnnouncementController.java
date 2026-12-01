/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.auth;

import com.vis.graphynext.config.AuthProperties;
import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.Arrays;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/**
 * 新バージョン公開時の更新通知を起動するエンドポイント。
 *
 * <p>呼び出し元は製品サイトの {@code auto-deploy.sh}（別リポジトリ vis-ionary-web）。
 * GitHub Releases の最新タグの変化を検知し、<b>サイトの再ビルド・再デプロイに成功した後で</b>
 * ここを叩く。順序が逆だと「新版のお知らせが届いたのにダウンロードページは旧版のまま」に
 * なるため、トリガーをサイト側に置いている。
 *
 * <p>ブラウザから叩かれる想定はないためCORSは設定せず、共有鍵（{@code Authorization: Bearer}）
 * のみで保護する。鍵は {@code /subscribe} 用とは別（登録者全員へ送れる権限のため）。
 */
@RestController
@ConditionalOnProperty(prefix = "graphy.auth", name = "enabled", havingValue = "true")
public class AnnouncementController {

    private static final Logger log = LoggerFactory.getLogger(AnnouncementController.class);

    /** バージョン文字列。メール件名とDBに入るため、想定外の文字は受け取らない。 */
    private static final Pattern VERSION_PATTERN = Pattern.compile("^[0-9A-Za-z.\\-+]{1,64}$");

    /** 注意書きの上限（文字）。 */
    private static final int NOTE_MAX_LENGTH = 2000;

    /** 注意書きに改行・タブ以外の制御文字を通さない。 */
    private static final Pattern NOTE_FORBIDDEN = Pattern.compile("[\\p{Cntrl}&&[^\r\n\t]]");

    private final AuthProperties properties;
    private final AnnouncementService announcementService;

    /**
     * 配信は分単位で時間がかかるためリクエストスレッドでは走らせない。
     * 単一スレッドにしてあるのは、GRAPHY と GRAPHY-Next を同時にリリースした場合でも
     * 配信が並行せず、SMTP の送信レートが設定値の2倍にならないようにするため。
     */
    private final ExecutorService deliveryExecutor =
            Executors.newSingleThreadExecutor(runnable -> {
                Thread thread = new Thread(runnable, "announcement-delivery");
                thread.setDaemon(true);
                return thread;
            });

    public AnnouncementController(AuthProperties properties, AnnouncementService announcementService) {
        this.properties = properties;
        this.announcementService = announcementService;
    }

    @PreDestroy
    void shutdown() {
        deliveryExecutor.shutdown();
    }

    /**
     * 送る前の件数の確認。何も送らず、配信の記録も作らない。アドレスは返さない。
     *
     * <p>呼び出し元は、この応答が返ることで「除外に対応したサーバーである」ことも確かめる。
     * 古いサーバーは {@code /admin/announce} の知らないパラメータを無視して全員へ送るため。
     */
    @PostMapping("/admin/announce/preview")
    public ResponseEntity<Map<String, Object>> preview(
            @RequestParam String product,
            @RequestParam String version,
            @RequestParam(required = false) String excludeEmails,
            HttpServletRequest request) {

        if (!isAuthorized(request)) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        Optional<SubscriptionProduct> target = SubscriptionProduct.fromToken(product);
        if (target.isEmpty()) {
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "unknown product: " + product));
        }
        String normalizedVersion = version.startsWith("v") ? version.substring(1) : version;
        if (!VERSION_PATTERN.matcher(normalizedVersion).matches()) {
            return ResponseEntity.unprocessableEntity().body(Map.of("error", "invalid version"));
        }
        AnnouncementService.Plan plan = announcementService.plan(target.get(), parseAddresses(excludeEmails));
        return ResponseEntity.ok(Map.of(
                "matched", plan.matched(),
                "excluded", plan.excluded(),
                "send", plan.recipients().size(),
                "alreadySent", announcementService.alreadySent(target.get(), normalizedVersion),
                "groupPost", announcementService.postsToGroup()));
    }

    @PostMapping("/admin/announce")
    public ResponseEntity<Map<String, String>> announce(
            @RequestParam String product,
            @RequestParam String version,
            @RequestParam(required = false) String releaseUrl,
            @RequestParam(required = false) String guideUrl,
            @RequestParam(required = false) String excludeEmails,
            @RequestParam(required = false) String note,
            @RequestParam(required = false) Integer expectedRecipients,
            HttpServletRequest request) {

        if (!isAuthorized(request)) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }

        Optional<SubscriptionProduct> target = SubscriptionProduct.fromToken(product);
        if (target.isEmpty()) {
            // ここは parse() の「分からなければ全製品」とは逆に、厳密に弾く。
            // 打ち間違いで全登録者へ送ってしまう方が、送れずに気づく方より遥かに危険。
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "unknown product: " + product));
        }
        String normalizedVersion = version.startsWith("v") ? version.substring(1) : version;
        if (!VERSION_PATTERN.matcher(normalizedVersion).matches()) {
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "invalid version"));
        }
        if (releaseUrl != null && !releaseUrl.isBlank() && !releaseUrl.startsWith("https://")) {
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "releaseUrl must be https"));
        }
        if (guideUrl != null && !guideUrl.isBlank() && !guideUrl.startsWith("https://")) {
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "guideUrl must be https"));
        }

        if (note != null && (note.length() > NOTE_MAX_LENGTH || NOTE_FORBIDDEN.matcher(note).find())) {
            return ResponseEntity.unprocessableEntity()
                    .body(Map.of("error", "invalid note"));
        }

        SubscriptionProduct subscriptionProduct = target.get();
        // 宛先はここで 1 回だけ決め、照合した一覧をそのまま送る（照合の後に登録が増えても数が変わらない）。
        AnnouncementService.Plan plan =
                announcementService.plan(subscriptionProduct, parseAddresses(excludeEmails));
        // 件数の照合は配信権の確保より前に行う（断ったときに「送信済み」を残さない）。
        if (expectedRecipients != null && expectedRecipients != plan.recipients().size()) {
            return ResponseEntity.status(HttpStatus.CONFLICT)
                    .body(Map.of("error", "recipient count mismatch: " + plan.recipients().size()));
        }
        AnnouncementService.Acceptance acceptance =
                announcementService.claim(subscriptionProduct, normalizedVersion);
        if (acceptance == AnnouncementService.Acceptance.ALREADY_SENT) {
            log.info("更新通知: {} {} は配信済みのため何もしません", product, normalizedVersion);
            return ResponseEntity.ok(Map.of("status", "already_sent"));
        }

        deliveryExecutor.submit(() -> {
            try {
                announcementService.deliver(subscriptionProduct, normalizedVersion, releaseUrl, guideUrl,
                        plan.recipients(), note);
            } catch (RuntimeException e) {
                // 配信スレッドで握り潰すと、記録が「開始したまま」で残り原因が追えなくなる。
                log.error("更新通知: {} {} の配信中に失敗しました", product, normalizedVersion, e);
            }
        });

        return ResponseEntity.accepted().body(Map.of("status", "accepted"));
    }

    /** 改行区切りのアドレス一覧。 */
    private static Set<String> parseAddresses(String lines) {
        if (lines == null) {
            return Set.of();
        }
        return Arrays.stream(lines.split("\\R"))
                .map(String::strip)
                .filter(line -> !line.isEmpty())
                .collect(Collectors.toSet());
    }

    private boolean isAuthorized(HttpServletRequest request) {
        String configured = properties.getAnnounceApiKey();
        if (configured == null || configured.isBlank()) {
            // 鍵が未設定の環境では、誰でも一斉配信できてしまわないよう常に拒否する。
            log.warn("更新通知: announce-api-key が未設定のため拒否しました");
            return false;
        }
        String auth = request.getHeader(HttpHeaders.AUTHORIZATION);
        return auth != null && auth.equals("Bearer " + configured);
    }
}
