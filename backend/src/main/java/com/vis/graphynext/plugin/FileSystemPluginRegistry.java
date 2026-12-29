/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.plugin;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * フォルダ走査で共通する処理（マニフェスト読取・UI 配信）をまとめた基底。
 *
 * <p>レイアウト: {@code <root>/<pluginFolder>/plugin.json}（＋任意で {@code ui.js} / {@code *.jar}）。
 * バックエンド実行 {@link #run} はモードごとに差があるためサブクラスで実装する。
 */
abstract class FileSystemPluginRegistry implements PluginRegistry {

    private static final Logger log = LoggerFactory.getLogger(FileSystemPluginRegistry.class);
    private static final String MANIFEST_FILE = "plugin.json";
    /** このマーカーがフォルダ直下にあると無効化扱い（PluginInstaller が enable/disable で管理）。 */
    static final String DISABLED_MARKER = ".disabled";
    /**
     * 削除したいがファイルを掴まれていて消せなかった残骸の印（次回起動時に PluginInstaller が消す）。
     * 消えるまでの間、走査に載せてはいけない（利用者は既に「削除した」と思っている）。
     */
    static final String UNINSTALL_PENDING_MARKER = ".uninstall-pending";

    private final ObjectMapper mapper;
    private final boolean enabled;
    private final Path root;

    protected FileSystemPluginRegistry(ObjectMapper mapper, boolean enabled, String dir) {
        this.mapper = mapper;
        this.enabled = enabled;
        this.root = Path.of(dir == null || dir.isBlank() ? "./plugins" : dir).toAbsolutePath().normalize();
        log.info("[plugins] {} registry root={} enabled={}", modeName(), root, enabled);
    }

    /** ログ用のモード名。 */
    protected abstract String modeName();

    /**
     * H58: プラグインごとのデータ置き場 {@code <plugins の隣>/plugin-data/<id>/}。
     *
     * <p>プラグインのフォルダは入れ直し（更新）のたびに丸ごと置き換わるので、利用者が後から入れたもの
     * （学習済みモデルの差し替えなど）はここに置く。入れ直し・削除では消さない。
     */
    public Path dataDirFor(String id) {
        Path base = root.getParent() == null ? root : root.getParent();
        Path dir = base.resolve("plugin-data").resolve(id).normalize();
        if (!dir.startsWith(base.resolve("plugin-data"))) throw new IllegalArgumentException("invalid id: " + id);
        return dir;
    }

    @Override
    public List<PluginManifest> manifests() {
        List<PluginManifest> out = new ArrayList<>();
        for (Discovered d : discoverAll()) {
            out.add(toManifest(d.descriptor()));
        }
        return out;
    }

    @Override
    public Optional<byte[]> uiBundle(String id) {
        Optional<Discovered> found = discover(id);
        if (found.isEmpty()) return Optional.empty();
        Discovered d = found.get();
        String ui = d.descriptor().ui();
        if (ui == null || ui.isBlank()) return Optional.empty();
        // ui はフォルダ直下のファイル名に限定（パストラバーサル防止）。
        Path file = d.dir().resolve(ui).normalize();
        if (!file.startsWith(d.dir()) || !Files.isRegularFile(file)) {
            log.warn("[plugins] ui bundle not found or outside plugin dir: {}", file);
            return Optional.empty();
        }
        try {
            return Optional.of(Files.readAllBytes(file));
        } catch (IOException e) {
            log.warn("[plugins] failed to read ui bundle {}: {}", file, e.getMessage());
            return Optional.empty();
        }
    }

    /** id に一致するプラグインを探す（フォルダ実体経由なので id はパスに直結しない）。 */
    protected Optional<Discovered> discover(String id) {
        if (id == null || id.isBlank()) return Optional.empty();
        return discoverAll().stream().filter(d -> id.equals(d.descriptor().id())).findFirst();
    }

    /** root 直下の各フォルダを走査し、plugin.json を読めたものを返す。 */
    protected List<Discovered> discoverAll() {
        if (!enabled || !Files.isDirectory(root)) return List.of();
        List<Discovered> out = new ArrayList<>();
        try (Stream<Path> dirs = Files.list(root)) {
            for (Path dir : (Iterable<Path>) dirs.filter(Files::isDirectory)::iterator) {
                Path manifest = dir.resolve(MANIFEST_FILE);
                if (!Files.isRegularFile(manifest)) continue;
                // マネージャが無効化したプラグインは走査対象外（削除せず一時停止）。
                if (Files.isRegularFile(dir.resolve(DISABLED_MARKER))) continue;
                // 削除済み扱いの残骸も対象外（次回起動時に消える）。
                if (Files.isRegularFile(dir.resolve(UNINSTALL_PENDING_MARKER))) continue;
                try {
                    PluginDescriptor desc = mapper.readValue(manifest.toFile(), PluginDescriptor.class);
                    if (desc.id() == null || desc.id().isBlank()) {
                        log.warn("[plugins] skip {}: missing id", manifest);
                        continue;
                    }
                    out.add(new Discovered(dir, desc));
                } catch (IOException e) {
                    log.warn("[plugins] skip {}: {}", manifest, e.getMessage());
                }
            }
        } catch (IOException e) {
            log.warn("[plugins] failed to list {}: {}", root, e.getMessage());
        }
        return out;
    }

    /** ディスク記述 → 配信マニフェスト。UI があれば bundleUrl を API パスに向ける。 */
    private PluginManifest toManifest(PluginDescriptor d) {
        PluginManifest.Frontend fe = null;
        if (d.contributes() != null && !d.contributes().isEmpty()) {
            String bundleUrl = (d.ui() != null && !d.ui().isBlank())
                    ? "/api/plugins/" + d.id() + "/ui.js"
                    : null;
            fe = new PluginManifest.Frontend(bundleUrl, d.contributes());
        }
        PluginManifest.Backend be = (d.entrypoint() != null && !d.entrypoint().isBlank())
                ? new PluginManifest.Backend(d.entrypoint(), d.permissions())
                : null;
        // permissions は backend 面の有無に関わらず載せる（UI 完結プラグインでも強制できるように）。
        String category = d.category();
        if (category != null && !PluginManifest.KNOWN_CATEGORIES.contains(category)) {
            log.warn("[plugins] {}: unknown category '{}' (shown ungrouped)", d.id(), category);
            category = null;
        }
        List<AiToolSpec> tools = AiToolSpec.sanitize(d.aiTools(), d.permissions(),
                why -> log.warn("[plugins] {}: {}", d.id(), why));
        List<java.util.Map<String, Object>> skills = SkillSpec.sanitize(d.skills(), d.permissions(),
                why -> log.warn("[plugins] {}: {}", d.id(), why));
        NetworkSpec network = NetworkSpec.sanitize(d.network(), d.permissions(),
                why -> log.warn("[plugins] {}: {}", d.id(), why));
        List<PluginServiceSpec> services = PluginServiceSpec.sanitize(d.services(), d.callableBy(),
                why -> log.warn("[plugins] {}: {}", d.id(), why));
        java.util.Map<String, String> requires = null;
        try {
            requires = PluginServiceSpec.sanitizeRequires(d.requires());
        } catch (IllegalArgumentException e) {
            log.warn("[plugins] {}: requires ignored: {}", d.id(), e.getMessage());
        }
        // 呼ぶ権限が無ければ requires は配らない（権限の無いプラグインが呼べると誤解されないように）
        if (d.permissions() == null || !d.permissions().contains(PluginServiceSpec.CALL_PERMISSION)) requires = null;
        java.util.Map<String, String> enginesPlugins = d.engines() == null ? null : d.engines().plugins();
        List<ModelSpec> models = ModelSpec.sanitize(d.models(),
                why -> log.warn("[plugins] {}: {}", d.id(), why));
        return new PluginManifest(d.id(), d.name(), d.version(), fe, be, d.permissions(), category,
                tools.isEmpty() ? null : tools, skills.isEmpty() ? null : skills, network,
                services.isEmpty() ? null : services, services.isEmpty() ? null : d.callableBy(), requires,
                enginesPlugins == null || enginesPlugins.isEmpty() ? null : enginesPlugins,
                models.isEmpty() ? null : models);
    }

    /** 走査で見つかった 1 プラグイン（フォルダ + 記述）。 */
    protected record Discovered(Path dir, PluginDescriptor descriptor) {}
}
