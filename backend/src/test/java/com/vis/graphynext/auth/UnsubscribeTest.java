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

import java.time.Instant;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** 配信停止は、本人のメールにだけ届く署名がなければ成立しない。 */
class UnsubscribeTest {

    private static final String EMAIL = "a+tag@example.com";

    private SubscriberDatabase database;
    private MailingListSubscriberRepository subscribers;
    private MailerClient mailer;
    private SessionTokenService tokens;
    private AuthController controller;

    @BeforeEach
    void setUp() {
        AuthProperties properties = new AuthProperties();
        properties.setSubscriberDbUrl("jdbc:h2:mem:unsub-" + System.nanoTime() + ";DB_CLOSE_DELAY=-1");
        properties.setSessionSecret("test-secret");
        properties.setPublicBaseUrl("https://demo.example.com");
        database = new SubscriberDatabase(properties);
        subscribers = new MailingListSubscriberRepository(database);
        subscribers.save(new MailingListSubscriber(EMAIL, Instant.now(), null,
                java.util.EnumSet.of(SubscriptionProduct.GRAPHY_NEXT)));
        mailer = mock(MailerClient.class);
        when(mailer.send(anyString(), anyString(), anyString())).thenReturn(new MailerClient.SendResult(true));
        tokens = new SessionTokenService(properties);
        controller = new AuthController(properties, mailer, null, tokens, subscribers);
    }

    @AfterEach
    void tearDown() {
        database.close();
    }

    private boolean unsubscribed() {
        return subscribers.findByEmail(EMAIL).orElseThrow().isUnsubscribed();
    }

    private String signatureOf(String email) {
        String url = tokens.unsubscribeUrl(email);
        return url.substring(url.indexOf("&t=") + 3);
    }

    @Test
    void validSignature_unsubscribes() {
        controller.unsubscribeConfirm(EMAIL, signatureOf(EMAIL));
        assertTrue(unsubscribed());
    }

    @Test
    void missingOrWrongSignature_doesNotUnsubscribe() {
        String good = signatureOf(EMAIL);
        for (String bad : new String[] { null, "", good.substring(1) + "0", signatureOf("other@example.com"), "é" }) {
            controller.unsubscribeConfirm(EMAIL, bad);
            assertFalse(unsubscribed(), "signature=" + bad);
        }
    }

    @Test
    void unsignedRequest_mailsSignedLinkOnceToTheSubscriber() {
        controller.unsubscribeConfirm(EMAIL, null);
        controller.unsubscribeConfirm(EMAIL, null);

        ArgumentCaptor<String> body = ArgumentCaptor.forClass(String.class);
        verify(mailer, timeout(2000)).send(eq(EMAIL), anyString(), body.capture());
        assertTrue(body.getValue().contains(tokens.unsubscribeUrl(EMAIL)));
        verify(mailer, after(300).times(1)).send(anyString(), anyString(), anyString());
    }

    @Test
    void unsignedRequest_forUnknownAddress_sendsNothingAndLooksTheSame() {
        String unknown = controller.unsubscribeConfirm("nobody@example.com", null).getBody();
        verify(mailer, after(300).never()).send(anyString(), anyString(), anyString());
        assertTrue(unknown.equals(controller.unsubscribeConfirm(EMAIL, null).getBody()));
    }

    @Test
    void page_carriesSignatureOnlyWhenValid() {
        assertTrue(controller.unsubscribePage(EMAIL, signatureOf(EMAIL)).getBody().contains("name=\"t\""));
        assertFalse(controller.unsubscribePage(EMAIL, "x").getBody().contains("name=\"t\""));
        assertFalse(unsubscribed());
    }
}
