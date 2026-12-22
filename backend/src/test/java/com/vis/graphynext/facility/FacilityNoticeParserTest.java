package com.vis.graphynext.facility;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

class FacilityNoticeParserTest {

    private static String doc(String notices) {
        return "{\"schemaVersion\":1,\"groups\":[],\"notices\":" + notices + "}";
    }

    private static String n(String id, String start, String end) {
        return "{\"id\":\"" + id + "\",\"severity\":\"maintenance\",\"title\":\"t\",\"start\":\"" + start + "\",\"end\":\"" + end + "\"}";
    }

    @Test
    void offsetsAreReadAsTheSameInstantAcrossMidnight() {
        var r = FacilityConfigParser.parse(doc("[" + n("a", "2026-12-01T22:00:00+09:00", "2026-12-02T02:00:00+09:00") + ","
                + n("b", "2026-12-01T13:00Z", "2026-12-01T17:00:00.000Z") + "]"));
        assertTrue(r.ok());
        var list = r.config().notices();
        assertEquals(Instant.parse("2026-12-01T13:00:00Z").toEpochMilli(), list.get(0).startMs());
        assertEquals(list.get(0).startMs(), list.get(1).startMs());
        assertEquals(list.get(0).endMs(), list.get(1).endMs());
    }

    @Test
    void onlyTheBrokenNoticeIsDropped() {
        String ok = n("ok", "2026-12-01T00:00Z", "2026-12-02T00:00Z");
        var r = FacilityConfigParser.parse(doc("["
                + n("local", "2026-12-01T22:00:00", "2026-12-02T02:00:00+09:00") + ","
                + n("nodate", "2026-02-30T00:00Z", "2026-03-02T00:00Z") + ","
                + n("order", "2026-12-02T00:00Z", "2026-12-02T00:00Z") + ","
                + "{\"id\":\"link\",\"severity\":\"info\",\"title\":\"t\",\"forced\":true,\"links\":[{\"title\":\"x\",\"url\":\"http://a.example/\"}]},"
                + ok + "," + ok + ","
                + "{\"id\":\"nostart\",\"severity\":\"info\",\"title\":\"t\"},"
                + "{\"id\":\"forced\",\"severity\":\"outage\",\"title\":\"t\",\"forced\":true}]"));
        assertTrue(r.ok());
        assertEquals(List.of("ok", "forced"), r.config().notices().stream().map(FacilityConfig.Notice::id).toList());
        assertEquals(List.of("time notices[0].start", "time notices[1].start", "time-order notices[2].end",
                        "url notices[3].links[0].url", "id-duplicate notices[5].id", "time notices[6].start"),
                r.config().noticeIssues().stream().map(i -> i.code() + " " + i.path()).toList());
    }

    @Test
    void nonArrayNoticesRejectTheWholeFile() {
        var r = FacilityConfigParser.parse(doc("{}"));
        assertEquals("schema", r.error());
        assertEquals("notices", r.errorPath());
    }
}
