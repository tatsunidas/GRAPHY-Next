/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.auth;

import com.vis.graphynext.config.AuthProperties;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseCookie;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumSet;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

/**
 * 公開デモ（demo.vis-ionary.com）のログインゲートと、お知らせメールの登録・配信停止。
 *
 * <p>メールアドレス宛のマジックリンクのみでログインする（パスワードは持たない）。
 * {@code AuthFilter} が未ログイン時にここへ誘導する。graphy-backend 自身は外部と通信できないため、
 * メール送信とCAPTCHA検証は {@link MailerClient} 経由で mailer サイドカーに中継させる。
 *
 * <p>{@code graphy.auth.enabled=true} の環境でのみ有効化する（{@code AuthFilter}と同条件）。
 * 依存する {@link SessionTokenService}/{@link MailerClient} も同条件でしかBean化されないため、
 * 揃えないと未設定環境でこの Bean 自体の解決に失敗する。
 */
@RestController
@ConditionalOnProperty(prefix = "graphy.auth", name = "enabled", havingValue = "true")
public class AuthController {

    private static final Pattern EMAIL_PATTERN = Pattern.compile("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$");

    private static final Duration UNSUBSCRIBE_MAIL_INTERVAL = Duration.ofMinutes(10);

    /** 登録中のアドレスしか入らないので、件数は登録者数を超えない。 */
    private final Map<String, Instant> unsubscribeMailedAt = new ConcurrentHashMap<>();

    private final AuthProperties properties;
    private final MailerClient mailerClient;
    private final MagicLinkTokenRepository tokenRepository;
    private final SessionTokenService sessionTokenService;
    private final MailingListSubscriberRepository subscriberRepository;

    public AuthController(AuthProperties properties, MailerClient mailerClient,
            MagicLinkTokenRepository tokenRepository, SessionTokenService sessionTokenService,
            MailingListSubscriberRepository subscriberRepository) {
        this.properties = properties;
        this.mailerClient = mailerClient;
        this.tokenRepository = tokenRepository;
        this.sessionTokenService = sessionTokenService;
        this.subscriberRepository = subscriberRepository;
    }

    @GetMapping(value = "/login", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> loginPage(
            @RequestParam(required = false) String next,
            @RequestParam(required = false) String error) {
        return htmlResponse(renderLoginPage(sanitizeNext(next), error));
    }

    @PostMapping(value = "/auth/request-link", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> requestLink(
            @RequestParam String email,
            @RequestParam("cf-turnstile-response") String turnstileToken,
            @RequestParam(required = false) String next,
            @RequestParam(required = false) String subscribe,
            HttpServletRequest request) {
        String safeNext = sanitizeNext(next);
        boolean wantsSubscribe = "true".equals(subscribe);

        if (!EMAIL_PATTERN.matcher(email).matches()) {
            return htmlResponse(renderLoginPage(safeNext, "メールアドレスの形式が正しくありません"));
        }

        MailerClient.VerifyCaptchaResult captcha = mailerClient.verifyCaptcha(turnstileToken, clientIp(request));
        if (!captcha.success()) {
            return htmlResponse(renderLoginPage(safeNext, "ロボットではないことの確認に失敗しました。もう一度お試しください"));
        }

        String rawToken = SessionTokenService.newRawToken();
        String tokenHash = SessionTokenService.hashToken(rawToken);
        Instant expiresAt = Instant.now().plusSeconds(properties.getTokenTtlMinutes() * 60L);
        tokenRepository.save(new MagicLinkToken(tokenHash, email, expiresAt));

        // お知らせメールへのオプトイン意思は、メールアドレスの実在が確認できる /auth/verify 側で
        // 初めて登録する（この時点ではまだ本人がメールを受け取れるか確認できていない）。
        String verifyUrl = properties.getPublicBaseUrl() + "/auth/verify?token=" + rawToken
                + (safeNext.equals("/") ? "" : "&next=" + urlEncode(safeNext))
                + (wantsSubscribe ? "&subscribe=1" : "");
        String body = "以下のリンクから" + properties.getTokenTtlMinutes() + "分以内にログインしてください:\n\n"
                + verifyUrl + "\n\nこのメールに心当たりがない場合は無視してください。";
        if (!mailerClient.send(email, "GRAPHY-Next デモへのログインリンク", body).success()) {
            // 送信できていないのに「送信しました」と出すと、利用者は届かないメールを待ち続け、
            // 運用側も気づけない。SMTPの認証失効などはここでしか表に出ない。
            return htmlResponse(renderLoginPage(safeNext,
                    "メールの送信に失敗しました。時間をおいて再度お試しいただくか、customerservices@vis-ionary.com までお問い合わせください"));
        }

        return htmlResponse(renderSentPage(escapeHtml(email)));
    }

    @GetMapping("/auth/verify")
    public ResponseEntity<Void> verify(
            @RequestParam String token,
            @RequestParam(required = false) String next,
            @RequestParam(required = false) String subscribe,
            HttpServletResponse response) {
        String safeNext = sanitizeNext(next);
        String tokenHash = SessionTokenService.hashToken(token);
        Optional<MagicLinkToken> found = tokenRepository.findByTokenHash(tokenHash);

        if (found.isEmpty() || !found.get().isValid(Instant.now())) {
            return redirect("/login?error=" + urlEncode("リンクが無効か期限切れです。もう一度お試しください"));
        }

        MagicLinkToken magicLinkToken = found.get();
        magicLinkToken.markUsed();
        tokenRepository.save(magicLinkToken);

        if ("1".equals(subscribe)) {
            // デモのログイン画面から来た人は GRAPHY-Next の利用者。Classic の更新通知まで
            // 送ると「頼んでいないものが届いた」になるので、ここでは Next だけに絞る。
            subscribeOrResubscribe(magicLinkToken.getEmail(), EnumSet.of(SubscriptionProduct.GRAPHY_NEXT));
        }

        String sessionCookieValue = sessionTokenService.issue(magicLinkToken.getEmail());
        ResponseCookie cookie = ResponseCookie.from("graphy_session", sessionCookieValue)
                .httpOnly(true)
                .secure(true)
                .sameSite("Lax")
                .path("/")
                .maxAge(sessionTokenService.sessionMaxAgeSeconds())
                .build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());

        return redirect(safeNext);
    }

    @PostMapping("/auth/logout")
    public ResponseEntity<Void> logout(HttpServletResponse response) {
        ResponseCookie cookie = ResponseCookie.from("graphy_session", "")
                .httpOnly(true)
                .secure(true)
                .sameSite("Lax")
                .path("/")
                .maxAge(0)
                .build();
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString());
        return redirect("/login");
    }

    /**
     * 確認画面のみを表示し、まだ状態は変更しない。メールクライアント/セキュリティソフトによる
     * リンクの事前フェッチで意図せず配信停止されてしまう事故を避けるため、実際の停止は
     * {@link #unsubscribeConfirm} 側（POST）でのみ行う。
     */
    @GetMapping(value = "/unsubscribe", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> unsubscribePage(@RequestParam(required = false) String email,
            @RequestParam(name = "t", required = false) String signature) {
        boolean signed = email != null && sessionTokenService.isUnsubscribeSignature(email, signature);
        return htmlResponse(renderUnsubscribePage(email, signed ? signature : null, null));
    }

    /**
     * 署名が正しいときだけ停止する。署名が無い・違うときは、アドレスを知っているだけの他人かもしれないので、
     * そのアドレス宛に署名付きのリンクを送る。
     */
    @PostMapping(value = "/unsubscribe", produces = MediaType.TEXT_HTML_VALUE)
    public ResponseEntity<String> unsubscribeConfirm(@RequestParam String email,
            @RequestParam(name = "t", required = false) String signature) {
        if (!EMAIL_PATTERN.matcher(email).matches()) {
            return htmlResponse(renderUnsubscribePage(email, null, "メールアドレスの形式が正しくありません"));
        }
        Optional<MailingListSubscriber> active = subscriberRepository.findByEmail(email)
                .filter(subscriber -> !subscriber.isUnsubscribed());

        if (sessionTokenService.isUnsubscribeSignature(email, signature)) {
            active.ifPresent(subscriber -> {
                subscriber.unsubscribe();
                subscriberRepository.save(subscriber);
            });
            return htmlResponse(renderUnsubscribedPage());
        }

        active.ifPresent(subscriber -> sendUnsubscribeLink(subscriber.getEmail()));
        // 登録の有無を外部に漏らさないため、常に同じ画面を返す（メールアドレス列挙対策）。
        return htmlResponse(renderUnsubscribeMailedPage());
    }

    /** 応答時間から登録の有無が分からないよう別スレッドで送る。連打でメールが増えないよう間隔を空ける。 */
    private void sendUnsubscribeLink(String email) {
        Instant now = Instant.now();
        Instant last = unsubscribeMailedAt.get(email);
        if (last != null && now.isBefore(last.plus(UNSUBSCRIBE_MAIL_INTERVAL))) {
            return;
        }
        unsubscribeMailedAt.put(email, now);
        String text = "お知らせメールの配信停止を受け付けました。\n"
                + "停止するには、次のリンクを開いて「配信を停止する」を押してください。\n\n"
                + sessionTokenService.unsubscribeUrl(email) + "\n\n"
                + "心当たりがなければ、このメールは破棄してください。配信は停止されません。\n";
        CompletableFuture.runAsync(() -> {
            if (!mailerClient.send(email, "お知らせメールの配信停止の確認", text).success()) {
                unsubscribeMailedAt.remove(email);
            }
        });
    }

    private String renderUnsubscribeMailedPage() {
        return """
                <!doctype html>
                <html lang="ja">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>確認メールをご覧ください - GRAPHY-Next デモ</title>
                <style>
                  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1.5rem; color: #1a1a1a; }
                </style>
                </head>
                <body>
                <h1>まだ停止していません</h1>
                <p>入力されたアドレスが登録されていれば、配信停止のリンクをメールでお送りします。
                メールのリンクを開いて、停止を完了してください。</p>
                </body>
                </html>
                """;
    }

    /**
     * graphy.vis-ionary.com（Xserver, subscribe.php）の更新通知登録フォームから、サーバー間通信で
     * 呼ばれる。ここの mailing_list_subscriber テーブルに一本化することで、{@code /unsubscribe} が
     * サイト本体からの登録者もカバーするようにする。ブラウザから直接叩かれる想定はないため
     * CORSは設定せず、共有鍵（Authorization: Bearer）のみで保護する。
     *
     * @param product 購読対象（{@code graphy} / {@code graphy-next} のカンマ区切り）。
     *                省略時は全製品。登録フォームがどの製品のページに置かれているかで決まる。
     */
    @PostMapping("/subscribe")
    public ResponseEntity<Void> subscribe(@RequestParam String email,
            @RequestParam(required = false) String product, HttpServletRequest request) {
        String auth = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (auth == null || !auth.equals("Bearer " + properties.getSubscribeApiKey())) {
            return ResponseEntity.status(HttpStatus.UNAUTHORIZED).build();
        }
        if (!EMAIL_PATTERN.matcher(email).matches()) {
            return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).build();
        }

        subscribeOrResubscribe(email, SubscriptionProduct.parse(product));
        return ResponseEntity.noContent().build();
    }

    private void subscribeOrResubscribe(String email, Set<SubscriptionProduct> products) {
        subscriberRepository.findByEmail(email)
                .ifPresentOrElse(existing -> {
                    // 停止していなくても購読対象が増えることがあるので、常に保存し直す。
                    if (existing.isUnsubscribed()) {
                        existing.resubscribe();
                    }
                    existing.addProducts(products);
                    subscriberRepository.save(existing);
                }, () -> subscriberRepository.save(new MailingListSubscriber(email, products)));
    }

    private static ResponseEntity<Void> redirect(String location) {
        return ResponseEntity.status(HttpStatus.FOUND).location(java.net.URI.create(location)).build();
    }

    private static ResponseEntity<String> htmlResponse(String html) {
        return ResponseEntity.ok().contentType(MediaType.TEXT_HTML).body(html);
    }

    /**
     * オープンリダイレクト対策: 相対パス（"/"始まり、"//"や"://"を含まない）以外は既定値 "/" にする。
     */
    private static String sanitizeNext(String next) {
        if (next == null || next.isBlank()) {
            return "/";
        }
        if (!next.startsWith("/") || next.startsWith("//") || next.contains("://") || next.contains("\\")) {
            return "/";
        }
        return next;
    }

    private static String urlEncode(String value) {
        return URLEncoder.encode(value, StandardCharsets.UTF_8);
    }

    private static String escapeHtml(String value) {
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }

    private static String clientIp(HttpServletRequest request) {
        String cfIp = request.getHeader("CF-Connecting-IP");
        if (cfIp != null && !cfIp.isBlank()) {
            return cfIp;
        }
        String forwardedFor = request.getHeader("X-Forwarded-For");
        if (forwardedFor != null && !forwardedFor.isBlank()) {
            return forwardedFor.split(",")[0].trim();
        }
        return request.getRemoteAddr();
    }

    private String renderLoginPage(String next, String error) {
        String errorHtml = (error == null || error.isBlank())
                ? ""
                : "<p class=\"error\">" + escapeHtml(error) + "</p>";
        return """
                <!doctype html>
                <html lang="ja">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>ログイン - GRAPHY-Next デモ</title>
                <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>
                <style>
                  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1.5rem; color: #1a1a1a; }
                  h1 { font-size: 1.25rem; }
                  input[type=email] { width: 100%%; padding: 0.6rem; font-size: 1rem; box-sizing: border-box; margin: 0.5rem 0 1rem; }
                  button { padding: 0.6rem 1.2rem; font-size: 1rem; cursor: pointer; }
                  .error { color: #b00020; }
                  .cf-turnstile { margin-bottom: 1rem; }
                  .subscribe { display: flex; align-items: flex-start; gap: 0.5rem; font-size: 0.9rem; margin: 0 0 1rem; }
                  .subscribe input { margin-top: 0.2rem; }
                </style>
                </head>
                <body>
                <h1>GRAPHY-Next 実働デモへのログイン</h1>
                <p>メールアドレス宛にログイン用リンクをお送りします。</p>
                %s
                <form method="post" action="/auth/request-link">
                  <label for="email">メールアドレス</label>
                  <input type="email" id="email" name="email" required autofocus>
                  <input type="hidden" name="next" value="%s">
                  <label class="subscribe">
                    <input type="checkbox" name="subscribe" value="true">
                    <span>GRAPHY-Next のお知らせメールを受け取る（任意）</span>
                  </label>
                  <div class="cf-turnstile" data-sitekey="%s"></div>
                  <button type="submit">ログインリンクを送る</button>
                </form>
                </body>
                </html>
                """.formatted(errorHtml, escapeHtml(next), escapeHtml(properties.getTurnstileSiteKey()));
    }

    private String renderSentPage(String escapedEmail) {
        return """
                <!doctype html>
                <html lang="ja">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>メールを確認してください - GRAPHY-Next デモ</title>
                <style>
                  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1.5rem; color: #1a1a1a; }
                </style>
                </head>
                <body>
                <h1>メールを確認してください</h1>
                <p><strong>%s</strong> 宛にログインリンクを送信しました。届いたメール内のリンクをクリックしてログインを完了してください（リンクの有効期限は %d 分です）。</p>
                </body>
                </html>
                """.formatted(escapedEmail, properties.getTokenTtlMinutes());
    }

    private String renderUnsubscribePage(String email, String signature, String error) {
        String errorHtml = (error == null || error.isBlank())
                ? ""
                : "<p class=\"error\">" + escapeHtml(error) + "</p>";
        String safeEmail = email == null ? "" : escapeHtml(email);
        // 署名はアドレスごとなので、署名付きのときはアドレスを書き換えさせない。
        String hidden = signature == null ? "" : "<input type=\"hidden\" name=\"t\" value=\"" + escapeHtml(signature) + "\">";
        String readOnly = signature == null ? "" : " readonly";
        String button = signature == null ? "確認メールを送る" : "配信を停止する";
        return """
                <!doctype html>
                <html lang="ja">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>配信停止 - GRAPHY-Next デモ</title>
                <style>
                  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1.5rem; color: #1a1a1a; }
                  h1 { font-size: 1.25rem; }
                  input[type=email] { width: 100%%; padding: 0.6rem; font-size: 1rem; box-sizing: border-box; margin: 0.5rem 0 1rem; }
                  button { padding: 0.6rem 1.2rem; font-size: 1rem; cursor: pointer; }
                  .error { color: #b00020; }
                </style>
                </head>
                <body>
                <h1>お知らせメールの配信停止</h1>
                <p>配信を停止するメールアドレスを確認してください。</p>
                %s
                <form method="post" action="/unsubscribe">
                  <label for="email">メールアドレス</label>
                  <input type="email" id="email" name="email" value="%s"%s required autofocus>
                  %s
                  <button type="submit">%s</button>
                </form>
                </body>
                </html>
                """.formatted(errorHtml, safeEmail, readOnly, hidden, button);
    }

    private String renderUnsubscribedPage() {
        return """
                <!doctype html>
                <html lang="ja">
                <head>
                <meta charset="utf-8">
                <meta name="viewport" content="width=device-width, initial-scale=1">
                <title>配信停止しました - GRAPHY-Next デモ</title>
                <style>
                  body { font-family: system-ui, sans-serif; max-width: 420px; margin: 10vh auto; padding: 0 1.5rem; color: #1a1a1a; }
                </style>
                </head>
                <body>
                <h1>配信停止しました</h1>
                <p>今後、このメールアドレスへお知らせメールをお送りすることはありません。</p>
                </body>
                </html>
                """;
    }
}
