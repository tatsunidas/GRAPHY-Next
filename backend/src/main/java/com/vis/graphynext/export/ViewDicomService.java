/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import com.vis.graphynext.dicom.store.DicomInstance;
import com.vis.graphynext.dicom.store.DicomInstanceRepository;
import com.vis.graphynext.dicom.store.StorageLayout;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomInputStream.IncludeBulkData;
import org.dcm4che3.io.DicomOutputStream;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Date;
import java.util.Optional;

/**
 * 2D ビューアの「画像の書き出し」で DICOM を選んだときの、1 件分の DICOM を作る（standalone のローカル保管庫）。
 *
 * <p>元のファイルから<b>表示のタグだけ</b>を変えたコピーを返す。画素・転送構文・文字コード・UID・患者・検査・シリーズは変えない。
 * 変える前の値は Original Attributes Sequence（0400,0561）へ残す。{@code display} が無いときは元のバイト列をそのまま返す。
 */
@Service
public class ViewDicomService {

    static final String MODIFYING_SYSTEM = "GRAPHY-Next";

    /** 書き込む表示状態。窓はモダリティ値の空間（Rescale の後）。 */
    public record Display(double windowCenter, double windowWidth, boolean invert) {
    }

    /** 判別用の失敗。code は応答の {@code error}。 */
    public static class ViewDicomException extends RuntimeException {
        private final String code;

        ViewDicomException(String code) {
            super(code);
            this.code = code;
        }

        public String code() {
            return code;
        }
    }

    private final DicomInstanceRepository repo;
    private final StorageLayout layout;

    public ViewDicomService(DicomInstanceRepository repo, StorageLayout layout) {
        this.repo = repo;
        this.layout = layout;
    }

    @Transactional(readOnly = true)
    public byte[] build(String studyUid, String seriesUid, String sopUid, Display display) {
        if (display != null && !validDisplay(display)) {
            throw new ViewDicomException("bad-display");
        }
        Path file = resolve(studyUid, seriesUid, sopUid);
        try {
            if (display == null) {
                return Files.readAllBytes(file);
            }
            return rewrite(file, display, new Date());
        } catch (IOException e) {
            // 読めない・DICOM でない（DICOM のヘッダとして解釈できない）
            throw new ViewDicomException("unsupported");
        }
    }

    static boolean validDisplay(Display d) {
        return Double.isFinite(d.windowCenter()) && Double.isFinite(d.windowWidth()) && d.windowWidth() > 0;
    }

    private Path resolve(String studyUid, String seriesUid, String sopUid) {
        Optional<DicomInstance> row = sopUid == null || sopUid.isBlank() ? Optional.empty() : repo.findById(sopUid);
        if (row.isEmpty()
                || !row.get().getStudyInstanceUid().equals(studyUid)
                || !row.get().getSeriesInstanceUid().equals(seriesUid)) {
            throw new ViewDicomException("not-found");
        }
        Path p = layout.resolveForRead(row.get());
        if (p == null || !Files.isRegularFile(p)) {
            throw new ViewDicomException("not-found");
        }
        return p;
    }

    /** {@code source} を読み、表示のタグだけを変えた Part-10 のバイト列を返す（元は変えない）。 */
    static byte[] rewrite(Path source, Display display, Date now) throws IOException {
        Attributes fmi;
        Attributes ds;
        try (DicomInputStream in = new DicomInputStream(source.toFile())) {
            in.setIncludeBulkData(IncludeBulkData.URI); // 画素はヒープに載せず、書くときに元ファイルからコピーする
            fmi = in.readFileMetaInformation();
            if (fmi == null) {
                throw new IOException("not-part10");
            }
            ds = in.readDataset();
        }
        // 変えるタグの、変える前の値（無かったものは空の値で残す）
        Attributes original = new Attributes();
        int[] touched = display.invert()
                ? new int[] {Tag.WindowCenter, Tag.WindowWidth, Tag.VOILUTFunction, Tag.VOILUTSequence,
                        Tag.PresentationLUTShape}
                : new int[] {Tag.WindowCenter, Tag.WindowWidth, Tag.VOILUTFunction, Tag.VOILUTSequence};
        for (int t : touched) {
            if (ds.contains(t)) {
                original.addSelected(ds, t);
            } else if (t != Tag.VOILUTSequence) {
                original.setNull(t, vrOf(t));
            }
        }
        ds.remove(Tag.VOILUTSequence); // 規格では WC/WW より優先されるため、残すと書いた窓が効かない
        ds.setDouble(Tag.WindowCenter, VR.DS, display.windowCenter());
        ds.setDouble(Tag.WindowWidth, VR.DS, display.windowWidth());
        ds.setString(Tag.VOILUTFunction, VR.CS, "LINEAR_EXACT");
        if (display.invert()) {
            ds.setString(Tag.PresentationLUTShape, VR.CS, "INVERSE");
        }
        Sequence oas = ds.getSequence(Tag.OriginalAttributesSequence);
        if (oas == null) {
            oas = ds.newSequence(Tag.OriginalAttributesSequence, 1);
        }
        Attributes item = new Attributes();
        item.setNull(Tag.SourceOfPreviousValues, VR.LO);
        item.setDate(Tag.AttributeModificationDateTime, VR.DT, now);
        item.setString(Tag.ModifyingSystem, VR.LO, MODIFYING_SYSTEM);
        item.setString(Tag.ReasonForTheAttributeModification, VR.CS, "CORRECT");
        item.newSequence(Tag.ModifiedAttributesSequence, 1).add(original);
        oas.add(item);

        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        try (DicomOutputStream out = new DicomOutputStream(bos, org.dcm4che3.data.UID.ExplicitVRLittleEndian)) {
            out.writeDataset(fmi, ds);
        }
        return bos.toByteArray();
    }

    private static VR vrOf(int tag) {
        return switch (tag) {
            case Tag.WindowCenter, Tag.WindowWidth -> VR.DS;
            default -> VR.CS;
        };
    }
}
