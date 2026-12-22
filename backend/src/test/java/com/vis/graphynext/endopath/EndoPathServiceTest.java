/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

/** 仮想内視鏡の経路の保管: シリーズごとの往復、版の確認、壊れた入力の拒否。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:endopath;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
class EndoPathServiceTest {

    @Autowired
    EndoPathService service;

    private static String json(int n) {
        StringBuilder sb = new StringBuilder("{\"schema\":1,\"paths\":[");
        for (int i = 0; i < n; i++) {
            if (i > 0) {
                sb.append(",");
            }
            sb.append("{\"name\":\"経路 ").append(i + 1).append("\",\"points\":[[0,0,").append(i).append("],[1.5,-2,3]]}");
        }
        return sb.append("]}").toString();
    }

    private static HttpStatus statusOf(Runnable r) {
        return HttpStatus.valueOf(assertThrows(ResponseStatusException.class, r::run).getStatusCode().value());
    }

    @Test
    void get_whenNothingSaved_returnsEmptyEnvelope() {
        EndoPathDto dto = service.get("1.2.840.1");
        assertEquals("1.2.840.1", dto.seriesUid());
        assertNull(dto.json());
        assertNull(dto.version());
        assertEquals(0, dto.pathCount());
    }

    @Test
    void save_thenGet_roundTripsPerSeries() {
        EndoPathDto a = service.save("1.2.840.2", new SaveEndoPathRequest(json(2), 2, null));
        service.save("1.2.840.3", new SaveEndoPathRequest(json(1), 1, null));
        assertNotNull(a.version());
        EndoPathDto read = service.get("1.2.840.2");
        assertEquals(json(2), read.json()); // 日本語の名前もそのまま戻る
        assertEquals(2, read.pathCount());
        assertEquals(1, service.get("1.2.840.3").pathCount());
        // 読んだ版を添えれば上書きできる
        EndoPathDto b = service.save("1.2.840.2", new SaveEndoPathRequest(json(3), 3, read.version()));
        assertEquals(3, service.get("1.2.840.2").pathCount());
        assertEquals(b.version(), service.get("1.2.840.2").version());
    }

    @Test
    void save_withStaleOrMissingVersion_isConflict_andKeepsStored() {
        EndoPathDto first = service.save("1.2.840.4", new SaveEndoPathRequest(json(1), 1, null));
        service.save("1.2.840.4", new SaveEndoPathRequest(json(2), 2, first.version()));
        assertEquals(HttpStatus.CONFLICT, statusOf(() -> service.save("1.2.840.4", new SaveEndoPathRequest(json(5), 5, first.version()))));
        assertEquals(HttpStatus.CONFLICT, statusOf(() -> service.save("1.2.840.4", new SaveEndoPathRequest(json(5), 5, null))));
        assertEquals(2, service.get("1.2.840.4").pathCount());
        // 実体が無いのに版を添えた（別の窓が削除した後）
        assertEquals(HttpStatus.CONFLICT, statusOf(() -> service.save("1.2.840.44", new SaveEndoPathRequest(json(1), 1, 3L))));
    }

    @Test
    void delete_removes_andIsIdempotent() {
        service.save("1.2.840.5", new SaveEndoPathRequest(json(1), 1, null));
        service.delete("1.2.840.5");
        assertNull(service.get("1.2.840.5").json());
        service.delete("1.2.840.5");
        // 削除の後は、版なしで保存し直せる
        assertNotNull(service.save("1.2.840.5", new SaveEndoPathRequest(json(1), 1, null)).version());
    }

    @Test
    void rejectsBrokenInput() {
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.get("../etc")));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.get("")));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.get("1.2." + "3".repeat(70))));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.save("1.2.840.6", new SaveEndoPathRequest("", 0, null))));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.save("1.2.840.6", new SaveEndoPathRequest("{not json", 0, null))));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.save("1.2.840.6", new SaveEndoPathRequest("{\"schema\":1}", 0, null))));
        assertEquals(HttpStatus.BAD_REQUEST, statusOf(() -> service.save("1.2.840.6", new SaveEndoPathRequest(json(2), 3, null))));
        String huge = "{\"paths\":[],\"pad\":\"" + "x".repeat(EndoPathService.MAX_JSON_CHARS) + "\"}";
        assertEquals(HttpStatus.PAYLOAD_TOO_LARGE, statusOf(() -> service.save("1.2.840.6", new SaveEndoPathRequest(huge, 0, null))));
        assertNull(service.get("1.2.840.6").json());
    }
}
