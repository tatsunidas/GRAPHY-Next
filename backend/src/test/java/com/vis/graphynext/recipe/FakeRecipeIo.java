/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import com.vis.graphynext.dicom.DicomController;
import com.vis.graphynext.dicom.qr.QrStudyRow;

import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.function.BooleanSupplier;

/** レシピの 3 つの口の偽物。失敗・待ち合わせを試験から操作できる。 */
final class FakeRecipeIo implements RecipeIo {

    volatile List<QrStudyRow> rows = List.of();
    volatile IOException findFailure;
    volatile String lastRange = "<none>";
    volatile String lastModality = "<none>";
    final Set<String> retrieveFails = ConcurrentHashMap.newKeySet();
    final Map<String, SendResult> sendResults = new ConcurrentHashMap<>();
    final List<String> retrieved = new CopyOnWriteArrayList<>();
    final List<String> sent = new CopyOnWriteArrayList<>();
    final List<String> finds = new CopyOnWriteArrayList<>();
    /** 取り寄せの入口で待たせる。 */
    volatile CountDownLatch retrieveGate;
    /** 送信が始まったら数が減る。 */
    volatile CountDownLatch sendEntered = new CountDownLatch(1);
    /** true なら、送信は中止が来るまで返らない。 */
    volatile boolean sendBlocksUntilCancel;

    static QrStudyRow row(String uid) {
        return new QrStudyRow(uid, "P-" + uid, "NAME^" + uid, "", "", "20261214", "", "", "CT", 1, 2);
    }

    static List<QrStudyRow> rows(int n) {
        List<QrStudyRow> out = new ArrayList<>();
        for (int i = 0; i < n; i++) {
            out.add(row("1.2.t." + i));
        }
        return out;
    }

    @Override
    public List<QrStudyRow> find(DicomController.RemoteAeDto source, String range, String modality) throws IOException {
        finds.add(source.aeTitle());
        lastRange = String.valueOf(range);
        lastModality = String.valueOf(modality);
        if (findFailure != null) {
            throw findFailure;
        }
        return rows;
    }

    @Override
    public void retrieve(DicomController.RemoteAeDto source, String studyUid, int expected) throws IOException {
        CountDownLatch g = retrieveGate;
        if (g != null) {
            try {
                g.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
        if (retrieveFails.contains(studyUid)) {
            throw new IOException("boom");
        }
        retrieved.add(studyUid);
    }

    @Override
    public long storedCount(String studyUid) {
        return retrieved.contains(studyUid) ? 2 : 0;
    }

    @Override
    public SendResult send(DicomController.RemoteAeDto dest, String studyUid, BooleanSupplier cancelled) {
        sendEntered.countDown();
        if (sendBlocksUntilCancel) {
            while (!cancelled.getAsBoolean()) {
                try {
                    Thread.sleep(10);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
            }
            return new SendResult(2, 1, 0, true, null);
        }
        SendResult r = sendResults.getOrDefault(studyUid, new SendResult(2, 2, 0, false, null));
        if (r.ok()) {
            sent.add(studyUid);
        }
        return r;
    }
}
