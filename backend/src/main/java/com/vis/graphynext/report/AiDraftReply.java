/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.report;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.util.ArrayList;
import java.util.List;

/**
 * 外部 AI の返答を読み、文ごとの根拠（送った画像の番号と、画像内の枠）が実在するかを確かめる。
 * 確かめるのは実在だけで、所見が正しいかは確かめない。
 *
 * <p>形: {@code {"sentences":[{"text":"...","image":1,"box":[左,上,右,下]}]}}。画像は送った順に 1 始まり、
 * 枠は画像の左上を (0,0)、右下を (1000,1000) とする。
 */
final class AiDraftReply {

    static final double SCALE = 1000;
    /** 暴走した返答で画面と記録を膨らませないための上限。 */
    static final int MAX_SENTENCES = 100;
    static final int MAX_TEXT = 2000;

    enum Problem { NO_EVIDENCE, NO_SUCH_IMAGE, OUT_OF_RANGE }

    /** @param image 返答が示した画像の番号（無ければ null） @param box 確かめられた枠だけ（それ以外は null） */
    record Sentence(int index, String text, Integer image, double[] box, Problem problem) {
    }

    private AiDraftReply() {
    }

    /** 決まった形でなければ空。 */
    static List<Sentence> parse(ObjectMapper mapper, String reply, int imageCount) {
        if (reply == null) {
            return List.of();
        }
        int from = reply.indexOf('{');
        int to = reply.lastIndexOf('}');
        if (from < 0 || to <= from) {
            return List.of();
        }
        JsonNode list;
        try {
            list = mapper.readTree(reply.substring(from, to + 1)).get("sentences");
        } catch (JsonProcessingException e) {
            return List.of();
        }
        if (list == null || !list.isArray()) {
            return List.of();
        }
        List<Sentence> out = new ArrayList<>();
        for (JsonNode s : list) {
            if (out.size() >= MAX_SENTENCES) {
                break;
            }
            String text = clean(s.path("text").isTextual() ? s.path("text").asText() : "");
            if (!text.isEmpty()) {
                out.add(verify(out.size(), text, s.get("image"), s.get("box"), imageCount));
            }
        }
        return out;
    }

    /** 1 文を 1 行の文章にする。本文に入れたとき、見出し・画像の読み込み・HTML にならないように。 */
    static String clean(String raw) {
        String t = raw.replaceAll("[\\s\\p{Cntrl}]+", " ").strip()
                .replaceFirst("^(?:[#>]+\\s*)+", "")
                .replace("![", "[")
                .replace("<", "＜");
        return t.length() <= MAX_TEXT ? t : t.substring(0, MAX_TEXT);
    }

    private static Sentence verify(int index, String text, JsonNode image, JsonNode box, int imageCount) {
        if (image == null || image.isNull()) {
            return new Sentence(index, text, null, null, Problem.NO_EVIDENCE);
        }
        Integer n = image.isIntegralNumber() && image.canConvertToInt() ? image.intValue() : null;
        if (n == null || n < 1 || n > imageCount) {
            return new Sentence(index, text, n, null, Problem.NO_SUCH_IMAGE);
        }
        if (box == null || !box.isArray() || box.size() != 4) {
            return new Sentence(index, text, n, null, Problem.NO_EVIDENCE);
        }
        double[] b = new double[4];
        for (int i = 0; i < 4; i++) {
            if (!box.get(i).isNumber()) {
                return new Sentence(index, text, n, null, Problem.OUT_OF_RANGE);
            }
            b[i] = box.get(i).asDouble();
            if (!(b[i] >= 0 && b[i] <= SCALE)) {
                return new Sentence(index, text, n, null, Problem.OUT_OF_RANGE);
            }
        }
        if (b[0] >= b[2] || b[1] >= b[3]) {
            return new Sentence(index, text, n, null, Problem.OUT_OF_RANGE);
        }
        return new Sentence(index, text, n, b, null);
    }
}
