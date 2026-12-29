/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.aimodel;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.plugin.ModelSpec;
import com.vis.graphynext.plugin.PluginManifest;
import com.vis.graphynext.plugin.PluginRegistry;
import com.vis.graphynext.settings.OperatorProfile;
import com.vis.graphynext.settings.SettingsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Objects;

/**
 * モデル台帳。一覧は入っているプラグインの申告から作り、利用者の確認だけを設定に保存する。
 * 確認は（プラグイン id・モデル id・版）ごとで、重みのハッシュが変わっても未確認になる。
 */
@Service
public class AiModelService {

    public enum Status { CONFIRMED, NONCOMMERCIAL, UNCONFIRMED }

    /** 施設設定「商用可と確認済みだけ使う」。既定オフ。 */
    public static final String CONFIRMED_ONLY_KEY = "aiModel.confirmedOnly";

    /** 利用者の確認。{@code PUT /api/settings} からは書けない（{@code SettingsController}）。 */
    public static final String CONFIRM_PREFIX = "aiModel.confirm.";

    /** 本体自身が使うモデル（AI の下書き）の台帳上の持ち主。プラグイン id に使えない文字で区別する。 */
    public static final String HOST_ID = "@host";
    private static final String HOST_SEEN_PREFIX = "aiModel.host.";
    private static final String HOST_VERSION = "api";

    private static final Logger log = LoggerFactory.getLogger(AiModelService.class);

    record Confirmation(Status status, String termsLocation, String weightsSha256, Instant at, String by) {
    }

    /** @param changedSinceConfirmation 前に確認した版・重みと違うので未確認に戻っている */
    public record Model(String pluginId, String pluginName, String modelId, String name, String version,
                        List<String> capabilities, String weightsSha256, String weightsLicense, String codeLicense,
                        List<String> modalities, String inputs, String gpu, List<String> outputs, String trainingData,
                        boolean nonCommercial, Status status, String termsLocation, Instant confirmedAt,
                        String confirmedBy, boolean changedSinceConfirmation, boolean selectable) {
    }

    public record Ledger(boolean confirmedOnly, List<Model> models) {
    }

    public record Check(boolean allowed, boolean registered, Status status, boolean confirmedOnly) {
    }

    public record ConfirmRequest(String pluginId, String modelId, String version, String weightsSha256, Status status,
                                 String termsLocation) {
    }

    /** プラグインが実行の要求に付ける、使うモデルの申告。 */
    public record Declaration(String modelId, String version, String weightsSha256) {
    }

    /** 申告と、この PC の確認状態。同意の窓にそのまま出す。{@code registered} でないものは台帳に無い。 */
    public record Declared(String modelId, String name, String version, Status status, boolean registered,
                           boolean confirmedOnly, boolean allowed) {
    }

    /** 申告の形がおかしい。 */
    public static final class BadDeclaration extends IllegalArgumentException {
        BadDeclaration() {
            super("モデルの申告が正しくありません（modelId と version が必須、weightsSha256 は 16 進 64 文字）");
        }
    }

    private final PluginRegistry plugins;
    private final SettingsService settings;
    private final ObjectMapper mapper = new ObjectMapper().findAndRegisterModules();

    public AiModelService(PluginRegistry plugins, SettingsService settings) {
        this.plugins = plugins;
        this.settings = settings;
    }

    public Ledger ledger() {
        Map<String, String> all = settings.getAll();
        boolean only = confirmedOnly(all);
        List<Model> out = new ArrayList<>();
        for (Owner p : owners(all)) {
            for (ModelSpec m : p.models()) {
                out.add(model(p, m, all, only));
            }
        }
        return new Ledger(only, out);
    }

    /**
     * そのモデルを使ってよいか。重みのハッシュを渡すと、申告ではなく渡した値（実際に使うもの）で照合する。
     * 設定がオフなら常に許可。オンなら、登録があり確認済みのものだけ。
     */
    public Check check(String pluginId, String modelId, String version, String weightsSha256) {
        Map<String, String> all = settings.getAll();
        boolean only = confirmedOnly(all);
        for (Owner p : owners(all)) {
            if (!p.id().equals(pluginId)) {
                continue;
            }
            for (ModelSpec m : p.models()) {
                if (!m.id().equals(modelId) || !m.version().equals(version)) {
                    continue;
                }
                Status status = model(p, m, all, only).status();
                if (status == Status.CONFIRMED && lower(weightsSha256) != null
                        && !lower(weightsSha256).equals(m.weightsSha256())) {
                    status = Status.UNCONFIRMED;
                }
                return new Check(!only || status == Status.CONFIRMED, true, status, only);
            }
        }
        return new Check(!only, false, Status.UNCONFIRMED, only);
    }

    /** 実行の要求に付いた申告を確かめる。申告どおりのモデルが実際に使われるかは確かめない。 */
    public Declared declare(String pluginId, Declaration d) {
        if (d.modelId() == null || d.modelId().isBlank() || d.modelId().length() > 64
                || d.version() == null || d.version().isBlank() || d.version().length() > 64
                || (d.weightsSha256() != null && !d.weightsSha256().matches("[0-9a-fA-F]{64}"))) {
            throw new BadDeclaration();
        }
        Check c = check(pluginId, d.modelId(), d.version(), d.weightsSha256());
        String name = plugins.manifests().stream()
                .filter(p -> p.id().equals(pluginId) && p.models() != null)
                .flatMap(p -> p.models().stream())
                .filter(m -> m.id().equals(d.modelId()) && m.version().equals(d.version()))
                .map(ModelSpec::name)
                .findFirst().orElse(d.modelId());
        return new Declared(d.modelId(), name, d.version(), c.status(), c.registered(), c.confirmedOnly(), c.allowed());
    }

    /** 利用者の操作。{@code UNCONFIRMED} は確認を取り下げる。 */
    public synchronized void confirm(ConfirmRequest req) {
        if (req == null || req.status() == null) {
            throw new IllegalArgumentException("status は必須です");
        }
        // 画面を開いたあとでプラグインが更新されたら、読んでいない版を確認済みにしない
        ModelSpec m = owners(settings.getAll()).stream()
                .filter(p -> p.id().equals(req.pluginId()))
                .flatMap(p -> p.models().stream())
                .filter(x -> x.id().equals(req.modelId()) && x.version().equals(req.version()))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("そのモデルの版は登録されていません。一覧を読み直してください"));
        String key = key(req.pluginId(), m.id(), m.version());
        if (req.status() == Status.UNCONFIRMED) {
            settings.deleteKeys(List.of(key));
            return;
        }
        if (!Objects.equals(m.weightsSha256(), lower(req.weightsSha256()))) {
            throw new IllegalArgumentException("モデルの重みが変わっています。一覧を読み直してください");
        }
        String terms = req.termsLocation() == null ? "" : req.termsLocation().strip();
        if (req.status() == Status.CONFIRMED && terms.isEmpty()) {
            throw new IllegalArgumentException("確認済みにするには条文の場所が必要です");
        }
        if (terms.length() > 1000) {
            throw new IllegalArgumentException("条文の場所は 1000 文字までです");
        }
        if (key.length() > 200) {
            throw new IllegalArgumentException("プラグイン id・モデル id・版が長すぎて保存できません");
        }
        try {
            settings.putAll(Map.of(key, mapper.writeValueAsString(new Confirmation(req.status(),
                    terms.isEmpty() ? null : terms, m.weightsSha256(), Instant.now(),
                    OperatorProfile.from(settings.getAll()).name()))));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    /**
     * 本体が外部の AI に使うモデル（提供元の設定で決まる）。台帳に載せて、利用者が確認できるようにしてから判定する。
     * 「確認済みだけ使う」がオフなら常に許可。
     */
    public synchronized Declared checkHostModel(String providerId, String providerLabel, String model) {
        if (providerId == null || !providerId.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}") || model == null
                || !model.matches("[A-Za-z0-9._:/-]{1,120}")) {
            throw new BadDeclaration();
        }
        String modelId = providerId + ":" + model.replace('/', '~');
        String label = providerLabel == null || providerLabel.isBlank() ? providerId : providerLabel.strip();
        String name = (label.length() > 64 ? label.substring(0, 64) : label) + " / " + model;
        if (!name.equals(settings.getAll().get(HOST_SEEN_PREFIX + modelId))) {
            settings.putAll(Map.of(HOST_SEEN_PREFIX + modelId, name));
        }
        Check c = check(HOST_ID, modelId, HOST_VERSION, null);
        return new Declared(modelId, name, HOST_VERSION, c.status(), c.registered(), c.confirmedOnly(), c.allowed());
    }

    private record Owner(String id, String name, List<ModelSpec> models) {
    }

    private List<Owner> owners(Map<String, String> all) {
        List<Owner> out = new ArrayList<>();
        for (PluginManifest p : plugins.manifests()) {
            if (p.models() != null) {
                out.add(new Owner(p.id(), p.name(), p.models()));
            }
        }
        List<ModelSpec> host = all.entrySet().stream()
                .filter(e -> e.getKey().startsWith(HOST_SEEN_PREFIX))
                .sorted(Map.Entry.comparingByKey())
                .map(e -> new ModelSpec(e.getKey().substring(HOST_SEEN_PREFIX.length()), e.getValue(), HOST_VERSION,
                        List.of(), null, null, null, null, null, null, null, null, false))
                .toList();
        if (!host.isEmpty()) {
            out.add(new Owner(HOST_ID, "GRAPHY-Next", host));
        }
        return out;
    }

    public void setConfirmedOnly(boolean value) {
        settings.putAll(Map.of(CONFIRMED_ONLY_KEY, Boolean.toString(value)));
    }

    private static boolean confirmedOnly(Map<String, String> all) {
        return Boolean.parseBoolean(all.get(CONFIRMED_ONLY_KEY));
    }

    private Model model(Owner p, ModelSpec m, Map<String, String> all, boolean only) {
        Confirmation c = read(all.get(key(p.id(), m.id(), m.version())));
        boolean changed = c != null
                ? !Objects.equals(m.weightsSha256(), c.weightsSha256())
                : confirmedOtherVersion(p, m.id(), all);
        Confirmation valid = changed ? null : c;
        Status status = valid != null ? valid.status()
                : m.nonCommercial() ? Status.NONCOMMERCIAL : Status.UNCONFIRMED;
        return new Model(p.id(), p.name(), m.id(), m.name(), m.version(), m.capabilities(), m.weightsSha256(),
                m.weightsLicense(), m.codeLicense(), m.modalities(), m.inputs(), m.gpu(), m.outputs(),
                m.trainingData(), m.nonCommercial(), status, valid == null ? null : valid.termsLocation(),
                valid == null ? null : valid.at(), valid == null ? null : valid.by(), changed,
                !only || status == Status.CONFIRMED);
    }

    /** 今は申告されていない版に確認の記録がある（＝版が替わった）。 */
    private static boolean confirmedOtherVersion(Owner p, String modelId, Map<String, String> all) {
        String prefix = CONFIRM_PREFIX + p.id() + "/" + modelId + "/";
        return all.keySet().stream().filter(k -> k.startsWith(prefix))
                .anyMatch(k -> p.models().stream().noneMatch(
                        x -> x.id().equals(modelId) && k.equals(prefix + x.version())));
    }

    private Confirmation read(String json) {
        if (json == null) {
            return null;
        }
        try {
            return mapper.readValue(json, Confirmation.class);
        } catch (JsonProcessingException e) {
            log.warn("モデルの確認の記録を読めません（未確認として扱います）: {}", e.getOriginalMessage());
            return null;
        }
    }

    private static String key(String pluginId, String modelId, String version) {
        return CONFIRM_PREFIX + pluginId + "/" + modelId + "/" + version;
    }

    private static String lower(String s) {
        return s == null || s.isBlank() ? null : s.toLowerCase(java.util.Locale.ROOT);
    }
}
