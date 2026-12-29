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
 * 確認は、確認した時の版と重みのハッシュに対するもので、どちらかが変われば未確認になる。
 */
@Service
public class AiModelService {

    public enum Status { CONFIRMED, NONCOMMERCIAL, UNCONFIRMED }

    /** 施設設定「商用可と確認済みだけ使う」。既定オフ。 */
    public static final String CONFIRMED_ONLY_KEY = "aiModel.confirmedOnly";

    /** 利用者の確認。{@code PUT /api/settings} からは書けない（{@code SettingsController}）。 */
    public static final String CONFIRM_PREFIX = "aiModel.confirm.";

    private static final Logger log = LoggerFactory.getLogger(AiModelService.class);

    record Confirmation(Status status, String termsLocation, String version, String weightsSha256, Instant at,
                        String by) {
    }

    /** @param changedSinceConfirmation 確認した版・重みと違うので未確認に戻っている */
    public record Model(String pluginId, String pluginName, ModelSpec model, Status status, String termsLocation,
                        Instant confirmedAt, String confirmedBy, boolean changedSinceConfirmation,
                        boolean selectable) {
    }

    public record Ledger(boolean confirmedOnly, List<Model> models) {
    }

    public record Check(boolean allowed, boolean registered, Status status, boolean confirmedOnly) {
    }

    public record ConfirmRequest(String pluginId, String name, String version, String weightsSha256, Status status,
                                 String termsLocation) {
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
        for (PluginManifest p : plugins.manifests()) {
            for (ModelSpec m : p.models() == null ? List.<ModelSpec>of() : p.models()) {
                out.add(model(p, m, all, only));
            }
        }
        return new Ledger(only, out);
    }

    /**
     * そのモデルを使ってよいか。版・ハッシュを渡すと、申告ではなく渡した値（実際に使うもの）で照合する。
     * 設定がオフなら常に許可。オンなら、登録があり確認済みのものだけ。
     */
    public Check check(String pluginId, String name, String version, String weightsSha256) {
        Map<String, String> all = settings.getAll();
        boolean only = confirmedOnly(all);
        for (PluginManifest p : plugins.manifests()) {
            if (!p.id().equals(pluginId) || p.models() == null) {
                continue;
            }
            for (ModelSpec m : p.models()) {
                if (!m.name().equals(name)) {
                    continue;
                }
                Model row = model(p, m, all, only);
                Status status = row.status();
                boolean other = (version != null && !version.equals(m.version()))
                        || (weightsSha256 != null && !weightsSha256.equalsIgnoreCase(m.weightsSha256()));
                if (other && status == Status.CONFIRMED) {
                    status = Status.UNCONFIRMED;
                }
                return new Check(!only || status == Status.CONFIRMED, true, status, only);
            }
        }
        return new Check(!only, false, Status.UNCONFIRMED, only);
    }

    /** 利用者の操作。{@code UNCONFIRMED} は確認を取り下げる。 */
    public synchronized void confirm(ConfirmRequest req) {
        if (req == null || req.status() == null) {
            throw new IllegalArgumentException("status は必須です");
        }
        ModelSpec m = plugins.manifests().stream()
                .filter(p -> p.id().equals(req.pluginId()) && p.models() != null)
                .flatMap(p -> p.models().stream())
                .filter(x -> x.name().equals(req.name()))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("そのモデルは登録されていません"));
        String key = key(req.pluginId(), m.name());
        if (req.status() == Status.UNCONFIRMED) {
            settings.deleteKeys(List.of(key));
            return;
        }
        // 画面を開いたあとでプラグインが更新されたら、読んでいない版を確認済みにしない
        if (!m.version().equals(req.version()) || !Objects.equals(m.weightsSha256(), lower(req.weightsSha256()))) {
            throw new IllegalArgumentException("モデルの版か重みが変わっています。一覧を読み直してください");
        }
        String terms = req.termsLocation() == null ? "" : req.termsLocation().strip();
        if (req.status() == Status.CONFIRMED && terms.isEmpty()) {
            throw new IllegalArgumentException("確認済みにするには条文の場所が必要です");
        }
        if (terms.length() > 1000) {
            throw new IllegalArgumentException("条文の場所は 1000 文字までです");
        }
        if (key.length() > 200) {
            throw new IllegalArgumentException("プラグイン id とモデル名が長すぎて保存できません");
        }
        try {
            settings.putAll(Map.of(key, mapper.writeValueAsString(new Confirmation(req.status(),
                    terms.isEmpty() ? null : terms, m.version(), m.weightsSha256(), Instant.now(),
                    OperatorProfile.from(settings.getAll()).name()))));
        } catch (JsonProcessingException e) {
            throw new IllegalStateException(e);
        }
    }

    public void setConfirmedOnly(boolean value) {
        settings.putAll(Map.of(CONFIRMED_ONLY_KEY, Boolean.toString(value)));
    }

    private static boolean confirmedOnly(Map<String, String> all) {
        return Boolean.parseBoolean(all.get(CONFIRMED_ONLY_KEY));
    }

    private Model model(PluginManifest p, ModelSpec m, Map<String, String> all, boolean only) {
        Confirmation c = read(all.get(key(p.id(), m.name())));
        boolean changed = c != null
                && !(m.version().equals(c.version()) && Objects.equals(m.weightsSha256(), c.weightsSha256()));
        Status status = c != null && !changed ? c.status()
                : m.nonCommercial() ? Status.NONCOMMERCIAL : Status.UNCONFIRMED;
        Confirmation valid = changed ? null : c;
        return new Model(p.id(), p.name(), m, status, valid == null ? null : valid.termsLocation(),
                valid == null ? null : valid.at(), valid == null ? null : valid.by(), changed,
                !only || status == Status.CONFIRMED);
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

    private static String key(String pluginId, String name) {
        return CONFIRM_PREFIX + pluginId + "/" + name;
    }

    private static String lower(String s) {
        return s == null || s.isBlank() ? null : s.toLowerCase(java.util.Locale.ROOT);
    }
}
