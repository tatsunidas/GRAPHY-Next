/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.web;

import com.vis.graphynext.auth.SessionTokenService;
import com.vis.graphynext.config.AuthProperties;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import static org.assertj.core.api.Assertions.assertThat;

class AuthFilterTest {

    private record Result(boolean passed, int status, boolean guest) {
    }

    private static AuthProperties properties(boolean guestEnabled) {
        AuthProperties properties = new AuthProperties();
        properties.setSessionSecret("test-secret-for-auth-filter-0123456789");
        properties.setGuestEnabled(guestEnabled);
        return properties;
    }

    private static Result run(boolean guestEnabled, String method, String path, boolean loggedIn) throws Exception {
        AuthProperties properties = properties(guestEnabled);
        SessionTokenService sessions = new SessionTokenService(properties);
        MockHttpServletRequest request = new MockHttpServletRequest(method, path);
        request.setServletPath(path);
        if (loggedIn) {
            request.setCookies(new Cookie("graphy_session", sessions.issue("user@example.com")));
        }
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();
        new AuthFilter(sessions, properties).doFilter(request, response, chain);
        return new Result(chain.getRequest() != null, response.getStatus(),
                request.getAttribute(AuthFilter.GUEST_ATTRIBUTE) != null);
    }

    @ParameterizedTest
    @CsvSource({
            "GET,/",
            "GET,/api/studies",
            "HEAD,/api/studies",
            "POST,/api/studies/1.2/series/3.4/prefetch",
    })
    void guestCanView(String method, String path) throws Exception {
        Result result = run(true, method, path, false);
        assertThat(result.passed()).isTrue();
        assertThat(result.guest()).isTrue();
    }

    @ParameterizedTest
    @CsvSource({
            "POST,/api/reports",
            "PUT,/api/reports/1",
            "DELETE,/api/reports/1",
            "PATCH,/api/reports/1",
            "POST,/api/dicom/seg",
            "POST,/api/studies/1.2/series/3.4/prefetch/x",
            "PUT,/api/studies/1.2/series/3.4/prefetch",
            "GET,/api/internal/dicom/tls-legacy-secrets",
    })
    void guestCannotWrite(String method, String path) throws Exception {
        Result result = run(true, method, path, false);
        assertThat(result.passed()).isFalse();
        assertThat(result.status()).isEqualTo(401);
    }

    @Test
    void loggedInUserCanWriteAndIsNotGuest() throws Exception {
        Result result = run(true, "POST", "/api/reports", true);
        assertThat(result.passed()).isTrue();
        assertThat(result.guest()).isFalse();
    }

    @Test
    void withoutGuestModeEverythingStillNeedsLogin() throws Exception {
        Result api = run(false, "GET", "/api/studies", false);
        assertThat(api.passed()).isFalse();
        assertThat(api.status()).isEqualTo(401);
        Result page = run(false, "GET", "/", false);
        assertThat(page.passed()).isFalse();
        assertThat(page.status()).isEqualTo(302);
    }
}
