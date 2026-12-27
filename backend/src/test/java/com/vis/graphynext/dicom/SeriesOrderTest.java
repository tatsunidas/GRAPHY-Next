package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.stream.Collectors;

import org.junit.jupiter.api.Test;

/** シリーズ一覧の既定の並び: 番号の昇順・番号なしは末尾・同値は SeriesInstanceUID で決める。入力の順に依らない。 */
class SeriesOrderTest {

    private static SeriesDto s(String uid, Integer n) {
        return new SeriesDto(uid, "CT", n, null, null, 1);
    }

    private static List<String> uids(List<SeriesDto> l) {
        return l.stream().map(SeriesDto::seriesInstanceUid).collect(Collectors.toList());
    }

    @Test
    void numberAscending_missingLast_tiesByUid() {
        List<SeriesDto> in = new ArrayList<>(List.of(s("1.9", null), s("1.5", 2), s("1.3", 2), s("1.8", 10), s("1.2", null), s("1.7", 1)));
        in.sort(SeriesDto.DEFAULT_ORDER);
        assertEquals(List.of("1.7", "1.3", "1.5", "1.8", "1.2", "1.9"), uids(in));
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
        assertEquals(List.of("e", "a", "c", "b", "d"), expected);
    }
}
