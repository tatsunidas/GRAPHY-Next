package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Path;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/** 接続先の一覧の書き出し・取り込み（検査してから反映）と、通信パラメータの引き当て。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:nodeimport;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
class DicomRemoteAeImportTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    DicomRemoteAeService service;
    @Autowired
    DicomController controller;

    private static DicomController.RemoteAeDto node(String aet, String host, int port, DicomNetProfile net) {
        return new DicomController.RemoteAeDto(aet, host, port, false, null, net);
    }

    @Test
    void 取り込んだ一覧は書き出しに現れ_通信パラメータを引き当てられる() throws Exception {
        DicomNetProfile net = new DicomNetProfile(3_000, 20_000, 32_768, 2);
        var r = service.importNodes(List.of(node("NODE_A", "10.0.0.5", 104, net), node("NODE_B", "pacs.example", 11112, null)));
        assertEquals(2, r.added());
        assertEquals(0, r.updated());

        var exported = controller.exportRemoteAes();
        assertEquals(DicomRemoteAeService.EXPORT_FORMAT, exported.get("format"));
        @SuppressWarnings("unchecked")
        List<DicomController.RemoteAeDto> nodes = (List<DicomController.RemoteAeDto>) exported.get("nodes");
        assertTrue(nodes.stream().anyMatch(n -> n.aeTitle().equals("NODE_A") && net.equals(n.net())));

        assertEquals(net, service.netFor("10.0.0.5", 104, "NODE_A"));
        assertEquals(DicomNetProfile.DEFAULT, service.netFor("10.0.0.5", 104, "OTHER"), "一致しなければ既定");
        assertEquals(DicomNetProfile.DEFAULT, service.netFor("10.0.0.6", 104, "NODE_A"), "ホストが違えば既定");
        assertEquals(DicomNetProfile.DEFAULT, service.netFor("pacs.example", 11112, "NODE_B"), "指定の無い接続先は既定");

        // 同じ AE タイトルは上書き
        var again = service.importNodes(List.of(node("NODE_A", "10.0.0.5", 104, new DicomNetProfile(null, 9_000, null, null))));
        assertEquals(0, again.added());
        assertEquals(1, again.updated());
        assertEquals(9_000, service.netFor("10.0.0.5", 104, "NODE_A").responseTimeoutMs());
    }

    @Test
    void 不正な行が1つでもあれば何も反映せず_行ごとの理由を返す() {
        int before = service.list().size();
        var ex = assertThrows(DicomRemoteAeService.InvalidNodesException.class, () -> service.importNodes(List.of(
                node("GOOD_ONE", "10.0.0.9", 104, null),
                node("BAD_PORT", "10.0.0.9", 0, null),
                node("TOO_LONG_AE_TITLE_X", "h", 104, null),
                node("NET_RANGE", "h", 104, new DicomNetProfile(10, null, null, 99)),
                node("GOOD_ONE", "h", 104, null))));
        List<DicomRemoteAeService.NodeProblem> p = ex.problems();
        assertTrue(p.contains(new DicomRemoteAeService.NodeProblem(1, "port", "outOfRange")));
        assertTrue(p.contains(new DicomRemoteAeService.NodeProblem(2, "aeTitle", "invalid")));
        assertTrue(p.contains(new DicomRemoteAeService.NodeProblem(3, "connectTimeoutMs", "outOfRange")));
        assertTrue(p.contains(new DicomRemoteAeService.NodeProblem(3, "retries", "outOfRange")));
        assertTrue(p.contains(new DicomRemoteAeService.NodeProblem(4, "aeTitle", "duplicate")));
        assertEquals(before, service.list().size(), "検査に通らない一覧は 1 件も反映しない（GOOD_ONE も入らない）");
        assertTrue(service.list().stream().noneMatch(n -> n.aeTitle().equals("GOOD_ONE")));
    }

    @Test
    void 空の一覧と欠けた行は断る() {
        assertThrows(DicomRemoteAeService.InvalidNodesException.class, () -> service.importNodes(List.of()));
        assertThrows(DicomRemoteAeService.InvalidNodesException.class, () -> service.importNodes(null));
        var ex = assertThrows(DicomRemoteAeService.InvalidNodesException.class,
                () -> service.importNodes(List.of(node("", "h", 104, null), node("OK", " ", 104, null))));
        assertTrue(ex.problems().contains(new DicomRemoteAeService.NodeProblem(0, "aeTitle", "required")));
        assertTrue(ex.problems().contains(new DicomRemoteAeService.NodeProblem(1, "host", "required")));
    }
}
