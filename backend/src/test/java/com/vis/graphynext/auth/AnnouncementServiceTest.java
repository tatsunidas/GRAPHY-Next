/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.auth;

import com.vis.graphynext.config.AuthProperties;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.EnumSet;
import java.util.List;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * 更新通知の配信。cron（auto-deploy.sh）起点で何度でも呼ばれうる前提のため、
 * 「二度送らない」「送るべきでない相手に送らない」を中心に検証する。
 */
class AnnouncementServiceTest {

    private SubscriberDatabase database;
    private MailingListSubscriberRepository subscribers;
    private AnnouncementDeliveryRepository deliveries;
    private MailerClient mailer;
    private AuthProperties properties;
    private AnnouncementService service;

    @BeforeEach
    void setUp() {
        properties = new AuthProperties();
        properties.setSubscriberDbUrl(
                "jdbc:h2:mem:announce-" + System.nanoTime() + ";DB_CLOSE_DELAY=-1");
        properties.setSessionSecret("test-secret");
        properties.setPublicBaseUrl("https://demo.example.com");
        properties.setSiteBaseUrl("https://site.example.com");
        // テストを待たせないため間隔なし。実環境では既定の30通/分を使う。
        properties.setAnnounceRatePerMinute(0);

        database = new SubscriberDatabase(properties);
        subscribers = new MailingListSubscriberRepository(database);
        deliveries = new AnnouncementDeliveryRepository(database);
        mailer = mock(MailerClient.class);
        when(mailer.send(anyString(), anyString(), anyString(), any()))
                .thenReturn(new MailerClient.SendResult(true));

        service = new AnnouncementService(properties, mailer, subscribers, deliveries, new SessionTokenService(properties));
    }

    @AfterEach
    void tearDown() {
        database.close();
    }

    @Test
    void claim_succeedsOnceThenReportsAlreadySent() {
        assertEquals(AnnouncementService.Acceptance.ACCEPTED,
                service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8"));
        assertEquals(AnnouncementService.Acceptance.ALREADY_SENT,
                service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8"),
                "同じリリースの通知は二度受け付けないこと");
        // 別バージョン・別製品は独立していること。
        assertEquals(AnnouncementService.Acceptance.ACCEPTED,
                service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.9"));
        assertEquals(AnnouncementService.Acceptance.ACCEPTED,
                service.claim(SubscriptionProduct.GRAPHY, "0.0.21"));
    }

    @Test
    void deliver_sendsOnlyToSubscribersOfThatProduct() {
        subscribers.save(new MailingListSubscriber("next@example.com",
                EnumSet.of(SubscriptionProduct.GRAPHY_NEXT)));
        subscribers.save(new MailingListSubscriber("classic@example.com",
                EnumSet.of(SubscriptionProduct.GRAPHY)));
        subscribers.save(new MailingListSubscriber("both@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.1.8", "https://example.com/releases/v0.1.8", null);

        assertEquals(List.of("both@example.com", "next@example.com"), sentRecipients());
        verify(mailer, never()).send(eq("classic@example.com"), anyString(), anyString(), any());
    }

    @Test
    void deliver_skipsUnsubscribed() {
        MailingListSubscriber stopped =
                new MailingListSubscriber("stopped@example.com", SubscriptionProduct.all());
        stopped.unsubscribe();
        subscribers.save(stopped);
        subscribers.save(new MailingListSubscriber("active@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY, "0.0.21");
        service.deliver(SubscriptionProduct.GRAPHY, "0.0.21", null, null);

        assertEquals(List.of("active@example.com"), sentRecipients());
    }

    /** 本文とヘッダの配信停止URLが、その宛先本人のものになっていること。 */
    @Test
    void deliver_includesPerRecipientUnsubscribeLink() {
        subscribers.save(new MailingListSubscriber("a+tag@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.1.8", null, null);

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<String> listUnsubscribe = ArgumentCaptor.forClass(String.class);
        verify(mailer).send(eq("a+tag@example.com"), anyString(), body.capture(),
                listUnsubscribe.capture());

        String expected = new SessionTokenService(properties).unsubscribeUrl("a+tag@example.com");
        assertTrue(expected.startsWith("https://demo.example.com/unsubscribe?email=a%2Btag%40example.com&t="));
        assertEquals(expected, listUnsubscribe.getValue());
        assertTrue(body.getValue().contains(expected), "本文にも配信停止リンクがあること");
        assertTrue(body.getValue().contains("https://site.example.com/next/download"),
                "ダウンロード導線が製品に対応していること");
    }

    /**
     * 宛先0件で「送信済み」として記録してしまうと、登録者が増えた後に送り直せなくなる。
     * 確保を取り消して、次回の呼び出しが通るようにしていることの確認。
     */
    @Test
    void deliver_withNoRecipients_releasesTheClaimSoItCanBeRetried() {
        assertEquals(AnnouncementService.Acceptance.ACCEPTED,
                service.claim(SubscriptionProduct.GRAPHY, "0.0.21"));
        service.deliver(SubscriptionProduct.GRAPHY, "0.0.21", null, null);

        assertTrue(deliveries.find(SubscriptionProduct.GRAPHY, "0.0.21").isEmpty());
        assertEquals(AnnouncementService.Acceptance.ACCEPTED,
                service.claim(SubscriptionProduct.GRAPHY, "0.0.21"));
    }

    /** 1件の失敗で残り全員への配信が止まらないこと。 */
    @Test
    void deliver_continuesAfterAFailedSendAndRecordsTheCount() {
        subscribers.save(new MailingListSubscriber("ok1@example.com", SubscriptionProduct.all()));
        subscribers.save(new MailingListSubscriber("bad@example.com", SubscriptionProduct.all()));
        subscribers.save(new MailingListSubscriber("ok2@example.com", SubscriptionProduct.all()));
        when(mailer.send(eq("bad@example.com"), anyString(), anyString(), any()))
                .thenReturn(new MailerClient.SendResult(false));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.1.8", null, null);

        assertEquals(3, sentRecipients().size(), "失敗した宛先の後も送信を続けること");

        AnnouncementDelivery record =
                deliveries.find(SubscriptionProduct.GRAPHY_NEXT, "0.1.8").orElseThrow();
        assertEquals(3, record.recipientCount());
        assertEquals(1, record.failedCount());
        assertFalse(record.finishedAt() == null, "完了時刻が記録されること");
    }

    /** Group 宛は購読者とは別に 1 通だけ、個人用の配信停止リンク無しで送ること。 */
    @Test
    void deliver_postsOnceToGroupWithoutUnsubscribeLink() {
        properties.setAnnounceGroupAddress("users@groups.example.com");
        subscribers.save(new MailingListSubscriber("next@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.1.8");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.1.8", "https://example.com/releases/v0.1.8", null);

        assertEquals(List.of("next@example.com", "users@groups.example.com"), sentRecipients());
        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(mailer).send(eq("users@groups.example.com"), anyString(), body.capture(), eq(null));
        assertFalse(body.getValue().contains("/unsubscribe"));
        assertTrue(body.getValue().contains("https://example.com/releases/v0.1.8"));
        assertEquals(2, deliveries.find(SubscriptionProduct.GRAPHY_NEXT, "0.1.8").orElseThrow().recipientCount());
    }

    /** 購読者0件でも Group に投稿したなら送信済みとして残し、次回 Group へ二重投稿しないこと。 */
    @Test
    void deliver_withOnlyGroup_keepsTheClaim() {
        properties.setAnnounceGroupAddress("users@groups.example.com");

        service.claim(SubscriptionProduct.GRAPHY, "0.0.21");
        service.deliver(SubscriptionProduct.GRAPHY, "0.0.21", null, null);

        assertEquals(List.of("users@groups.example.com"), sentRecipients());
        assertEquals(AnnouncementService.Acceptance.ALREADY_SENT,
                service.claim(SubscriptionProduct.GRAPHY, "0.0.21"));
    }

    @Test
    void deliver_includesGuideLinkWhenGiven() {
        properties.setAnnounceGroupAddress("users@groups.example.com");
        subscribers.save(new MailingListSubscriber("next@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.3.5");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.3.5", null, "https://example.com/v0.3.5.pdf");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(mailer, org.mockito.Mockito.times(2)).send(anyString(), anyString(), body.capture(), any());
        body.getAllValues().forEach(b -> assertTrue(b.contains("操作ガイド（PDF）:\nhttps://example.com/v0.3.5.pdf"),
                "購読者・Group の両方にガイドのリンクが載ること"));
    }

    /** 除外一覧にある登録者へは送らない。比較は大文字小文字と前後の空白を無視する。 */
    @Test
    void plan_excludesListedAddressesIgnoringCaseAndSpaces() {
        subscribers.save(new MailingListSubscriber("Member@Example.com", SubscriptionProduct.all()));
        subscribers.save(new MailingListSubscriber("outsider@example.com", SubscriptionProduct.all()));

        AnnouncementService.Plan plan = service.plan(SubscriptionProduct.GRAPHY_NEXT,
                java.util.Set.of("  member@example.COM ", "not-a-subscriber@example.com"));

        assertEquals(2, plan.matched());
        assertEquals(1, plan.excluded(), "登録者でないアドレスは除外数に数えない");
        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.7.0");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.7.0", null, null, plan.recipients(), null);
        assertEquals(List.of("outsider@example.com"), sentRecipients());
        assertEquals(1, deliveries.find(SubscriptionProduct.GRAPHY_NEXT, "0.7.0").orElseThrow().recipientCount());
    }

    /** 注意書きは版の公開の行のすぐ後、ダウンロードの前に入る。 */
    @Test
    void deliver_putsTheNoteBeforeTheDownloadLink() {
        subscribers.save(new MailingListSubscriber("next@example.com", SubscriptionProduct.all()));

        service.claim(SubscriptionProduct.GRAPHY_NEXT, "0.7.0");
        service.deliver(SubscriptionProduct.GRAPHY_NEXT, "0.7.0", null, null,
                service.plan(SubscriptionProduct.GRAPHY_NEXT, java.util.Set.of()).recipients(),
                "【重要】更新してください。\n");

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(mailer).send(eq("next@example.com"), anyString(), body.capture(), any());
        assertTrue(body.getValue().contains("を公開しました。\n\n【重要】更新してください。\n\nダウンロード:\n"),
                body.getValue());
    }

    private List<String> sentRecipients() {
        ArgumentCaptor<String> to = ArgumentCaptor.forClass(String.class);
        verify(mailer, org.mockito.Mockito.atLeast(0))
                .send(to.capture(), anyString(), anyString(), any());
        return to.getAllValues().stream().sorted().collect(Collectors.toList());
    }
}
