/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.io.OutputStream;
import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.Commands;
import org.dcm4che3.net.Dimse;
import org.dcm4che3.net.PDVInputStream;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.service.AbstractDicomService;
import org.dcm4che3.net.service.BasicCStoreSCP;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import com.vis.graphynext.dicom.commitment.StorageCommitmentService;
import com.vis.graphynext.dicom.store.DicomSendService;
import com.vis.graphynext.dicom.store.DicomStorageService;
import com.vis.graphynext.dicom.store.DicomStoreScu;

/**
 * 送信（C-STORE）から保管の確認（Storage Commitment）まで通す。相手役は、届いた画像を数え、N-ACTION を受けて
 * 同じ関連で「すべて保管した」と通知する。要求しない既定の送信では、確認を要求せず台帳も増えない。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:sendstgcmt;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false",
                "graphy.dicom.storage-commitment.same-association-wait-seconds=3"
        })
class DicomSendStorageCommitmentTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry registry) {
        registry.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    DicomStorageService storage;
    @Autowired
    DicomSendService sendService;
    @Autowired
    StorageCommitmentService commitments;

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private void ingest(String study, String series, String sop) throws Exception {
        Path f = Files.createTempFile("sc", ".dcm");
        storage.ingest(DicomPhantomFactory.writeFile(f, DicomPhantomFactory.scImage("PSC", study, series, sop),
                UID.ExplicitVRLittleEndian));
    }

    private DicomScpServer peer(int port, Set<String> got, Set<String> asked) throws Exception {
        var server = new DicomScpServer("RCVSCP", "127.0.0.1", port);
        server.addService(new BasicCStoreSCP("*") {
            @Override
            protected void store(Association as, PresentationContext pc, Attributes rq, PDVInputStream data, Attributes rsp)
                    throws IOException {
                got.add(rq.getString(Tag.AffectedSOPInstanceUID));
                data.copyTo(OutputStream.nullOutputStream());
            }
        }, new TransferCapability(null, "*", TransferCapability.Role.SCP, "*"));
        server.addService(new AbstractDicomService(UID.StorageCommitmentPushModel) {
            @Override
            protected void onDimseRQ(Association as, PresentationContext pc, Dimse dimse, Attributes cmd, Attributes data)
                    throws IOException {
                if (dimse != Dimse.N_ACTION_RQ) {
                    as.tryWriteDimseRSP(pc, Commands.mkRSP(cmd, Status.UnrecognizedOperation, dimse));
                    return;
                }
                as.tryWriteDimseRSP(pc, Commands.mkNActionRSP(cmd, Status.Success));
                Attributes report = new Attributes();
                report.setString(Tag.TransactionUID, org.dcm4che3.data.VR.UI, data.getString(Tag.TransactionUID));
                var ok = report.newSequence(Tag.ReferencedSOPSequence, 4);
                for (Attributes s : data.getSequence(Tag.ReferencedSOPSequence)) {
                    asked.add(s.getString(Tag.ReferencedSOPInstanceUID) + "|" + s.getString(Tag.ReferencedSOPClassUID));
                    ok.add(new Attributes(s));
                }
                try {
                    as.neventReport(UID.StorageCommitmentPushModel, UID.StorageCommitmentPushModelInstance, 1, report,
                            UID.ImplicitVRLittleEndian).next();
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        }, new TransferCapability(null, UID.StorageCommitmentPushModel, TransferCapability.Role.SCP,
                UID.ImplicitVRLittleEndian, UID.ExplicitVRLittleEndian));
        server.start();
        return server;
    }

    private DicomSendService.SendSummary send(String study, boolean commitment, Set<String> got, Set<String> asked)
            throws Exception {
        int port = freePort();
        var server = peer(port, got, asked);
        try {
            return sendService.send(List.of(new DicomSendService.Selection(study, List.of())), "127.0.0.1", port,
                    "RCVSCP", "SENDER", false,
                    new DicomSendService.Options(DicomStoreScu.TsPolicy.STORED, false, true, true, commitment));
        } finally {
            server.stop();
        }
    }

    @Test
    void requested_everySentImageIsCommitted_withItsSopClass() throws Exception {
        for (String sop : List.of("SOP.C1", "SOP.C2", "SOP.C3")) {
            ingest("ST.C1", "SE.C1", sop);
        }
        Set<String> got = ConcurrentHashMap.newKeySet();
        Set<String> asked = ConcurrentHashMap.newKeySet();
        var s = send("ST.C1", true, got, asked);
        assertEquals(3, s.sent());
        assertNotNull(s.commitmentTransactionUid());
        var v = commitments.get(s.commitmentTransactionUid()).orElseThrow();
        assertEquals("COMMITTED", v.status());
        assertEquals(3, v.total());
        // 要求した SOP は届いた SOP と同じで、クラス UID も付いている
        assertEquals(3, asked.size());
        assertEquals(got, new HashSet<>(asked.stream().map(a -> a.substring(0, a.indexOf('|'))).toList()));
        assertTrue(asked.stream().allMatch(a -> a.endsWith("|" + UID.SecondaryCaptureImageStorage)), asked.toString());
    }

    @Test
    void notRequested_byDefault_noCommitmentAndNoLedgerRow() throws Exception {
        ingest("ST.C2", "SE.C2", "SOP.D1");
        int before = commitments.recent().size();
        Set<String> asked = ConcurrentHashMap.newKeySet();
        var s = send("ST.C2", false, ConcurrentHashMap.newKeySet(), asked);
        assertEquals(1, s.sent());
        assertNull(s.commitmentTransactionUid());
        assertTrue(asked.isEmpty(), "確認は要求していない");
        assertEquals(before, commitments.recent().size());
    }
}
