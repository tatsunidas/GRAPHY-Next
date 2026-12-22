/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.vis.graphynext.dicom.DicomScpServer;
import java.io.IOException;
import java.net.ServerSocket;
import java.nio.file.Path;
import java.util.List;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.UID;
import org.dcm4che3.io.DicomOutputStream;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.PDVInputStream;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.service.BasicCStoreSCP;
import org.dcm4che3.net.service.DicomServiceException;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * 一括送信の結果の分類（自動返送が「再試行する」「止める」を決めるのに使う）: 送れた／相手が受け付けなかった（再送しても同じ）／
 * 一時的（接続できない・相手の資源不足）。本物の SCP（同一プロセス）を相手にする。
 */
class DicomStoreScuBatchOutcomeTest {

    private static final String SOP = "1.2.826.0.1.3680043.10.1338.7301";

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private static Path ctFile(Path dir) throws IOException {
        Path f = dir.resolve("src.dcm");
        Attributes ds = CompressedFixtures.ct(SOP, "BATCHID");
        try (DicomOutputStream dos = new DicomOutputStream(f.toFile())) {
            dos.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
        }
        return f;
    }

    /** sopClass の提示だけ受理する SCP。failWith が 0 以外なら、C-STORE をそのステータスで失敗させる。 */
    private static DicomScpServer scp(int port, String sopClass, int failWith) throws Exception {
        DicomScpServer server = new DicomScpServer("RCVSCP", "127.0.0.1", port);
        server.addService(new BasicCStoreSCP("*") {
            @Override
            protected void store(Association as, PresentationContext pc, Attributes rq, PDVInputStream data, Attributes rsp)
                    throws IOException {
                if (failWith != 0) {
                    throw new DicomServiceException(failWith);
                }
                data.skipAll();
            }
        }, new TransferCapability(null, sopClass, TransferCapability.Role.SCP, UID.ExplicitVRLittleEndian, UID.ImplicitVRLittleEndian));
        server.start();
        return server;
    }

    private DicomStoreScu.BatchResult send(int port, Path file) {
        return new DicomStoreScu().storeAll("127.0.0.1", port, "RCVSCP", "SENDER", List.of(file), null);
    }

    @Test
    void 受理されれば_sentSopsに入り_拒否でも接続失敗でもない(@TempDir Path dir) throws Exception {
        int port = freePort();
        DicomScpServer server = scp(port, UID.CTImageStorage, 0);
        try {
            DicomStoreScu.BatchResult r = send(port, ctFile(dir));
            assertEquals(List.of(SOP), r.sentSops());
            assertTrue(r.permanentFailedSops().isEmpty());
            assertFalse(r.connectFailed());
        } finally {
            server.stop();
        }
    }

    @Test
    void 相手がそのSOPクラスを受理しなければ_恒久的な失敗(@TempDir Path dir) throws Exception {
        int port = freePort();
        DicomScpServer server = scp(port, UID.MRImageStorage, 0); // CT は受け付けない
        try {
            DicomStoreScu.BatchResult r = send(port, ctFile(dir));
            assertTrue(r.sentSops().isEmpty());
            assertEquals(List.of(SOP), r.permanentFailedSops(), r.messages().toString());
            assertFalse(r.connectFailed());
        } finally {
            server.stop();
        }
    }

    @Test
    void 相手が理解できないと返せば恒久的_資源不足なら一時的(@TempDir Path dir) throws Exception {
        int p1 = freePort();
        DicomScpServer cannot = scp(p1, UID.CTImageStorage, Status.CannotUnderstand);
        try {
            assertEquals(List.of(SOP), send(p1, ctFile(dir)).permanentFailedSops());
        } finally {
            cannot.stop();
        }
        int p2 = freePort();
        DicomScpServer busy = scp(p2, UID.CTImageStorage, Status.OutOfResources);
        try {
            DicomStoreScu.BatchResult r = send(p2, ctFile(dir));
            assertEquals(1, r.failed());
            assertTrue(r.permanentFailedSops().isEmpty(), "Out of Resources は相手の一時的な状態");
            assertFalse(r.connectFailed());
        } finally {
            busy.stop();
        }
    }

    @Test
    void 接続できなければ_connectFailedで恒久的ではない(@TempDir Path dir) throws Exception {
        DicomStoreScu.BatchResult r = send(freePort(), ctFile(dir)); // 誰も待っていないポート
        assertTrue(r.connectFailed());
        assertTrue(r.sentSops().isEmpty());
        assertTrue(r.permanentFailedSops().isEmpty());
    }
}
