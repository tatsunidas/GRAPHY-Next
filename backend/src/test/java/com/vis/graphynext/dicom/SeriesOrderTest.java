package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;

/** シリーズ一覧の既定の並び: 番号の昇順・番号なし（null）は 0 と同じ扱い・同値は SeriesInstanceUID で決める。入力の順に依らない。 */
class SeriesOrderTest {

    private static SeriesDto s(String uid, Integer n) {
        return new SeriesDto(uid, "CT", n, null, null, 1);
    }

    private static List<String> uids(List<SeriesDto> l) {
        return l.stream().map(SeriesDto::seriesInstanceUid).collect(Collectors.toList());
    }

    @Test
    void numberAscending_missingCountsAsZero_tiesByUid() {
        List<SeriesDto> in = new ArrayList<>(List.of(s("1.9", null), s("1.5", 2), s("1.3", 2), s("1.8", 10), s("1.2", null), s("1.7", 1)));
        in.sort(SeriesDto.DEFAULT_ORDER);
        assertEquals(List.of("1.2", "1.9", "1.7", "1.3", "1.5", "1.8"), uids(in));
    }

    @Test
    void nullAndZeroAreTheSame_soStandaloneAndWebAgree() {
        // standalone は番号なしを 0 で保存し、web・QR は null で返す。同じ位置に並ぶこと
        List<SeriesDto> standalone = new ArrayList<>(List.of(s("x", 5), s("m", 0), s("c", 0)));
        List<SeriesDto> remote = new ArrayList<>(List.of(s("x", 5), s("m", null), s("c", null)));
        standalone.sort(SeriesDto.DEFAULT_ORDER);
        remote.sort(SeriesDto.DEFAULT_ORDER);
        assertEquals(uids(standalone), uids(remote));
    }

    @Test
    void sameResultForEveryInputOrder() {
        List<SeriesDto> base = List.of(s("a", 3), s("b", null), s("c", 3), s("d", null), s("e", 1));
        List<String> expected = null;
        for (int seed = 0; seed < 30; seed++) {
            List<SeriesDto> l = new ArrayList<>(base);
            Collections.shuffle(l, new java.util.Random(seed));
            l.sort(SeriesDto.DEFAULT_ORDER);
            if (expected == null) {
                expected = uids(l);
            }
            assertEquals(expected, uids(l), "seed=" + seed);
        }
        assertEquals(List.of("b", "d", "e", "a", "c"), expected);
    }
}
