/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.vis.graphynext.settings.SettingsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;

/**
 * 設定済みの相手先 AE の一覧。application.yml の {@code graphy.dicom.remote-aes}（運用配布の既定値）と、
 * Settings(H2) に GUI から保存された分（{@link DicomController#REMOTE_AES_KEY}）を<b>マージ</b>する。
 * AE タイトルが重複したら Settings 側が上書きする。
 *
 * <p>送信先の選択肢（{@code GET /api/dicom/remote-aes}）と、他端末からの検索を受け付ける相手の
 * 許可リスト（{@link DicomQrAccess}）が、同じ一覧を見るためにここへ集めてある。
 */
@Service
public class DicomRemoteAeService {

    private static final Logger log = LoggerFactory.getLogger(DicomRemoteAeService.class);

    private final DicomProperties props;
    private final SettingsService settings;
    private final ObjectMapper mapper;

    public DicomRemoteAeService(DicomProperties props, SettingsService settings, ObjectMapper mapper) {
        this.props = props;
        this.settings = settings;
        this.mapper = mapper;
    }

    /** 書き出しファイルの種類の名前。 */
    public static final String EXPORT_FORMAT = "graphy-next-dicom-nodes";

    /** 取り込みで見つかった不正。index は一覧の何番目か、field は項目名、reason は理由のコード。 */
    public record NodeProblem(int index, String field, String reason) {
    }

    public record ImportResult(int added, int updated) {
    }

    /** 取り込みの一覧に不正があった（何も反映していない）。 */
    public static final class InvalidNodesException extends RuntimeException {
        private final List<NodeProblem> problems;

        public InvalidNodesException(List<NodeProblem> problems) {
            super("invalid-nodes");
            this.problems = problems;
        }

        public List<NodeProblem> problems() {
            return problems;
        }
    }

    /** 送信・疎通確認の相手（AE タイトル・ホスト・ポートが一致する接続先）の通信パラメータ。無ければ既定。 */
    public DicomNetProfile netFor(String host, int port, String aeTitle) {
        for (DicomController.RemoteAeDto a : list()) {
            if (a.net() != null && a.port() == port && a.host() != null && a.host().equalsIgnoreCase(host)
                    && a.aeTitle() != null && a.aeTitle().equals(aeTitle)) {
                return a.net();
            }
        }
        return DicomNetProfile.DEFAULT;
    }

    /** 取り込む一覧の検査。不正が無ければ空。 */
    public static List<NodeProblem> validate(List<DicomController.RemoteAeDto> nodes) {
        List<NodeProblem> out = new ArrayList<>();
        if (nodes == null || nodes.isEmpty()) {
            out.add(new NodeProblem(-1, "nodes", "empty"));
            return out;
        }
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (int i = 0; i < nodes.size(); i++) {
            DicomController.RemoteAeDto n = nodes.get(i);
            if (n == null) {
                out.add(new NodeProblem(i, "node", "missing"));
                continue;
            }
            String aet = n.aeTitle();
            if (aet == null || aet.isBlank()) {
                out.add(new NodeProblem(i, "aeTitle", "required"));
            } else if (aet.length() > 16 || aet.chars().anyMatch(c -> c < 0x20 || c == 0x7F || c == '\\')) {
                out.add(new NodeProblem(i, "aeTitle", "invalid"));
            } else if (!seen.add(aet)) {
                out.add(new NodeProblem(i, "aeTitle", "duplicate"));
            }
            String host = n.host();
            if (host == null || host.isBlank()) {
                out.add(new NodeProblem(i, "host", "required"));
            } else if (host.length() > 253 || host.chars().anyMatch(Character::isWhitespace)) {
                out.add(new NodeProblem(i, "host", "invalid"));
            }
            if (n.port() < 1 || n.port() > 65535) {
                out.add(new NodeProblem(i, "port", "outOfRange"));
            }
            if (n.net() != null) {
                for (String f : n.net().problems()) {
                    out.add(new NodeProblem(i, f, "outOfRange"));
                }
            }
        }
        return out;
    }

    /**
     * 接続先の一覧を取り込む。AE タイトルが同じ保存済みのものは上書き、無いものは追加。検査に通らない行が
     * 1 つでもあれば、何も反映せずに {@link InvalidNodesException}。
     */
    public synchronized ImportResult importNodes(List<DicomController.RemoteAeDto> nodes)
            throws com.fasterxml.jackson.core.JsonProcessingException {
        List<NodeProblem> problems = validate(nodes);
        if (!problems.isEmpty()) {
            throw new InvalidNodesException(problems);
        }
        LinkedHashMap<String, DicomController.RemoteAeDto> stored = new LinkedHashMap<>();
        String json = settings.getAll().get(DicomController.REMOTE_AES_KEY);
        if (json != null && !json.isBlank()) {
            for (DicomController.RemoteAeDto a : mapper.readValue(json,
                    new TypeReference<List<DicomController.RemoteAeDto>>() {
                    })) {
                if (a.aeTitle() != null && !a.aeTitle().isBlank()) {
                    stored.put(a.aeTitle(), a);
                }
            }
        }
        int added = 0;
        int updated = 0;
        for (DicomController.RemoteAeDto n : nodes) {
            if (stored.put(n.aeTitle(), n) == null) {
                added++;
            } else {
                updated++;
            }
        }
        settings.putAll(java.util.Map.of(DicomController.REMOTE_AES_KEY,
                mapper.writeValueAsString(new ArrayList<>(stored.values()))));
        return new ImportResult(added, updated);
    }

    public List<DicomController.RemoteAeDto> list() {
        LinkedHashMap<String, DicomController.RemoteAeDto> byAet = new LinkedHashMap<>();
        for (DicomProperties.RemoteAe a : props.getRemoteAes()) {
            if (a.getAeTitle() != null && !a.getAeTitle().isBlank()) {
                byAet.put(a.getAeTitle(),
                        new DicomController.RemoteAeDto(a.getAeTitle(), a.getHost(), a.getPort(), a.isTls(), a.getFind()));
            }
        }
        String json = settings.getAll().get(DicomController.REMOTE_AES_KEY);
        if (json != null && !json.isBlank()) {
            try {
                List<DicomController.RemoteAeDto> stored = mapper.readValue(json,
                        new TypeReference<List<DicomController.RemoteAeDto>>() {
                        });
                for (DicomController.RemoteAeDto a : stored) {
                    if (a.aeTitle() != null && !a.aeTitle().isBlank()) {
                        byAet.put(a.aeTitle(), a); // Settings 保存分が YAML を上書き
                    }
                }
            } catch (Exception e) {
                log.warn("Settings の {} を解析できませんでした（無視）: {}", DicomController.REMOTE_AES_KEY, e.toString());
            }
        }
        return new ArrayList<>(byAet.values());
    }
}
