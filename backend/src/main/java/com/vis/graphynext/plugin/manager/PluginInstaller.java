/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin.manager;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.plugin.PluginDescriptor;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Instant;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.NoSuchElementException;
import java.util.function.Consumer;
import java.util.regex.Pattern;
import java.util.stream.Stream;

/**
 * プラグインの導入・削除・有効無効を司るコア（Spring 非依存＝単体テスト可能）。
 *
 * <p>導入フロー: sha256 検証 → plugin.json 読取 → id 検証 → コア互換判定 → 一時展開 →
 * 原子的に差し替え → 台帳更新。zip slip / パストラバーサルは {@link PluginPackage} と id 検証で防ぐ。
 * 設計: fw/plugin-manager-design.md。
 */
public class PluginInstaller {

    private static final Logger log = LoggerFactory.getLogger(PluginInstaller.class);
    private static final Pattern ID_PATTERN = Pattern.compile("[A-Za-z0-9._-]+");
    /**
     * 無効化マーカーのファイル名。<b>{@code FileSystemPluginRegistry.DISABLED_MARKER} と一致必須</b>
     * （リポジトリの pinned-literal 規約に倣った意図的な重複。走査側とここで同じ文字列を使う）。
     */
    private static final String DISABLED_MARKER = ".disabled";
    /**
     * 「消したいが今は消せなかった」印。次回起動時に掃除する。
     * <b>{@code FileSystemPluginRegistry.UNINSTALL_PENDING_MARKER} と一致必須</b>
     * （{@link #DISABLED_MARKER} と同じ pinned-literal 規約）。
     */
    private static final String UNINSTALL_PENDING_MARKER = ".uninstall-pending";

    private final Path pluginsDir;
    private final ObjectMapper mapper;
    private final String coreVersion;
    private final PluginLedger ledger;
    /** 削除・更新の前に、そのプラグインが掴んでいるクラスローダを解放させるフック。 */
    private final Consumer<String> release;

    public PluginInstaller(Path pluginsDir, ObjectMapper mapper, String coreVersion) {
        this(pluginsDir, mapper, coreVersion, id -> { });
    }

    /**
     * @param release 削除・更新の直前に呼ばれる解放フック（実行レイヤのクラスローダを閉じる）。
     *                🔴 Windows では<b>開いたままの JAR は削除できない</b>ため、これが無いと
     *                「backend 面を一度でも呼んだプラグインだけ削除に失敗する」ことになる。
     */
    public PluginInstaller(Path pluginsDir, ObjectMapper mapper, String coreVersion, Consumer<String> release) {
        this.pluginsDir = pluginsDir.toAbsolutePath().normalize();
        this.mapper = mapper;
        this.coreVersion = coreVersion;
        this.release = release == null ? id -> { } : release;
        this.ledger = new PluginLedger(this.pluginsDir.resolve("installed.json"), mapper);
        sweepPendingUninstalls();
    }

    /** 台帳（導入済み一覧）。 */
    /** プラグインの置き場（絶対パス）。 */
    public Path pluginsDir() {
        return pluginsDir;
    }

    public List<InstalledPlugin> installed() {
        return ledger.readAll();
    }

    /**
     * zip バイト列からプラグインを導入する（既存 id は置換＝更新/再インストール兼用）。
     *
     * @param zip            プラグイン配布 zip
     * @param source         取得元（github / file）
     * @param expectedSha256 期待する sha256（null なら検証しない）
     * @param trust          信頼ティア（verified / community / local）
     * @throws PluginInstallException 検証に失敗（sha256 不一致・非互換・不正 zip・不正 id）
     */
    public InstalledPlugin install(byte[] zip, InstalledPlugin.Source source, String expectedSha256, String trust)
            throws IOException {
        return install(zip, source, expectedSha256, trust, null, null);
    }

    /**
     * 署名情報つきの導入。{@code signerKeyId}/{@code signerPublicKey} は台帳に記録され、
     * 次回更新時に<b>同じ鍵での署名を要求する</b>ための固定点になる（TOFU）。
     */
    public InstalledPlugin install(byte[] zip, InstalledPlugin.Source source, String expectedSha256, String trust,
                                   String signerKeyId, String signerPublicKey)
            throws IOException {
        String sha = PluginPackage.sha256(zip);
        if (expectedSha256 != null && !expectedSha256.isBlank()
                && !expectedSha256.trim().equalsIgnoreCase(sha)) {
            throw new PluginInstallException("sha256 mismatch: expected " + expectedSha256 + " but got " + sha);
        }
        String base = PluginPackage.manifestBasePrefix(zip);
        PluginDescriptor desc = PluginPackage.readDescriptor(zip, base, mapper);
        validateId(desc.id());
        checkCompat(desc);
        checkPluginDeps(desc);

        Files.createDirectories(pluginsDir);
        Path target = pluginsDir.resolve(desc.id()).normalize();
        if (!target.startsWith(pluginsDir)) {
            throw new PluginInstallException("resolved target escapes plugins dir: " + desc.id());
        }

        Path tmp = Files.createTempDirectory(pluginsDir, ".install-" + desc.id() + "-");
        try {
            PluginPackage.extract(zip, base, tmp);
            // 置き換える前に、実行レイヤが掴んでいる JAR を手放させる（Windows では必須）。
            release.accept(desc.id());
            try {
                deleteRecursively(target);
            } catch (IOException e) {
                throw new PluginInstallException("既存のファイルを置き換えられません（" + e.getMessage()
                        + "）。アプリを再起動してから、もう一度お試しください。");
            }
            try {
                Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE);
            } catch (IOException atomicFailed) {
                Files.move(tmp, target); // 環境により ATOMIC_MOVE 非対応 → 通常 move にフォールバック
            }
        } finally {
            deleteRecursively(tmp); // move 成功後は既に無い。失敗時のみ掃除。
        }

        InstalledPlugin rec = new InstalledPlugin(
                desc.id(), desc.name(), desc.version(), source, sha,
                true, false, Instant.now().toString(), trust == null ? "community" : trust,
                signerKeyId, signerPublicKey,
                // JAR の有無は「反映に再起動が要るか」の判断材料。導入時に確定するので台帳へ持たせる。
                PluginPackage.contents(zip, base).jars());
        ledger.upsert(rec);
        Files.deleteIfExists(target.resolve(DISABLED_MARKER));
        log.info("[plugin-manager] installed {} v{} from {} ({})",
                rec.id(), rec.version(), source == null ? "?" : source.type(), rec.trust());
        return rec;
    }

    /**
     * 削除の結果。
     *
     * @param existed        そもそも導入されていたか（false なら 404）
     * @param pendingRestart ファイルを今は消せず、次回起動時に消す状態にしたか
     */
    public record UninstallResult(boolean existed, boolean pendingRestart) { }

    /**
     * プラグインを削除（フォルダ＋台帳）。
     *
     * <p>🔴 <b>ファイルを消す前に必ずクラスローダを解放する。</b> Windows では開いたままの JAR を
     * 削除できず、{@code deleteRecursively} はファイルを先に消すので、これを怠ると
     * <b>{@code plugin.json} と {@code ui.js} だけ消えて JAR と台帳が残る</b>
     * （＝一覧には出るのに壊れている）状態になる。2026-08-24 に実機で発生した。
     *
     * <p>解放しても消せない場合（プラグイン自身が別のファイルを掴んでいる等）は、
     * <b>中途半端なまま放置せず</b> {@code .uninstall-pending} の印を置いて台帳からは外し、
     * 次回起動時に {@link #sweepPendingUninstalls()} が消す。UI は削除後に再起動バナーを出すので、
     * 利用者から見た手順は変わらない。
     */
    public UninstallResult uninstall(String id) throws IOException {
        validateId(id);
        Path target = pluginsDir.resolve(id).normalize();
        if (!target.startsWith(pluginsDir)) throw new PluginInstallException("invalid id: " + id);
        boolean existed = Files.isDirectory(target) || ledger.find(id).isPresent();
        release.accept(id);
        boolean pending = false;
        try {
            deleteRecursively(target);
        } catch (IOException e) {
            markPendingUninstall(target, e);
            pending = true;
        }
        ledger.remove(id);
        if (existed) {
            log.info("[plugin-manager] uninstalled {}{}", id, pending ? " (files removed on next start)" : "");
        }
        return new UninstallResult(existed, pending);
    }

    /** 今は消せなかったフォルダに印を置く。印すら置けないなら元の失敗を投げる。 */
    private void markPendingUninstall(Path target, IOException cause) throws IOException {
        if (!Files.isDirectory(target)) throw cause;
        try {
            Files.writeString(target.resolve(UNINSTALL_PENDING_MARKER),
                    "pending uninstall: " + cause.getMessage() + System.lineSeparator());
        } catch (IOException e) {
            throw cause;
        }
        log.warn("[plugin-manager] cannot delete {} now ({}); will remove on next start",
                target.getFileName(), cause.getMessage());
    }

    /** 起動時に「消し残し」を掃除する（コンストラクタから呼ぶ）。 */
    private void sweepPendingUninstalls() {
        if (!Files.isDirectory(pluginsDir)) return;
        try (Stream<Path> dirs = Files.list(pluginsDir)) {
            for (Path dir : (Iterable<Path>) dirs.filter(Files::isDirectory)::iterator) {
                if (!Files.isRegularFile(dir.resolve(UNINSTALL_PENDING_MARKER))) continue;
                try {
                    deleteRecursively(dir);
                    log.info("[plugin-manager] removed leftover plugin {}", dir.getFileName());
                } catch (IOException e) {
                    log.warn("[plugin-manager] still cannot remove {}: {}", dir.getFileName(), e.getMessage());
                }
            }
        } catch (IOException e) {
            log.warn("[plugin-manager] failed to sweep leftovers: {}", e.getMessage());
        }
    }

    /** 有効/無効を切り替える（{@code .disabled} マーカー＋台帳）。 */
    public void setEnabled(String id, boolean enabled) throws IOException {
        validateId(id);
        Path target = pluginsDir.resolve(id).normalize();
        if (!target.startsWith(pluginsDir) || !Files.isDirectory(target)) {
            throw new NoSuchElementException("plugin not installed: " + id);
        }
        Path marker = target.resolve(DISABLED_MARKER);
        if (enabled) {
            Files.deleteIfExists(marker);
        } else {
            Files.writeString(marker, "disabled by plugin-manager\n");
        }
        ledger.setEnabled(id, enabled);
    }

    /**
     * 互換性（コア版数・対応 OS）を判定する。<b>例外を投げず結果を返す</b>ので、
     * 導入前の同意画面で「なぜ入れられないか」を提示するのにも使える。
     */
    public Compat compat(PluginDescriptor desc) {
        String range = desc.engines() == null ? null : desc.engines().graphy();
        List<String> os = desc.engines() == null ? null : desc.engines().os();
        String currentOs = OsCompat.current();
        return new Compat(SemVer.satisfies(coreVersion, range), range, coreVersion,
                OsCompat.satisfies(os, currentOs), os == null ? List.of() : os, currentOs);
    }

    /**
     * プラグイン間の依存範囲（{@code engines.plugins}・H80）を<b>双方向</b>に検査する。黙って壊さないため、外れるなら導入・更新を拒否する。
     * ① 入れるプラグインが依存する相手が導入済みなら、その版が範囲に入るか。
     * ② 入れるプラグイン（更新を含む）を依存先に挙げている導入済みプラグインの範囲を、新しい版が外れないか。
     * 依存先が未導入なら ① は通す（後から入れられる。呼び出し時に契約の照合で止まる）。
     */
    void checkPluginDeps(PluginDescriptor desc) {
        if (desc.engines() != null && desc.engines().plugins() != null) {
            for (Map.Entry<String, String> e : desc.engines().plugins().entrySet()) {
                PluginDescriptor other = installedDescriptor(e.getKey());
                if (other != null && !SemVer.satisfies(other.version(), e.getValue())) {
                    throw new PluginInstallException("incompatible: " + desc.id() + " " + desc.version() + " requires "
                            + e.getKey() + " " + e.getValue() + " but " + other.version() + " is installed. Update " + e.getKey() + " first.");
                }
            }
        }
        // 台帳でなくフォルダを走査する（手で置いたプラグインも依存元になりうる）。無効化・削除待ちのものは動かないので除く
        List<String> ids = new java.util.ArrayList<>();
        if (Files.isDirectory(pluginsDir)) {
            try (Stream<Path> dirs = Files.list(pluginsDir)) {
                dirs.filter(Files::isDirectory)
                        .filter(d -> !d.getFileName().toString().startsWith("."))
                        .filter(d -> !Files.exists(d.resolve(DISABLED_MARKER)) && !Files.exists(d.resolve(UNINSTALL_PENDING_MARKER)))
                        .forEach(d -> ids.add(d.getFileName().toString()));
            } catch (IOException e) {
                log.warn("[plugin-manager] could not scan {} for dependents: {}", pluginsDir, e.getMessage());
            }
        }
        for (String id : ids) {
            if (id.equals(desc.id())) continue;
            PluginDescriptor dep = installedDescriptor(id);
            if (dep == null || dep.engines() == null || dep.engines().plugins() == null) continue;
            String range = dep.engines().plugins().get(desc.id());
            if (range != null && !SemVer.satisfies(desc.version(), range)) {
                throw new PluginInstallException("incompatible: installing " + desc.id() + " " + desc.version() + " would break "
                        + id + " " + dep.version() + " (requires " + desc.id() + " " + range + "). Update both together or keep the current version.");
            }
        }
    }

    private PluginDescriptor installedDescriptor(String id) {
        try {
            Path f = pluginsDir.resolve(id).normalize().resolve("plugin.json");
            if (!f.startsWith(pluginsDir) || !Files.isRegularFile(f)) return null;
            return mapper.readValue(f.toFile(), PluginDescriptor.class);
        } catch (IOException e) {
            return null;
        }
    }

    /** 導入時のゲート。{@link #compat} が NG なら 422 相当で落とす（fail-closed）。 */
    private void checkCompat(PluginDescriptor desc) {
        Compat c = compat(desc);
        if (!c.graphyOk()) {
            throw new PluginInstallException(
                    "incompatible: plugin requires graphy " + c.graphyRange() + " but core is " + c.coreVersion());
        }
        if (!c.osOk()) {
            throw new PluginInstallException(
                    "incompatible: plugin supports OS " + c.declaredOs() + " but this build runs on " + c.currentOs());
        }
    }

    /**
     * 互換判定の結果。
     *
     * @param graphyOk    コア版数が {@code engines.graphy} を満たすか
     * @param graphyRange 宣言された範囲（未宣言なら null）
     * @param coreVersion 実行中のコア版数
     * @param osOk        実行中の OS が {@code engines.os} に含まれるか（未宣言なら true）
     * @param declaredOs  宣言された対応 OS（未宣言なら空）
     * @param currentOs   実行中の OS トークン（win32 / darwin / linux）
     */
    public record Compat(boolean graphyOk, String graphyRange, String coreVersion,
                         boolean osOk, List<String> declaredOs, String currentOs) {

        /** 導入可能か。 */
        public boolean ok() {
            return graphyOk && osOk;
        }
    }

    private static void validateId(String id) {
        if (id == null || id.isBlank() || !ID_PATTERN.matcher(id).matches()
                || id.equals(".") || id.equals("..")) {
            throw new PluginInstallException("invalid plugin id: " + id);
        }
    }

    private static void deleteRecursively(Path path) throws IOException {
        if (!Files.exists(path, java.nio.file.LinkOption.NOFOLLOW_LINKS)) return;
        try (Stream<Path> walk = Files.walk(path)) {
            for (Path p : (Iterable<Path>) walk.sorted(Comparator.reverseOrder())::iterator) {
                Files.deleteIfExists(p);
            }
        }
    }
}
