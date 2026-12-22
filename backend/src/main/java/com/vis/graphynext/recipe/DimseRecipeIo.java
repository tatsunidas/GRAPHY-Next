/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.vis.graphynext.dicom.DicomController;
import com.vis.graphynext.dicom.DicomLocalAeService;
import com.vis.graphynext.dicom.qr.DimseQrService;
import com.vis.graphynext.dicom.qr.QrStudyRow;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.DicomSendService;
import com.vis.graphynext.dicom.store.SendJobService;
import com.vis.graphynext.prefetch.StudyFetchLocks;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.BooleanSupplier;

/** 実機の口: 照会・C-MOVE は {@link DimseQrService}、送信は {@link SendJobService}（進捗と中止がある方）。 */
@Component
@Profile("standalone")
class DimseRecipeIo implements RecipeIo {

    /** 1 検査の C-MOVE を待つ上限。 */
    static final long MOVE_TIMEOUT_MS = 10 * 60 * 1000L;
    /** C-MOVE の終了から、自局の受信 SCP が索引へ入れ終わるまでの猶予。 */
    static final long ARRIVAL_GRACE_MS = 10_000L;

    private final DimseQrService dimse;
    private final DicomLocalAeService localAe;
    private final DicomInstanceRepository instances;
    private final SendJobService sendJobs;

    DimseRecipeIo(DimseQrService dimse, DicomLocalAeService localAe, DicomInstanceRepository instances,
                  SendJobService sendJobs) {
        this.dimse = dimse;
        this.localAe = localAe;
        this.instances = instances;
        this.sendJobs = sendJobs;
    }

    @Override
    public List<QrStudyRow> find(DicomController.RemoteAeDto s, String studyDateRange, String modality)
            throws IOException {
        Map<String, String> keys = new LinkedHashMap<>();
        if (studyDateRange != null) {
            keys.put("StudyDate", studyDateRange);
        }
        List<QrStudyRow> rows = dimse.findStudiesForQr(s.host(), s.port(), s.aeTitle(), keys, s.tls(), s.find());
        List<QrStudyRow> out = new ArrayList<>();
        for (QrStudyRow r : rows) {
            if (r.studyInstanceUid() == null || r.studyInstanceUid().isBlank()) {
                continue;
            }
            if (modality == null) {
                out.add(r);
                continue;
            }
            QrStudyRow withMods = hasModality(r) ? r : withModalities(s, r);
            if (modalitySet(withMods.modality()).contains(modality)) {
                out.add(withMods);
            }
        }
        return out;
    }

    private static boolean hasModality(QrStudyRow r) {
        return r.modality() != null && !r.modality().isBlank();
    }

    static Set<String> modalitySet(String modalities) {
        Set<String> mods = new LinkedHashSet<>();
        if (modalities != null) {
            for (String m : modalities.split("[\\\\,\\s]+")) {
                if (!m.isBlank()) {
                    mods.add(m.trim().toUpperCase());
                }
            }
        }
        return mods;
    }

    /** ModalitiesInStudy を返さない PACS は、シリーズ一覧から補う（補わずに絞ると全件が落ちる）。 */
    private QrStudyRow withModalities(DicomController.RemoteAeDto s, QrStudyRow r) throws IOException {
        Set<String> mods = new LinkedHashSet<>();
        for (var se : dimse.findSeries(s.host(), s.port(), s.aeTitle(), r.studyInstanceUid(), Map.of(), s.tls())) {
            if (se.modality() != null && !se.modality().isBlank()) {
                mods.add(se.modality().trim());
            }
        }
        return new QrStudyRow(r.studyInstanceUid(), r.patientId(), r.patientName(), r.patientBirthDate(),
                r.patientSex(), r.studyDate(), r.studyDescription(), r.accessionNumber(), String.join("\\", mods),
                r.numberOfStudyRelatedSeries(), r.numberOfStudyRelatedInstances());
    }

    @Override
    public void retrieve(DicomController.RemoteAeDto s, String studyUid, int expected) throws IOException {
        // 同じ検査を別の取得（事前取得など）が取っている間は待ち、先に揃っていればそれを使う
        IOException failure = StudyFetchLocks.withLock(studyUid, () -> {
            long have = storedCount(studyUid);
            if (have > 0 && (expected <= 0 || have >= expected)) {
                return null;
            }
            try {
                dimse.moveStudy(s.host(), s.port(), s.aeTitle(), studyUid, localAe.aeTitle(), s.tls(), MOVE_TIMEOUT_MS);
            } catch (IOException e) {
                return e;
            }
            return null;
        });
        if (failure != null) {
            throw failure;
        }
        long end = System.currentTimeMillis() + ARRIVAL_GRACE_MS;
        while (true) {
            long have = storedCount(studyUid);
            if (have > 0 && (expected <= 0 || have >= expected)) {
                return;
            }
            if (System.currentTimeMillis() >= end) {
                throw new IOException(have == 0 ? "no-instances" : "partial");
            }
            try {
                Thread.sleep(200);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted");
            }
        }
    }

    @Override
    public long storedCount(String studyUid) {
        return instances.countByStudyInstanceUid(studyUid);
    }

    @Override
    public SendResult send(DicomController.RemoteAeDto d, String studyUid, BooleanSupplier cancelled) {
        SendJobService.Status st = sendJobs.submit(List.of(new DicomSendService.Selection(studyUid, List.of())),
                d.host(), d.port(), d.aeTitle(), localAe.aeTitle(), d.tls(), DicomSendService.Options.defaults());
        boolean asked = false;
        while (st.state() == SendJobService.State.QUEUED || st.state() == SendJobService.State.RUNNING) {
            if (!asked && cancelled.getAsBoolean()) {
                sendJobs.cancel(st.jobId());
                asked = true;
            }
            try {
                Thread.sleep(25);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                sendJobs.cancel(st.jobId());
                return new SendResult(st.total(), st.sent(), st.failed(), true, null);
            }
            st = sendJobs.get(st.jobId());
        }
        return new SendResult(st.total(), st.sent(), st.failed(), st.state() == SendJobService.State.CANCELLED,
                st.error());
    }
}
