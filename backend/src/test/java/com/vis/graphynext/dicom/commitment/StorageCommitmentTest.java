/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.IOException;
import java.net.ServerSocket;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.net.ApplicationEntity;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.Commands;
import org.dcm4che3.net.Connection;
import org.dcm4che3.net.Device;
import org.dcm4che3.net.Dimse;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.AAssociateRQ;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.pdu.RoleSelection;
import org.dcm4che3.net.service.AbstractDicomService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;

import com.vis.graphynext.dicom.DicomScpServer;
import com.vis.graphynext.dicom.commitment.StorageCommitmentService.SopRef;

/**
 * Storage Commitment の要求と結果通知を、dcm4che で組んだ相手役（PACS の代わり）に対して確かめる。
 * 通知が来る道は 2 つ: 要求した関連の上（同じ関連）と、相手が本体の SCP へ結ぶ別の関連。
 */
@SpringBootTest(properties = {
        "spring.profiles.active=standalone",
        "spring.datasource.url=jdbc:h2:mem:stgcmt;DB_CLOSE_DELAY=-1",
        "graphy.dicom.scp.enabled=false",
        "graphy.dicom.storage-commitment.same-association-wait-seconds=2"
})
class StorageCommitmentTest {

    private static final String PEER_AET = "STGSTUB";
    private static final String OUR_AET = "GRAPHYNEXT";
    private static final String CT = UID.CTImageStorage;

    @Autowired
    StorageCommitmentService service;

    /** 相手役の振る舞い。 */
    enum Mode { SAME_ASSOC_OK, OTHER_ASSOC_OK, SAME_ASSOC_PARTIAL, SILENT, REJECT, WRONG_TX, OTHER_AET }

    private DicomScpServer peer;
    private int peerPort;
    private DicomScpServer ours;
    private int ourPort;
    private volatile Mode mode;
    private final List<SopRef> sops = List.of(new SopRef(CT, "1.2.3.1"), new SopRef(CT, "1.2.3.2"), new SopRef(CT, "1.2.3.3"));

    @BeforeEach
    void setUp() throws Exception {
        ourPort = freePort();
        ours = new DicomScpServer(OUR_AET, "127.0.0.1", ourPort);
        ours.addService(new StorageCommitmentScp(service), StorageCommitmentScp.capabilities());
        ours.start();
        peerPort = freePort();
        peer = new DicomScpServer(PEER_AET, "127.0.0.1", peerPort);
        peer.addService(new PeerService(), new TransferCapability(null, UID.StorageCommitmentPushModel,
                TransferCapability.Role.SCP, UID.ImplicitVRLittleEndian, UID.ExplicitVRLittleEndian));
        peer.start();
    }

    @AfterEach
    void tearDown() {
        peer.stop();
        ours.stop();
    }

    /** 相手役: N-ACTION を受け、モードに応じて結果通知を返す。 */
    private final class PeerService extends AbstractDicomService {
        PeerService() {
            super(UID.StorageCommitmentPushModel);
        }

        @Override
        protected void onDimseRQ(Association as, org.dcm4che3.net.pdu.PresentationContext pc, Dimse dimse,
                                 Attributes cmd, Attributes data) throws IOException {
            if (dimse != Dimse.N_ACTION_RQ) {
                as.tryWriteDimseRSP(pc, Commands.mkRSP(cmd, Status.UnrecognizedOperation, dimse));
                return;
            }
            if (mode == Mode.REJECT) {
                as.tryWriteDimseRSP(pc, Commands.mkNActionRSP(cmd, Status.ProcessingFailure));
                return;
            }
            as.tryWriteDimseRSP(pc, Commands.mkNActionRSP(cmd, Status.Success));
            String tx = data.getString(Tag.TransactionUID);
            Attributes report = new Attributes();
            report.setString(Tag.TransactionUID, VR.UI, mode == Mode.WRONG_TX ? "9.9.9.9" : tx);
            Sequence ok = report.newSequence(Tag.ReferencedSOPSequence, 3);
            Sequence ng = null;
            int event = 1;
            int i = 0;
            for (Attributes s : data.getSequence(Tag.ReferencedSOPSequence)) {
                if (mode == Mode.SAME_ASSOC_PARTIAL && i == 1) {
                    if (ng == null) {
                        ng = report.newSequence(Tag.FailedSOPSequence, 1);
                    }
                    Attributes f = new Attributes(s);
                    f.setInt(Tag.FailureReason, VR.US, 0x0110);
                    ng.add(f);
                    event = 2;
                } else {
                    ok.add(new Attributes(s));
                }
                i++;
            }
            final int ev = event;
            switch (mode) {
                case SAME_ASSOC_OK, SAME_ASSOC_PARTIAL, WRONG_TX -> sendSame(as, ev, report);
                case OTHER_ASSOC_OK -> new Thread(() -> sendOther(PEER_AET, ev, report)).start();
                case OTHER_AET -> new Thread(() -> sendOther("EVIL", ev, report)).start();
                default -> { /* SILENT: 通知を返さない */ }
            }
        }

        private void sendSame(Association as, int event, Attributes report) {
            try {
                as.neventReport(UID.StorageCommitmentPushModel, UID.StorageCommitmentPushModelInstance, event, report,
                        UID.ImplicitVRLittleEndian).next();
            } catch (Exception e) {
                throw new IllegalStateException(e);
            }
        }

        private void sendOther(String callingAet, int event, Attributes report) {
            Device d = new Device("peer-event");
            Connection local = new Connection();
            ApplicationEntity ae = new ApplicationEntity(callingAet);
            d.addConnection(local);
            d.addApplicationEntity(ae);
            ae.addConnection(local);
            ExecutorService ex = Executors.newCachedThreadPool();
            ScheduledExecutorService sch = Executors.newSingleThreadScheduledExecutor();
            d.setExecutor(ex);
            d.setScheduledExecutor(sch);
            Connection remote = new Connection();
            remote.setHostname("127.0.0.1");
            remote.setPort(ourPort);
            AAssociateRQ rq = new AAssociateRQ();
            rq.setCalledAET(OUR_AET);
            rq.addPresentationContext(new PresentationContext(1, UID.StorageCommitmentPushModel, UID.ImplicitVRLittleEndian));
            rq.addRoleSelection(new RoleSelection(UID.StorageCommitmentPushModel, false, true));
            Association as = null;
            try {
                Thread.sleep(300); // N-ACTION の応答が先に返るように
                as = ae.connect(local, remote, rq);
                as.neventReport(UID.StorageCommitmentPushModel, UID.StorageCommitmentPushModelInstance, event, report,
                        UID.ImplicitVRLittleEndian).next();
            } catch (Exception e) {
                // 受け付けられなかった（EVIL）ときなどは、相手役としては何もできない
            } finally {
                if (as != null) {
                    try {
                        as.release();
                    } catch (Exception ignore) {
                        // ベストエフォート
                    }
                }
                ex.shutdown();
                sch.shutdown();
            }
        }
    }

    private StorageCommitmentService.View request() {
        String tx = service.request("127.0.0.1", peerPort, PEER_AET, OUR_AET, null, sops);
        return service.get(tx).orElseThrow();
    }

    private StorageCommitmentService.View awaitStatus(String tx, String want) throws Exception {
        long end = System.currentTimeMillis() + 5000;
        StorageCommitmentService.View v = service.get(tx).orElseThrow();
        while (!v.status().equals(want) && System.currentTimeMillis() < end) {
            Thread.sleep(50);
            v = service.get(tx).orElseThrow();
        }
        return v;
    }

    @Test
    void sameAssociation_allCommitted() {
        mode = Mode.SAME_ASSOC_OK;
        StorageCommitmentService.View v = request();
        assertEquals("COMMITTED", v.status());
        assertEquals(3, v.total());
        assertEquals(0, v.failed());
        assertTrue(v.completedAt() != null);
    }

    @Test
    void sameAssociation_partialFailure_namesTheFailedSop() {
        mode = Mode.SAME_ASSOC_PARTIAL;
        StorageCommitmentService.View v = request();
        assertEquals("PARTIAL_FAILURE", v.status());
        assertEquals(1, v.failed());
        assertEquals(1, v.failedSops().size());
        assertTrue(v.failedSops().get(0).startsWith("1.2.3.2\t"), v.failedSops().get(0));
        assertTrue(v.failedSops().get(0).endsWith("\t272"), "理由コード 0x0110"); // 0x0110 = 272
    }

    @Test
    void otherAssociation_isReceivedByOurScp() throws Exception {
        mode = Mode.OTHER_ASSOC_OK;
        String tx = service.request("127.0.0.1", peerPort, PEER_AET, OUR_AET, null, sops);
        assertEquals("COMMITTED", awaitStatus(tx, "COMMITTED").status());
    }

    @Test
    void silentPeer_staysRequested_notReportedAsCommitted() {
        mode = Mode.SILENT;
        StorageCommitmentService.View v = request();
        assertEquals("REQUESTED", v.status());
        assertEquals(0, v.failed());
        assertEquals(null, v.completedAt());
    }

    @Test
    void rejectedRequest_isRequestFailed_withReason() {
        mode = Mode.REJECT;
        StorageCommitmentService.View v = request();
        assertEquals("REQUEST_FAILED", v.status());
        assertTrue(v.detail() != null && v.detail().contains("拒否"), v.detail());
    }

    @Test
    void unreachablePeer_isRequestFailed() {
        mode = Mode.SILENT;
        String tx = service.request("127.0.0.1", freePortUnused(), PEER_AET, OUR_AET, null, sops);
        assertEquals("REQUEST_FAILED", service.get(tx).orElseThrow().status());
    }

    @Test
    void reportWithUnknownTransactionUid_isNotAccepted_andLedgerUnchanged() {
        mode = Mode.WRONG_TX; // 相手役が別の Transaction UID で通知する（同じ関連の上）
        StorageCommitmentService.View v = request();
        assertEquals("REQUESTED", v.status(), "別の送信の結果で確約扱いにしない");
        assertFalse(service.onEventReport(PEER_AET, 1, reportOf("1.1.1.1")), "台帳に無い UID は受け付けない");
        assertEquals("REQUESTED", service.get(v.transactionUid()).orElseThrow().status());
    }

    @Test
    void reportFromADifferentAe_isNotAccepted() throws Exception {
        mode = Mode.OTHER_AET; // 要求した相手と違う AE が、正しい Transaction UID で通知してくる
        String tx = service.request("127.0.0.1", peerPort, PEER_AET, OUR_AET, null, sops);
        Thread.sleep(1500);
        assertEquals("REQUESTED", service.get(tx).orElseThrow().status(), "送り主が違う通知は受け付けない");
        // 正しい AE なら同じ内容を受け付ける（検査が空振りでないことの対照）
        assertTrue(service.onEventReport(PEER_AET, 1, reportOf(tx)));
        assertEquals("COMMITTED", service.get(tx).orElseThrow().status());
    }

    @Test
    void contradictoryReports_areNotAccepted() {
        mode = Mode.SILENT;
        StorageCommitmentService.View v = request();
        Attributes failedButNoList = reportOf(v.transactionUid());
        assertFalse(service.onEventReport(PEER_AET, 2, failedButNoList), "失敗ありと言いながら一覧が無い");
        Attributes okButHasFailed = reportOf(v.transactionUid());
        Attributes f = new Attributes();
        f.setString(Tag.ReferencedSOPClassUID, VR.UI, CT);
        f.setString(Tag.ReferencedSOPInstanceUID, VR.UI, "1.2.3.1");
        f.setInt(Tag.FailureReason, VR.US, 1);
        okButHasFailed.newSequence(Tag.FailedSOPSequence, 1).add(f);
        assertFalse(service.onEventReport(PEER_AET, 1, okButHasFailed), "すべて保管したと言いながら失敗の一覧がある");
        assertEquals("REQUESTED", service.get(v.transactionUid()).orElseThrow().status());
    }

    private static Attributes reportOf(String tx) {
        Attributes a = new Attributes();
        a.setString(Tag.TransactionUID, VR.UI, tx);
        return a;
    }

    private static int freePort() throws IOException {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private static int freePortUnused() {
        try {
            return freePort();
        } catch (IOException e) {
            throw new IllegalStateException(e);
        }
    }
}
