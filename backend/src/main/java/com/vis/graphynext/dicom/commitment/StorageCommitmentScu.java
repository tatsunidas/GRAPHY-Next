/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.time.Duration;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.net.ApplicationEntity;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.Connection;
import org.dcm4che3.net.Device;
import org.dcm4che3.net.DimseRSP;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.pdu.AAssociateRQ;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.pdu.RoleSelection;
import org.dcm4che3.net.service.DicomServiceRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import com.vis.graphynext.dicom.DicomProperties;
import com.vis.graphynext.dicom.DicomTls;

/**
 * Storage Commitment Push Model の要求側（SCU）。送り終えた SOP の一覧と Transaction UID を付けて N-ACTION を出す。
 * 要求した関連の上で結果通知を受けられるよう、SCP の役割も同時に求める（相手が同じ関連で通知を返す場合に備える）。
 * 通知が別の関連で来る場合は {@link StorageCommitmentScp}（本体の SCP）が受ける。
 */
final class StorageCommitmentScu {

    private static final Logger log = LoggerFactory.getLogger(StorageCommitmentScu.class);
    private static final int CONNECT_TIMEOUT_MS = 10_000;
    private static final int ACTION_TYPE_REQUEST = 1;

    /** @param accepted 相手が要求を受け付けた（N-ACTION の応答が成功） */
    record Outcome(boolean accepted, String message) {
    }

    private final StorageCommitmentService service;

    StorageCommitmentScu(StorageCommitmentService service) {
        this.service = service;
    }

    Outcome request(String host, int port, String calledAet, String callingAet, DicomProperties.Tls tls, String tx,
                    List<StorageCommitmentService.SopRef> sops, CountDownLatch notified, Duration sameAssocWait) {
        Device device = new Device("graphy-stgcmt-scu");
        Connection local = new Connection();
        local.setConnectTimeout(CONNECT_TIMEOUT_MS);
        ApplicationEntity ae = new ApplicationEntity(callingAet);
        device.addConnection(local);
        device.addApplicationEntity(ae);
        ae.addConnection(local);
        // 要求した関連の上で届く通知（N-EVENT-REPORT）を受ける
        DicomServiceRegistry registry = new DicomServiceRegistry();
        registry.addDicomService(new StorageCommitmentScp(service));
        ae.setDimseRQHandler(registry);
        ae.addTransferCapability(new org.dcm4che3.net.TransferCapability(null, UID.StorageCommitmentPushModel,
                org.dcm4che3.net.TransferCapability.Role.SCP, UID.ImplicitVRLittleEndian, UID.ExplicitVRLittleEndian));
        ExecutorService executor = Executors.newCachedThreadPool();
        ScheduledExecutorService scheduled = Executors.newSingleThreadScheduledExecutor();
        device.setExecutor(executor);
        device.setScheduledExecutor(scheduled);

        Connection remote = new Connection();
        remote.setHostname(host);
        remote.setPort(port);
        remote.setConnectTimeout(CONNECT_TIMEOUT_MS);
        if (tls != null && tls.isUsable()) {
            DicomTls.applyKeyMaterial(device, tls);
            DicomTls.applyToConnection(local, tls, false);
            DicomTls.applyToConnection(remote, tls, false);
        }

        AAssociateRQ rq = new AAssociateRQ();
        rq.setCalledAET(calledAet);
        rq.addPresentationContext(new PresentationContext(1, UID.StorageCommitmentPushModel, UID.ImplicitVRLittleEndian));
        rq.addRoleSelection(new RoleSelection(UID.StorageCommitmentPushModel, true, true));

        Attributes info = new Attributes();
        info.setString(Tag.TransactionUID, VR.UI, tx);
        Sequence seq = info.newSequence(Tag.ReferencedSOPSequence, sops.size());
        for (StorageCommitmentService.SopRef s : sops) {
            Attributes a = new Attributes(2);
            a.setString(Tag.ReferencedSOPClassUID, VR.UI, s.classUid());
            a.setString(Tag.ReferencedSOPInstanceUID, VR.UI, s.instanceUid());
            seq.add(a);
        }

        Association as = null;
        try {
            as = ae.connect(local, remote, rq);
            PresentationContext pc = as.getAAssociateAC().getPresentationContext(1);
            if (pc == null || !pc.isAccepted()) {
                return new Outcome(false, "相手が Storage Commitment を受け付けません（対応していない可能性があります）");
            }
            DimseRSP rsp = as.naction(UID.StorageCommitmentPushModel, UID.StorageCommitmentPushModelInstance,
                    ACTION_TYPE_REQUEST, info, UID.ImplicitVRLittleEndian);
            rsp.next();
            int status = rsp.getCommand().getInt(Tag.Status, -1);
            if (status != Status.Success) {
                return new Outcome(false, "相手が保管の確認の要求を拒否しました（status=0x" + Integer.toHexString(status) + "）");
            }
            // 同じ関連で通知を返す相手のために、少しだけ待つ。来なければ別の関連で届くのを待つ（台帳は要求済みのまま残る）
            try {
                notified.await(sameAssocWait.toMillis(), TimeUnit.MILLISECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return new Outcome(true, null);
        } catch (Exception e) {
            log.warn("Storage Commitment の要求に失敗: {}:{} {}", host, port, e.toString());
            return new Outcome(false, "保管の確認を要求できませんでした: " + e.getMessage());
        } finally {
            if (as != null) {
                try {
                    as.release();
                } catch (Exception ignore) {
                    // ベストエフォート
                }
            }
            executor.shutdown();
            scheduled.shutdown();
        }
    }
}
