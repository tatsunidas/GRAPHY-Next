/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.dicom.DicomController;
import com.vis.graphynext.dicom.DicomRemoteAeService;
import com.vis.graphynext.dicom.qr.QrStudyRow;
import com.vis.graphynext.settings.SettingsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * レシピの保存・検証と、照会（preview）。保存は設定のキー {@value #KEY}（JSON）。
 *
 * <p>キーは共通設定の側に置く（相手先 AE の一覧 {@code dicom.remoteAes} と同じ扱い。レシピは AE タイトルで相手を指すだけで、
 * DB フォルダごとのデータを持たない）。
 */
@Service
@Profile("standalone")
public class RecipeService {

    private static final Logger log = LoggerFactory.getLogger(RecipeService.class);

    public static final String KEY = "recipe.list";
    /** 1 回に扱う検査の上限。超えたら黙って切り詰めず too-many で止める。 */
    public static final int MAX_STUDIES = 20;
    static final int MAX_RECIPES = 50;
    static final int MAX_NAME = 60;
    private static final Pattern ID = Pattern.compile("rcp_[0-9a-f]{16}");
    private static final Pattern MODALITY = Pattern.compile("[A-Z0-9]{1,16}");
    private static final DateTimeFormatter DA = DateTimeFormatter.BASIC_ISO_DATE;
    private static final SecureRandom RANDOM = new SecureRandom();

    /** 画面へ返す固定の符号つきの失敗（HTTP の状態は {@link #status}）。 */
    public static final class RecipeException extends Exception {
        public final int status;

        RecipeException(int status, String code) {
            super(code);
            this.status = status;
        }
    }

    public record PreviewStudy(String studyUid, String patientName, String patientId, String studyDate,
                               List<String> modalities, Integer instances) {
    }

    public record Preview(List<PreviewStudy> studies, int total) {
    }

    /** 実行に使う、照会した検査と引き当てた AE。 */
    record Resolved(Recipe recipe, DicomController.RemoteAeDto source, DicomController.RemoteAeDto dest,
                    List<QrStudyRow> rows) {
    }

    private final SettingsService settings;
    private final DicomRemoteAeService remoteAes;
    private final ObjectMapper mapper;
    private final RecipeIo io;
    private final Clock clock;

    @Autowired
    public RecipeService(SettingsService settings, DicomRemoteAeService remoteAes, ObjectMapper mapper, RecipeIo io) {
        this(settings, remoteAes, mapper, io, Clock.systemDefaultZone());
    }

    RecipeService(SettingsService settings, DicomRemoteAeService remoteAes, ObjectMapper mapper, RecipeIo io,
                  Clock clock) {
        this.settings = settings;
        this.remoteAes = remoteAes;
        this.mapper = mapper;
        this.io = io;
        this.clock = clock;
    }

    public synchronized List<Recipe> list() {
        String json = settings.getAll().get(KEY);
        if (json == null || json.isBlank()) {
            return List.of();
        }
        try {
            return mapper.readValue(json, new TypeReference<List<Recipe>>() {
            });
        } catch (Exception e) {
            log.warn("設定 {} を解析できませんでした（空として扱う）: {}", KEY, e.toString());
            return List.of();
        }
    }

    public Recipe find(String id) {
        return id == null ? null : list().stream().filter(r -> id.equals(r.id())).findFirst().orElse(null);
    }

    /** 全置換。検証に通らなければ何も保存しない。 */
    public synchronized List<Recipe> replaceAll(List<Recipe> in) throws RecipeException {
        if (in == null) {
            throw new RecipeException(400, "invalid-request");
        }
        if (in.size() > MAX_RECIPES) {
            throw new RecipeException(400, "too-many-recipes");
        }
        Set<String> registered = new HashSet<>();
        remoteAes.list().forEach(a -> registered.add(a.aeTitle()));
        Set<String> ids = new HashSet<>();
        Set<String> names = new HashSet<>();
        List<Recipe> out = new ArrayList<>();
        for (Recipe r : in) {
            if (r == null) {
                throw new RecipeException(400, "invalid-request");
            }
            String name = r.name() == null ? "" : r.name().trim();
            if (name.isEmpty() || name.length() > MAX_NAME) {
                throw new RecipeException(400, "invalid-name");
            }
            if (!names.add(name)) {
                throw new RecipeException(400, "duplicate-name");
            }
            String id = r.id();
            if (id == null || id.isBlank()) {
                id = newId(ids);
            } else if (!ID.matcher(id).matches()) {
                throw new RecipeException(400, "invalid-id");
            }
            if (!ids.add(id)) {
                throw new RecipeException(400, "duplicate-id");
            }
            if (isBlank(r.sourceAet()) || isBlank(r.destAet())) {
                throw new RecipeException(400, "invalid-ae");
            }
            if (r.sourceAet().equals(r.destAet())) {
                throw new RecipeException(400, "source-equals-dest");
            }
            if (!registered.contains(r.sourceAet()) || !registered.contains(r.destAet())) {
                throw new RecipeException(400, "ae-not-registered");
            }
            String modality = r.modality() == null || r.modality().isBlank() ? null : r.modality().trim().toUpperCase();
            if (modality != null && !MODALITY.matcher(modality).matches()) {
                throw new RecipeException(400, "invalid-modality");
            }
            out.add(new Recipe(id, name, r.sourceAet(), r.destAet(), modality, validRange(r.dateRange()),
                    r.skipMcpConfirm()));
        }
        try {
            settings.putAll(Map.of(KEY, mapper.writeValueAsString(out)));
        } catch (Exception e) {
            throw new RecipeException(500, "save-failed");
        }
        return out;
    }

    private static Recipe.DateRange validRange(Recipe.DateRange d) throws RecipeException {
        if (d == null || d.kind() == null) {
            throw new RecipeException(400, "invalid-date-range");
        }
        return switch (d.kind()) {
            case "today", "yesterday", "any" -> new Recipe.DateRange(d.kind(), null);
            case "pastDays" -> {
                if (d.days() == null || d.days() < 1 || d.days() > 30) {
                    throw new RecipeException(400, "invalid-days");
                }
                yield new Recipe.DateRange("pastDays", d.days());
            }
            default -> throw new RecipeException(400, "invalid-date-range");
        };
    }

    private static boolean isBlank(String s) {
        return s == null || s.isBlank();
    }

    private static String newId(Set<String> taken) {
        String id;
        do {
            byte[] b = new byte[8];
            RANDOM.nextBytes(b);
            StringBuilder sb = new StringBuilder("rcp_");
            for (byte x : b) {
                sb.append(String.format("%02x", x));
            }
            id = sb.toString();
        } while (taken.contains(id));
        return id;
    }

    /** 検査日の条件を DICOM の範囲に直す。「過去 N 日」は今日を含めて N 日分。any は null。 */
    String studyDateRange(Recipe.DateRange d) {
        LocalDate today = LocalDate.now(clock);
        return switch (d.kind()) {
            case "today" -> today.format(DA) + "-" + today.format(DA);
            case "yesterday" -> today.minusDays(1).format(DA) + "-" + today.minusDays(1).format(DA);
            case "pastDays" -> today.minusDays(d.days() - 1L).format(DA) + "-" + today.format(DA);
            default -> null;
        };
    }

    /**
     * レシピを引き当てて照会する（データは動かさない）。
     *
     * @throws RecipeException 404 unknown-recipe／409 destination-missing・too-many・no-studies／502 query-failed
     */
    Resolved resolve(String id) throws RecipeException {
        Recipe r = find(id);
        if (r == null) {
            throw new RecipeException(404, "unknown-recipe");
        }
        DicomController.RemoteAeDto source = null;
        DicomController.RemoteAeDto dest = null;
        for (DicomController.RemoteAeDto a : remoteAes.list()) {
            if (a.aeTitle().equals(r.sourceAet())) {
                source = a;
            }
            if (a.aeTitle().equals(r.destAet())) {
                dest = a;
            }
        }
        if (source == null || dest == null) {
            throw new RecipeException(409, "destination-missing");
        }
        List<QrStudyRow> rows;
        try {
            rows = io.find(source, studyDateRange(r.dateRange()), r.modality());
        } catch (IOException e) {
            log.warn("レシピの照会に失敗 ({})", e.getClass().getSimpleName());
            throw new RecipeException(502, "query-failed");
        }
        if (rows.size() > MAX_STUDIES) {
            throw new RecipeException(409, "too-many");
        }
        if (rows.isEmpty()) {
            throw new RecipeException(409, "no-studies");
        }
        return new Resolved(r, source, dest, rows);
    }

    public Preview preview(String id) throws RecipeException {
        Resolved res = resolve(id);
        List<PreviewStudy> studies = res.rows().stream().map(q -> new PreviewStudy(q.studyInstanceUid(),
                q.patientName(), q.patientId(), q.studyDate(),
                new ArrayList<>(DimseRecipeIo.modalitySet(q.modality())),
                q.numberOfStudyRelatedInstances() > 0 ? q.numberOfStudyRelatedInstances() : null)).toList();
        return new Preview(studies, studies.size());
    }
}
