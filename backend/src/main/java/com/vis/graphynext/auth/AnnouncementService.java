/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.auth;

import com.vis.graphynext.config.AuthProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Service;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.stream.Collectors;

/**
 * 新バージョン公開時に、その製品を購読している登録者へお知らせメールを送る。
 *
 * <p>呼び出し元は {@link AnnouncementController}（{@code POST /admin/announce}）で、さらにその先は
 * 製品サイトの {@code auto-deploy.sh}（GitHub Releases の変化を検知して叩く）。cron 起点である以上、
 * 同じリリースについて何度も呼ばれうるため、<b>送信前に</b>
 * {@link AnnouncementDeliveryRepository#claim} で排他してから送る。
 *
 * <p>送信は mailer サイドカー経由の1通ずつ。SMTP の送信上限に配慮して
 * {@code graphy.auth.announce-rate-per-minute} で間隔を空ける。件数が増えると時間がかかるため、
 * HTTP リクエストの中では走らせない（{@link AnnouncementController} が別スレッドで起動する）。
 */
@Service
@ConditionalOnProperty(prefix = "graphy.auth", name = "enabled", havingValue = "true")
public class AnnouncementService {

    private static final Logger log = LoggerFactory.getLogger(AnnouncementService.class);

    private final AuthProperties properties;
    private final MailerClient mailerClient;
    private final MailingListSubscriberRepository subscriberRepository;
    private final AnnouncementDeliveryRepository deliveryRepository;

    public AnnouncementService(AuthProperties properties, MailerClient mailerClient,
            MailingListSubscriberRepository subscriberRepository,
            AnnouncementDeliveryRepository deliveryRepository) {
        this.properties = properties;
        this.mailerClient = mailerClient;
        this.subscriberRepository = subscriberRepository;
        this.deliveryRepository = deliveryRepository;
    }

    /** 配信の受付結果。 */
    public enum Acceptance {
        /** 受け付けた（別スレッドで配信を開始する）。 */
        ACCEPTED,
        /** この製品・バージョンの配信は既に行われている（何もしない）。 */
        ALREADY_SENT
    }

    /**
     * 配信権を確保する。実際の送信は {@link #deliver} を別スレッドで呼ぶこと。
     * 確保と送信を分けているのは、二重送信の排他だけは同期的に済ませたいため
     * （呼び出し元に ALREADY_SENT を即答できる）。
     */
    public Acceptance claim(SubscriptionProduct product, String version) {
        return deliveryRepository.claim(product, version) ? Acceptance.ACCEPTED : Acceptance.ALREADY_SENT;
    }

    /**
     * 送る相手の内訳。件数の確認（preview）と実際の送信で同じものを使う。
     *
     * @param matched    製品を購読している（配信停止していない）登録者の数
     * @param recipients そのうち除外一覧に無い、実際に送る相手
     */
    public record Plan(int matched, List<MailingListSubscriber> recipients) {
        public int excluded() {
            return matched - recipients.size();
        }
    }

    /**
     * 除外一覧（Google Group のメンバーなど）を引いた宛先を決める。比較は前後の空白を除き、
     * 大文字小文字を区別しない。除外一覧は保存せず、ログにも出さない。
     */
    public Plan plan(SubscriptionProduct product, Set<String> excludeEmails) {
        Set<String> excluded = excludeEmails.stream()
                .map(AnnouncementService::normalizeAddress)
                .collect(Collectors.toSet());
        List<MailingListSubscriber> all = subscriberRepository.findActiveByProduct(product);
        return new Plan(all.size(), all.stream()
                .filter(s -> !excluded.contains(normalizeAddress(s.getEmail())))
                .toList());
    }

    private static String normalizeAddress(String address) {
        return address.strip().toLowerCase(Locale.ROOT);
    }

    /** この製品・バージョンの配信が記録されているか。 */
    public boolean alreadySent(SubscriptionProduct product, String version) {
        return deliveryRepository.find(product, version).isPresent();
    }

    /** 購読者とは別に Google Group へ投稿する設定になっているか。 */
    public boolean postsToGroup() {
        String group = properties.getAnnounceGroupAddress();
        return group != null && !group.isBlank();
    }

    /** 除外・注意書きなしで送る。 */
    public void deliver(SubscriptionProduct product, String version, String releaseUrl, String guideUrl) {
        deliver(product, version, releaseUrl, guideUrl, plan(product, Set.of()).recipients(), null);
    }

    /**
     * 実際に送る。{@link #claim} が {@link Acceptance#ACCEPTED} を返した後にのみ呼ぶ。
     *
     * @param releaseUrl リリースノートのURL（GitHub Releases）。null なら本文から省く
     * @param guideUrl   操作ガイド（PDF）のURL。null なら本文から省く
     * @param recipients {@link #plan} で決めた宛先。件数を照合した一覧をそのまま渡す
     * @param note       本文の冒頭に入れる注意書き。null・空なら入れない
     */
    public void deliver(SubscriptionProduct product, String version, String releaseUrl, String guideUrl,
            List<MailingListSubscriber> recipients, String note) {
        String group = properties.getAnnounceGroupAddress();
        boolean postToGroup = postsToGroup();
        if (recipients.isEmpty() && !postToGroup) {
            // 宛先0件で履歴を残すと「送信済み」と区別できず、登録者が増えてからの再送ができない。
            deliveryRepository.release(product, version);
            log.info("更新通知: {} {} は宛先0件のため送信しませんでした", product.token(), version);
            return;
        }

        long intervalMillis = intervalMillis();
        String subject = subject(product, version);
        int failed = 0;

        if (postToGroup) {
            // Group は個人の購読ではないので配信停止リンクを付けない（解除は Group 側で行う）。
            if (!mailerClient.send(group, subject, body(product, version, releaseUrl, guideUrl, note, null), null).success()) {
                failed++;
                log.warn("更新通知: Google Group への投稿に失敗しました");
            }
        }

        log.info("更新通知: {} {} を {} 件へ送信開始（{} 通/分）",
                product.token(), version, recipients.size(), properties.getAnnounceRatePerMinute());

        for (int i = 0; i < recipients.size(); i++) {
            MailingListSubscriber recipient = recipients.get(i);
            String unsubscribeUrl = unsubscribeUrl(recipient.getEmail());
            String body = body(product, version, releaseUrl, guideUrl, note, unsubscribeUrl);

            if (!mailerClient.send(recipient.getEmail(), subject, body, unsubscribeUrl).success()) {
                failed++;
                // 個別の失敗で全体を止めない。1件のアドレス不備で残り全員に届かない方が損失が大きい。
                log.warn("更新通知: 送信に失敗しました（{} 件目/{} 件）", i + 1, recipients.size());
            }

            if (intervalMillis > 0 && i < recipients.size() - 1) {
                try {
                    Thread.sleep(intervalMillis);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    log.warn("更新通知: 中断されました（{} / {} 件送信済み）", i + 1, recipients.size());
                    break;
                }
            }
        }

        int total = recipients.size() + (postToGroup ? 1 : 0);
        deliveryRepository.complete(product, version, total, failed);
        log.info("更新通知: {} {} の送信完了（{} 件中 {} 件失敗）",
                product.token(), version, total, failed);
    }

    private long intervalMillis() {
        int perMinute = properties.getAnnounceRatePerMinute();
        return perMinute <= 0 ? 0 : 60_000L / perMinute;
    }

    private String unsubscribeUrl(String email) {
        return properties.getPublicBaseUrl() + "/unsubscribe?email="
                + URLEncoder.encode(email, StandardCharsets.UTF_8);
    }

    private static String subject(SubscriptionProduct product, String version) {
        return "[" + displayName(product) + "] v" + version + " を公開しました";
    }

    private String body(SubscriptionProduct product, String version, String releaseUrl, String guideUrl,
            String note, String unsubscribeUrl) {
        StringBuilder sb = new StringBuilder();
        sb.append(displayName(product)).append(" の新しいバージョン v").append(version)
                .append(" を公開しました。\n\n");
        if (note != null && !note.isBlank()) {
            sb.append(note.strip()).append("\n\n");
        }
        sb.append("ダウンロード:\n").append(downloadUrl(product)).append("\n\n");
        if (releaseUrl != null && !releaseUrl.isBlank()) {
            sb.append("変更点:\n").append(releaseUrl).append("\n\n");
        }
        if (guideUrl != null && !guideUrl.isBlank()) {
            sb.append("操作ガイド（PDF）:\n").append(guideUrl).append("\n\n");
        }
        if (unsubscribeUrl != null) {
            sb.append("――――――\n");
            sb.append("このメールは、更新のお知らせを希望されたアドレスにお送りしています。\n");
            sb.append("配信停止:\n").append(unsubscribeUrl).append("\n");
        }
        return sb.toString();
    }

    private String downloadUrl(SubscriptionProduct product) {
        String base = properties.getSiteBaseUrl();
        return switch (product) {
            case GRAPHY -> base + "/classic/download";
            case GRAPHY_NEXT -> base + "/next/download";
        };
    }

    private static String displayName(SubscriptionProduct product) {
        return switch (product) {
            case GRAPHY -> "GRAPHY";
            case GRAPHY_NEXT -> "GRAPHY-Next";
        };
    }
}
