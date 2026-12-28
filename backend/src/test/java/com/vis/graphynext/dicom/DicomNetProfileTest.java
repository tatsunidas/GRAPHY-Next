package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.ServerSocket;
import java.net.Socket;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

import org.junit.jupiter.api.Test;

/** 相手先ごとの通信パラメータ: 範囲の検査と、実際の通信での効き方（黙っている相手・つながらない相手）。 */
class DicomNetProfileTest {

    @Test
    void 範囲外の項目を名前で返し_範囲内と未指定は返さない() {
        assertEquals(List.of(), DicomNetProfile.DEFAULT.problems());
        assertEquals(List.of(), new DicomNetProfile(5000, 30_000, 16_384, 3).problems());
        assertEquals(List.of("connectTimeoutMs", "responseTimeoutMs", "maxPduLength", "retries"),
                new DicomNetProfile(10, 10, 10, 99).problems());
        // 境界
        assertEquals(List.of(), new DicomNetProfile(1_000, 600_000, 4_096, 0).problems());
        assertEquals(List.of("responseTimeoutMs"), new DicomNetProfile(null, 600_001, null, null).problems());
    }

    /** TCP は受けるが何も返さない相手（A-ASSOCIATE-AC を返さない機器の再現）。 */
    private static final class SilentPeer implements AutoCloseable {
        final ServerSocket server;
        final List<Socket> accepted = new java.util.concurrent.CopyOnWriteArrayList<>();

        SilentPeer() throws Exception {
            server = new ServerSocket(0);
            Thread t = new Thread(() -> {
                try {
                    while (true) {
                        accepted.add(server.accept());
                    }
                } catch (Exception ignore) {
                    // 閉じたら終わる
                }
            });
            t.setDaemon(true);
            t.start();
        }

        int port() {
            return server.getLocalPort();
        }

        @Override
        public void close() throws Exception {
            for (Socket s : accepted) {
                s.close();
            }
            server.close();
        }
    }

    @Test
    void 応答を待つ時間を指定した相手先は黙っていても返り_指定しなければ待ち続ける() throws Exception {
        DicomEchoScu scu = new DicomEchoScu();
        try (SilentPeer peer = new SilentPeer()) {
            long t0 = System.nanoTime();
            EchoResult r = scu.echo("127.0.0.1", peer.port(), "PEER", "ME", null,
                    new DicomNetProfile(null, 1_000, null, null));
            long ms = (System.nanoTime() - t0) / 1_000_000;
            assertFalse(r.success(), "黙っている相手との C-ECHO は失敗");
            assertTrue(ms < 5_000, "指定した 1 秒の近くで諦める: " + ms + " ms");

            // 対照: 指定なし（従来どおり）は、同じ相手を待ち続ける
            CompletableFuture<EchoResult> def = CompletableFuture.supplyAsync(
                    () -> scu.echo("127.0.0.1", peer.port(), "PEER", "ME", null));
            try {
                def.get(3, TimeUnit.SECONDS);
                throw new AssertionError("指定なしで 3 秒以内に返った（従来の待ち方と違う）");
            } catch (TimeoutException expected) {
                // 待っている。相手を閉じて解放する
            }
        }
    }

    @Test
    void 再試行の回数だけ待って接続し直す_指定なしは試さない() throws Exception {
        int closedPort;
        try (ServerSocket s = new ServerSocket(0)) {
            closedPort = s.getLocalPort();
        }
        DicomEchoScu scu = new DicomEchoScu();
        long t0 = System.nanoTime();
        EchoResult none = scu.echo("127.0.0.1", closedPort, "PEER", "ME", null, DicomNetProfile.DEFAULT);
        long noneMs = (System.nanoTime() - t0) / 1_000_000;
        assertFalse(none.success());

        t0 = System.nanoTime();
        EchoResult retried = scu.echo("127.0.0.1", closedPort, "PEER", "ME", null, new DicomNetProfile(null, null, null, 2));
        long retriedMs = (System.nanoTime() - t0) / 1_000_000;
        assertFalse(retried.success());
        assertTrue(retriedMs >= 2_000, "再試行 2 回ぶん（各 1 秒）待つ: " + retriedMs + " ms");
        assertTrue(noneMs < 1_500, "指定なしは再試行しない: " + noneMs + " ms");
    }
}
