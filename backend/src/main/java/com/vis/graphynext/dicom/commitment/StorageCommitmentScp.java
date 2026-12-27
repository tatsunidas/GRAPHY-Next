/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.commitment;

import java.io.IOException;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.net.Association;
import org.dcm4che3.net.Commands;
import org.dcm4che3.net.Dimse;
import org.dcm4che3.net.Status;
import org.dcm4che3.net.TransferCapability;
import org.dcm4che3.net.pdu.PresentationContext;
import org.dcm4che3.net.service.AbstractDicomService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Storage Commitment の結果通知（N-EVENT-REPORT）を受ける側。保管の確認を要求した側（SCU）の本体が、
 * 相手（PACS）から別の関連で届く通知を受けるために SCP 側へ登録する。要求した関連の上で届く通知も同じ処理で受ける。
 *
 * <p>通知は {@link StorageCommitmentService#onEventReport} で台帳の要求と突き合わせ、一致しないものは
 * 「そのようなオブジェクトは無い」と返して台帳を変えない。
 */
public class StorageCommitmentScp extends AbstractDicomService {

    private static final Logger log = LoggerFactory.getLogger(StorageCommitmentScp.class);

    private final StorageCommitmentService service;

    public StorageCommitmentScp(StorageCommitmentService service) {
        super(UID.StorageCommitmentPushModel);
        this.service = service;
    }

    /** 通知を受ける関連の受理条件。相手が通知を送る側（SCP ロール）、本体が受ける側（SCU ロール）。 */
    public static TransferCapability[] capabilities() {
        return new TransferCapability[] {
                new TransferCapability(null, UID.StorageCommitmentPushModel, TransferCapability.Role.SCU,
                        UID.ImplicitVRLittleEndian, UID.ExplicitVRLittleEndian)
        };
    }

    @Override
    protected void onDimseRQ(Association as, PresentationContext pc, Dimse dimse, Attributes cmd, Attributes data)
            throws IOException {
        if (dimse != Dimse.N_EVENT_REPORT_RQ) {
            as.tryWriteDimseRSP(pc, Commands.mkRSP(cmd, Status.UnrecognizedOperation, dimse));
            return;
        }
        int eventType = cmd.getInt(Tag.EventTypeID, 0);
        boolean accepted = service.onEventReport(as.getRemoteAET(), eventType, data);
        if (!accepted) {
            log.info("Storage Commitment の通知を受け付けませんでした: from={} eventType={}", as.getRemoteAET(), eventType);
        }
        Attributes rsp = Commands.mkNEventReportRSP(cmd, accepted ? Status.Success : Status.NoSuchObjectInstance);
        as.tryWriteDimseRSP(pc, rsp);
    }
}
