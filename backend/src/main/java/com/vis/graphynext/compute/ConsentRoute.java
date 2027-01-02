/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.Set;

/**
 * 同意がどう決まったか（監査ログの承認・取り消しの行に残す）。main が自分の同意の窓で測った値。
 *
 * @param via     button＝窓のボタン／timeout＝時間切れ／closed＝窓を閉じた。分からなければ unknown
 * @param shownMs 窓を表示していた時間。表示していない・分からないときは null（0 で埋めない）
 */
public record ConsentRoute(String via, Long shownMs) {

    private static final Set<String> KNOWN = Set.of("button", "timeout", "closed");
    static final ConsentRoute UNKNOWN = new ConsentRoute("unknown", null);

    public ConsentRoute {
        via = via != null && KNOWN.contains(via) ? via : "unknown";
        shownMs = shownMs != null && shownMs >= 0 ? shownMs : null;
    }

    ObjectNode addTo(ObjectNode line) {
        line.put("via", via);
        if (shownMs != null) {
            line.put("shownMs", shownMs);
        }
        return line;
    }
}
