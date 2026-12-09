/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.auth;

import com.vis.graphynext.config.AuthProperties;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.after;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** {@code /admin/announce} と件数の確認。「送るつもりのない相手に送らない」を中心に見る。 */
class AnnouncementControllerTest {

    private SubscriberDatabase database;
    private AnnouncementDeliveryRepository deliveries;
    private MailerClient mailer;
    private AnnouncementController controller;
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        AuthProperties properties = new AuthProperties();
        properties.setSubscriberDbUrl(
                "jdbc:h2:mem:announce-web-" + System.nanoTime() + ";DB_CLOSE_DELAY=-1");
        properties.setSessionSecret("test-secret");
        properties.setPublicBaseUrl("https://demo.example.com");
        properties.setSiteBaseUrl("https://site.example.com");
        properties.setAnnounceRatePerMinute(0);
        properties.setAnnounceApiKey("test-key");

        database = new SubscriberDatabase(properties);
        MailingListSubscriberRepository subscribers = new MailingListSubscriberRepository(database);
        subscribers.save(new MailingListSubscriber("member@example.com", SubscriptionProduct.all()));
        subscribers.save(new MailingListSubscriber("outsider@example.com", SubscriptionProduct.all()));
        deliveries = new AnnouncementDeliveryRepository(database);
        mailer = mock(MailerClient.class);
        when(mailer.send(anyString(), anyString(), anyString(), any()))
                .thenReturn(new MailerClient.SendResult(true));

        controller = new AnnouncementController(properties,
                new AnnouncementService(properties, mailer, subscribers, deliveries, new SessionTokenService(properties)));
        mvc = MockMvcBuilders.standaloneSetup(controller).build();
    }

    @AfterEach
    void tearDown() {
        controller.shutdown();
        database.close();
    }

    private static MockHttpServletRequestBuilder request(String path) {
        return post(path).header("Authorization", "Bearer test-key")
                .param("product", "graphy-next").param("version", "0.7.0");
    }

    @Test
    void preview_returnsCountsWithoutSendingOrClaiming() throws Exception {
        mvc.perform(request("/admin/announce/preview").param("excludeEmails", "x@example.com\nMEMBER@example.com\r\n"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.matched").value(2))
                .andExpect(jsonPath("$.excluded").value(1))
                .andExpect(jsonPath("$.send").value(1))
                .andExpect(jsonPath("$.alreadySent").value(false))
                .andExpect(jsonPath("$.groupPost").value(false));

        verifyNoInteractions(mailer);
        org.junit.jupiter.api.Assertions.assertTrue(
                deliveries.find(SubscriptionProduct.GRAPHY_NEXT, "0.7.0").isEmpty());
    }

    @Test
    void withoutTheKeyBothEndpointsRefuse() throws Exception {
        for (String path : new String[] {"/admin/announce", "/admin/announce/preview"}) {
            mvc.perform(post(path).param("product", "graphy-next").param("version", "0.7.0"))
                    .andExpect(status().isUnauthorized());
        }
        verifyNoInteractions(mailer);
    }

    @Test
    void announce_withMismatchedCountSendsNothingAndKeepsItRetryable() throws Exception {
        mvc.perform(request("/admin/announce").param("expectedRecipients", "1"))
                .andExpect(status().isConflict());

        verify(mailer, after(200).never()).send(anyString(), anyString(), anyString(), any());
        org.junit.jupiter.api.Assertions.assertTrue(
                deliveries.find(SubscriptionProduct.GRAPHY_NEXT, "0.7.0").isEmpty());
    }

    @Test
    void announce_sendsOnlyToNonExcludedWithTheNote() throws Exception {
        mvc.perform(request("/admin/announce").param("excludeEmails", "member@example.com")
                        .param("note", "NOTE-TEXT").param("expectedRecipients", "1"))
                .andExpect(status().isAccepted());

        verify(mailer, timeout(2000)).send(eq("outsider@example.com"), anyString(), contains("NOTE-TEXT"), any());
        verify(mailer, after(200).never()).send(eq("member@example.com"), anyString(), anyString(), any());
    }

    @Test
    void announce_rejectsTooLongOrControlCharacterNote() throws Exception {
        for (String note : new String[] {"a".repeat(2001), "a\u0000b"}) {
            mvc.perform(request("/admin/announce").param("note", note))
                    .andExpect(status().isUnprocessableEntity());
        }
        verify(mailer, never()).send(anyString(), anyString(), anyString(), any());
    }
}
