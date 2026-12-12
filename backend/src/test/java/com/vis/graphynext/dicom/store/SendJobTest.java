/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.dicom.DicomScpServer;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.PDVInputStream;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.service.BasicCStoreSCP;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.junit.jupiter.api.io.TempDir;

import java.net.ServerSocket;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** 送信のジョブ: 進み具合・中止・失敗。受け取り側は、受け取った SOP UID を数えるだけの SCP。 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:sendjob;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@ActiveProfiles("standalone")
class SendJobTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    DicomStorageService storage;
    @Autowired
    DicomSendService sendService;
    @Autowired
    SendJobService jobs;

    /** 受け取った SOP UID を覚える。1 枚ごとに少し待てるので、途中で止められる。 */
    static final class CountingScp extends BasicCStoreSCP {
        final Set<String> received = ConcurrentHashMap.newKeySet();
        final List<Integer> receivedOverTime = new CopyOnWriteArrayList<>();
        volatile long delayMs;

        CountingScp() {
            super("*");
        }

        @Override
        protected void store(Association as, PresentationContext pc, Attributes rq, PDVInputStream data, Attributes rsp)
                throws java.io.IOException {
            data.skipAll();
            received.add(rq.getString(Tag.AffectedSOPInstanceUID));
            if (delayMs > 0) {
                try {
                    Thread.sleep(delayMs);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
        }
    }

    private List<String> ingest(String study, int n) throws Exception {
        List<String> sops = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            String sop = study + ".sop." + i;
            Path f = Files.createTempFile(tmp, "ph", ".dcm");
            Attributes ds = DicomPhantomFactory.scImage("PJOB", study, study + ".se", sop);
            try (var out = new org.dcm4che3.io.DicomOutputStream(f.toFile())) {
                out.writeDataset(ds.createFileMetaInformation(UID.ExplicitVRLittleEndian), ds);
            }
            storage.ingest(f);
            sops.add(sop);
        }
        return sops;
    }

    private static int freePort() throws Exception {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        }
    }

    private static SendJobService.Status await(SendJobService jobs, String id, long timeoutMs) throws Exception {
        long end = System.currentTimeMillis() + timeoutMs;
        SendJobService.Status s;
        do {
            s = jobs.get(id);
            if (s.state() != SendJobService.State.QUEUED && s.state() != SendJobService.State.RUNNING) {
                return s;
            }
            Thread.sleep(20);
        } while (System.currentTimeMillis() < end);
        throw new AssertionError("ジョブが終わりません: " + s);
    }

    private DicomScpServer start(CountingScp scp, int port) {
        DicomScpServer server = new DicomScpServer("JOBSCP", "127.0.0.1", port);
        server.addService(scp, new TransferCapability(null, "*", TransferCapability.Role.SCP, "*"));
        server.start();
        return server;
    }

    private static List<DicomSendService.Selection> all(String study) {
        return List.of(new DicomSendService.Selection(study, List.of()));
    }

    @Test
    void sendsEverythingAndProgressNeverGoesBackwards() throws Exception {
        List<String> sops = ingest("ST.JOB.OK", 30);
        CountingScp scp = new CountingScp();
        scp.delayMs = 15;
        int port = freePort();
        DicomScpServer server = start(scp, port);
        try {
            var sync = sendService.send(all("ST.JOB.OK"), "127.0.0.1", port, "JOBSCP", "SCU", false);
            assertEquals(30, sync.sent());
            scp.received.clear();

            var st = jobs.submit(all("ST.JOB.OK"), "127.0.0.1", port, "JOBSCP", "SCU", false, DicomSendService.Options.defaults());
            int last = -1;
            SendJobService.Status s;
            do {
                s = jobs.get(st.jobId());
                assertTrue(s.sent() + s.failed() >= last, "進みは戻らない: " + s);
                last = s.sent() + s.failed();
                Thread.sleep(10);
            } while (s.state() == SendJobService.State.QUEUED || s.state() == SendJobService.State.RUNNING);

            assertEquals(SendJobService.State.DONE, s.state(), s.toString());
            assertEquals(30, s.total());
            assertEquals(sync.sent(), s.sent(), "同期の送信と同じ数が送れる（回帰）");
            assertEquals(sync.failed(), s.failed());
            assertEquals(Set.copyOf(sops), scp.received, "受け取った SOP UID の集合が、送ったものと一致する");
        } finally {
            server.stop();
        }
    }

    @Test
    void cancelStopsBeforeTheNextImageAndNothingMoreArrives() throws Exception {
        ingest("ST.JOB.CANCEL", 60);
        CountingScp scp = new CountingScp();
        scp.delayMs = 40;
        int port = freePort();
        DicomScpServer server = start(scp, port);
        try {
            var st = jobs.submit(all("ST.JOB.CANCEL"), "127.0.0.1", port, "JOBSCP", "SCU", false, DicomSendService.Options.defaults());
            while (jobs.get(st.jobId()).sent() < 10) {
                Thread.sleep(10);
            }
            assertEquals(SendJobService.State.RUNNING, jobs.get(st.jobId()).state());
            jobs.cancel(st.jobId());
            SendJobService.Status s = await(jobs, st.jobId(), 20_000);
            assertEquals(SendJobService.State.CANCELLED, s.state(), s.toString());
            assertTrue(s.sent() >= 10 && s.sent() < 60, "途中で止まる: " + s);
            assertEquals(s.sent(), scp.received.size(), "相手が受け取った数と、送れた数が一致する");
            int atStop = scp.received.size();
            Thread.sleep(500);
            assertEquals(atStop, scp.received.size(), "止めたあとは増えない");
        } finally {
            server.stop();
        }
    }

    @Test
    void failsWhenThePeerIsDown_andSaysSo() throws Exception {
        ingest("ST.JOB.DOWN", 3);
        var st = jobs.submit(all("ST.JOB.DOWN"), "127.0.0.1", freePort(), "NOBODY", "SCU", false, DicomSendService.Options.defaults());
        SendJobService.Status s = await(jobs, st.jobId(), 30_000);
        assertEquals(SendJobService.State.FAILED, s.state());
        assertTrue(s.connectFailed());
        assertEquals("connect-failed", s.error());
        assertEquals(0, s.sent());
    }

    @Test
    void failsWhenThereIsNothingToSend_andUnknownJobIsNull() throws Exception {
        var st = jobs.submit(all("ST.NO.SUCH"), "127.0.0.1", freePort(), "NOBODY", "SCU", false, DicomSendService.Options.defaults());
        SendJobService.Status s = await(jobs, st.jobId(), 30_000);
        assertEquals(SendJobService.State.FAILED, s.state());
        assertEquals(0, s.sent());
        assertNull(jobs.get("no-such-job"));
        assertNull(jobs.cancel("no-such-job"));
        assertNotNull(s.messages());
    }

    @Test
    void aCancelRequestedBeforeItStartsNeverSends() throws Exception {
        ingest("ST.JOB.EARLY", 5);
        CountingScp scp = new CountingScp();
        int port = freePort();
        DicomScpServer server = start(scp, port);
        try {
            // 先に長い送信を 1 本走らせ、後ろに積んだジョブを開始前に中止する
            ingest("ST.JOB.BLOCK", 20);
            scp.delayMs = 50;
            jobs.submit(all("ST.JOB.BLOCK"), "127.0.0.1", port, "JOBSCP", "SCU", false, DicomSendService.Options.defaults());
            var queued = jobs.submit(all("ST.JOB.EARLY"), "127.0.0.1", port, "JOBSCP", "SCU", false, DicomSendService.Options.defaults());
            jobs.cancel(queued.jobId());
            SendJobService.Status s = await(jobs, queued.jobId(), 60_000);
            assertEquals(SendJobService.State.CANCELLED, s.state());
            assertEquals(0, s.sent());
            assertTrue(scp.received.stream().noneMatch(x -> x.startsWith("ST.JOB.EARLY")));
        } finally {
            server.stop();
        }
    }
}
