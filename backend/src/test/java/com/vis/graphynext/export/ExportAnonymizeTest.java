/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import com.vis.graphynext.anonymize.AnonymizeMaskStore;
import com.vis.graphynext.dicom.DicomPhantomFactory;
import com.vis.graphynext.importer.ImportService;
import com.vis.graphynext.nondicom.FfmpegLocator;
import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.Sequence;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.UID;
import org.dcm4che3.data.VR;
import org.dcm4che3.io.DicomInputStream;
import org.dcm4che3.io.DicomOutputStream;
import org.dcm4che3.media.DicomDirReader;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.MethodOrderer;
import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestMethodOrder;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.stream.Stream;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * 媒体の書き出しの匿名化。出力の全ファイルの中身とパスを元の ID・氏名・UID・日付・施設名で探して 0 件。
 * 同じ検索が実名の書き出しでは見つかることを先に確かめる。
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.NONE,
        properties = {
                "spring.datasource.url=jdbc:h2:mem:exportanonit;DB_CLOSE_DELAY=-1",
                "graphy.dicom.scp.enabled=false"
        })
@TestMethodOrder(MethodOrderer.OrderAnnotation.class)
class ExportAnonymizeTest {

    @TempDir
    static Path tmp;

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("graphy.dicom.storage-dir", () -> tmp.resolve("store").toString());
    }

    @Autowired
    ImportService importService;
    @Autowired
    ExportService exportService;
    @Autowired
    AnonymizeMaskStore masks;
    @Autowired
    FfmpegLocator ffmpeg;

    private static final String ROOT = "1.2.392.999.77.";
    private static final List<String> SECRETS = List.of("yamada", "hanako", "suzuki", "pid-998877", "pid-112233",
            "acc-5551", "20260315", "2026-03-15", "19700504", "sakura", ROOT);

    private static final Map<String, List<String>> SERIES = new LinkedHashMap<>(); // study -> series
    private static boolean seeded;
    private static boolean withVideo;

    private static Attributes base(String modality, String sopClass, int study, int series, int instance,
            String patientId, String patientName) {
        Attributes a = DicomPhantomFactory.scImage(patientId, ROOT + study, ROOT + study + "." + series,
                ROOT + study + "." + series + "." + instance);
        a.setString(Tag.SpecificCharacterSet, VR.CS, "ISO_IR 100");
        a.setString(Tag.PatientName, VR.PN, patientName);
        a.setString(Tag.PatientBirthDate, VR.DA, "19700504");
        a.setString(Tag.PatientAge, VR.AS, "055Y");
        a.setString(Tag.PatientSex, VR.CS, "F");
        a.setString(Tag.PatientWeight, VR.DS, "52");
        a.setString(Tag.PatientComments, VR.LT, "seen with " + patientName);
        a.setString(Tag.Modality, VR.CS, modality);
        a.setString(Tag.SOPClassUID, VR.UI, sopClass);
        a.setString(Tag.StudyDate, VR.DA, "20260315");
        a.setString(Tag.ContentDate, VR.DA, "20260315");
        a.setString(Tag.AccessionNumber, VR.SH, "ACC-5551");
        a.setString(Tag.InstitutionName, VR.LO, "Sakura General Hospital");
        a.setString(Tag.StudyDescription, VR.LO, "CT of " + patientName);
        a.setString(Tag.SeriesDescription, VR.LO, "series for " + patientName);
        a.setString(Tag.ProtocolName, VR.LO, "Sakura protocol");
        a.setString(Tag.SeriesNumber, VR.IS, Integer.toString(series));
        a.setString(Tag.InstanceNumber, VR.IS, Integer.toString(instance));
        a.setString(Tag.FrameOfReferenceUID, VR.UI, ROOT + study + ".9");
        // 辞書に無い属性・私有タグ・オーバーレイ・アイコンに紛れた値
        a.setString(Tag.ContentDescription, VR.LO, "note PID-998877 " + patientName);
        a.setString(0x00090010, VR.LO, "ACME");
        a.setString(0x00091001, VR.LO, "secret " + patientName);
        a.setBytes(0x60003000, VR.OW, "YAMADA-overlay!!".getBytes(StandardCharsets.US_ASCII));
        a.setString(0x60004000, VR.LT, "overlay " + patientName);
        Attributes icon = new Attributes();
        icon.setBytes(Tag.PixelData, VR.OB, "HANAKO-icon-pixels".getBytes(StandardCharsets.US_ASCII));
        a.newSequence(Tag.IconImageSequence, 1).add(icon);
        a.setInt(Tag.Rows, VR.US, 16);
        a.setInt(Tag.Columns, VR.US, 16);
        byte[] px = new byte[256];
        java.util.Arrays.fill(px, (byte) 200);
        a.setBytes(Tag.PixelData, VR.OB, px);
        return a;
    }

    private static void register(Attributes a) {
        List<String> list = SERIES.computeIfAbsent(a.getString(Tag.StudyInstanceUID), k -> new ArrayList<>());
        String se = a.getString(Tag.SeriesInstanceUID);
        if (!list.contains(se)) {
            list.add(se);
        }
    }

    private static void write(Path dir, Attributes a) throws IOException {
        register(a);
        DicomPhantomFactory.writeFile(dir.resolve(a.getString(Tag.SOPInstanceUID) + ".dcm"), a, UID.ExplicitVRLittleEndian);
    }

    private static void writeEncapsulated(Path dir, Attributes a, String tsuid, byte[] frame) throws IOException {
        register(a);
        a.remove(Tag.PixelData);
        try (DicomOutputStream out = new DicomOutputStream(dir.resolve(a.getString(Tag.SOPInstanceUID) + ".dcm").toFile())) {
            out.writeDataset(a.createFileMetaInformation(tsuid), a);
            out.writeHeader(Tag.PixelData, VR.OB, -1);
            out.writeHeader(Tag.Item, null, 0);
            out.writeHeader(Tag.Item, null, (frame.length + 1) & ~1);
            out.write(frame);
            if (frame.length % 2 != 0) {
                out.write(0);
            }
            out.writeHeader(Tag.SequenceDelimitationItem, null, 0);
        }
    }

    /** Exif（APP1）とコメント（COM）に患者名を持つ JPEG。 */
    static byte[] jpegWithMetadata() throws IOException {
        BufferedImage img = new BufferedImage(16, 16, BufferedImage.TYPE_BYTE_GRAY);
        for (int i = 0; i < 16; i++) {
            img.getRaster().setSample(i, i, 0, 255);
        }
        ByteArrayOutputStream plain = new ByteArrayOutputStream();
        ImageIO.write(img, "jpg", plain);
        byte[] p = plain.toByteArray();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(p, 0, 2);
        segment(out, 0xE1, "Exif\0\0Artist=YAMADA HANAKO");
        segment(out, 0xFE, "PID-998877 Sakura");
        out.write(p, 2, p.length - 2);
        return out.toByteArray();
    }

    private static void segment(ByteArrayOutputStream out, int marker, String body) throws IOException {
        byte[] b = body.getBytes(StandardCharsets.US_ASCII);
        out.write(0xFF);
        out.write(marker);
        out.write((b.length + 2) >> 8);
        out.write((b.length + 2) & 0xFF);
        out.write(b);
    }

    private byte[] video(Path dir) throws Exception {
        Path out = dir.resolve("v.mp4");
        Process p = new ProcessBuilder(ffmpeg.resolve(), "-y", "-v", "error",
                "-f", "lavfi", "-i", "testsrc=duration=1:size=320x240:rate=15",
                "-f", "lavfi", "-i", "sine=duration=1",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest",
                "-metadata", "title=YAMADA HANAKO", "-metadata", "comment=PID-998877 Sakura",
                "-metadata", "creation_time=2026-03-15T10:00:00Z", out.toString())
                .redirectErrorStream(true).redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
        assertEquals(0, p.waitFor());
        return Files.readAllBytes(out);
    }

    private boolean ffmpegAvailable() {
        try {
            Process p = new ProcessBuilder(ffmpeg.resolve(), "-version").redirectOutput(ProcessBuilder.Redirect.DISCARD).start();
            return p.waitFor() == 0;
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized void seed() throws Exception {
        if (seeded) {
            return;
        }
        Path dir = Files.createDirectories(tmp.resolve("src"));
        String p1 = "PID-998877";
        String n1 = "YAMADA^HANAKO";
        // 1: CT 3 枚（非圧縮）
        for (int i = 1; i <= 3; i++) {
            Attributes ct = base("CT", UID.CTImageStorage, 1, 1, i, p1, n1);
            ct.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, i);
            ct.setDouble(Tag.ImageOrientationPatient, VR.DS, 1, 0, 0, 0, 1, 0);
            write(dir, ct);
        }
        // 2: Exif とコメントつきの JPEG
        Attributes jpg = base("MR", UID.MRImageStorage, 1, 2, 1, p1, n1);
        writeEncapsulated(dir, jpg, UID.JPEGBaseline8Bit, jpegWithMetadata());
        // 3: 焼き込みの記録が無い SC（除く）
        write(dir, base("SC", UID.SecondaryCaptureImageStorage, 1, 3, 1, p1, n1));
        // 4: マスクを塗れる US
        write(dir, base("US", UID.UltrasoundImageStorage, 1, 4, 1, p1, n1));
        masks.put(new AnonymizeMaskStore.SeriesMask(ROOT + "1.4", List.of(),
                List.of(new AnonymizeMaskStore.Rect(0, 0, 16, 4))));
        // 5: SR・PDF・PR（除く）
        Attributes sr = base("SR", UID.BasicTextSRStorage, 1, 5, 1, p1, n1);
        sr.remove(Tag.PixelData);
        write(dir, sr);
        Attributes pdf = base("DOC", UID.EncapsulatedPDFStorage, 1, 6, 1, p1, n1);
        pdf.remove(Tag.PixelData);
        pdf.setBytes(Tag.EncapsulatedDocument, VR.OB, "%PDF YAMADA ".getBytes(StandardCharsets.US_ASCII));
        write(dir, pdf);
        Attributes pr = base("PR", UID.GrayscaleSoftcopyPresentationStateStorage, 1, 7, 1, p1, n1);
        pr.remove(Tag.PixelData);
        write(dir, pr);
        // 6: KO（文章と人名の項目、CT への参照）
        Attributes ko = base("KO", UID.KeyObjectSelectionDocumentStorage, 1, 8, 1, p1, n1);
        ko.remove(Tag.PixelData);
        ko.setString(Tag.ValueType, VR.CS, "CONTAINER");
        Sequence content = ko.newSequence(Tag.ContentSequence, 2);
        Attributes text = new Attributes();
        text.setString(Tag.ValueType, VR.CS, "TEXT");
        text.setString(Tag.TextValue, VR.UT, "Finding for YAMADA HANAKO");
        content.add(text);
        Attributes image = new Attributes();
        image.setString(Tag.ValueType, VR.CS, "IMAGE");
        Attributes ref = new Attributes();
        ref.setString(Tag.ReferencedSOPClassUID, VR.UI, UID.CTImageStorage);
        ref.setString(Tag.ReferencedSOPInstanceUID, VR.UI, ROOT + "1.1.2");
        image.newSequence(Tag.ReferencedSOPSequence, 1).add(ref);
        content.add(image);
        write(dir, ko);
        // 7: 2 人目の患者の MR（エコー 2 本。片方は 1 位置だけ＝空白画像が要る）
        for (int[] c : new int[][] {{1, 1, 0}, {2, 1, 1}, {3, 2, 0}}) {
            Attributes mr = base("MR", UID.MRImageStorage, 2, 1, c[0], "PID-112233", "SUZUKI^TARO");
            mr.setString(Tag.EchoNumbers, VR.IS, Integer.toString(c[1]));
            mr.setDouble(Tag.ImagePositionPatient, VR.DS, 0, 0, c[2]);
            mr.setDouble(Tag.ImageOrientationPatient, VR.DS, 1, 0, 0, 0, 1, 0);
            write(dir, mr);
        }
        // 8: 付帯情報と音声を持つ動画
        withVideo = ffmpegAvailable();
        if (withVideo) {
            Attributes xc = base("XC", UID.VideoPhotographicImageStorage, 1, 9, 1, p1, n1);
            xc.setString(Tag.BurnedInAnnotation, VR.CS, "NO");
            xc.setInt(Tag.Rows, VR.US, 240);
            xc.setInt(Tag.Columns, VR.US, 320);
            xc.setInt(Tag.NumberOfFrames, VR.IS, 15);
            xc.setString(Tag.FrameTime, VR.DS, "66.7");
            writeEncapsulated(dir, xc, UID.MPEG4HP41, video(tmp));
        }
        importService.importPaths(List.of(dir.toString()));
        seeded = true;
    }

    private static List<ExportService.Selection> selections() {
        return SERIES.entrySet().stream().map(e -> new ExportService.Selection(e.getKey(), e.getValue())).toList();
    }

    private Path export(String name, ExportService.Anonymize anonymize) throws Exception {
        Path out = tmp.resolve(name);
        try (ExportService.Sink sink = new ExportService.DirSink(out)) {
            exportService.write(selections(), ExportService.Options.forViewer(true, anonymize), sink,
                    new ExportService.Progress());
        }
        return out;
    }

    private static List<Path> files(Path root) throws IOException {
        try (Stream<Path> s = Files.walk(root)) {
            return s.filter(Files::isRegularFile).toList();
        }
    }

    /** 出力の相対パスと中身（バイト列そのもの）から、元の値を探す。ビューア本体（固定の成果物）は除かない。 */
    private static TreeSet<String> found(Path root) throws IOException {
        TreeSet<String> hits = new TreeSet<>();
        for (Path f : files(root)) {
            String hay = root.relativize(f).toString().toLowerCase(Locale.ROOT) + "\n"
                    + new String(Files.readAllBytes(f), StandardCharsets.ISO_8859_1).toLowerCase(Locale.ROOT);
            for (String s : SECRETS) {
                if (hay.contains(s)) {
                    hits.add(s);
                }
            }
        }
        return hits;
    }

    private static Attributes read(Path p) throws IOException {
        try (DicomInputStream in = new DicomInputStream(p.toFile())) {
            return in.readDataset();
        }
    }

    @Test
    @Order(1)
    void realNameExportContainsTheOriginalValues() throws Exception {
        seed();
        Path out = export("real", null);
        assertEquals(new TreeSet<>(SECRETS), found(out), "検索が効くことの確認");
    }

    @Test
    @Order(2)
    void anonymizedExportContainsNoneOfThem() throws Exception {
        seed();
        Path out = export("anon", new ExportService.Anonymize("de-identified", "ANON-0001"));
        assertEquals(new TreeSet<String>(), found(out));

        List<Attributes> images = new ArrayList<>();
        for (Path f : files(out.resolve("DICOM"))) {
            images.add(read(f));
        }
        TreeSet<String> modalities = new TreeSet<>();
        images.forEach(a -> modalities.add(a.getString(Tag.Modality)));
        // SC・SR・PDF・PR は入らない
        assertEquals(new TreeSet<>(withVideo ? List.of("CT", "KO", "MR", "US", "XC") : List.of("CT", "KO", "MR", "US")),
                modalities);
        assertEquals(withVideo ? 10 : 9, images.size());
        TreeSet<String> patients = new TreeSet<>();
        for (Attributes a : images) {
            patients.add(a.getString(Tag.PatientID));
            assertEquals("de-identified", a.getString(Tag.PatientName));
            assertEquals("YES", a.getString(Tag.PatientIdentityRemoved));
            for (int tag : new int[] {Tag.PatientAge, Tag.PatientWeight, Tag.PatientComments, Tag.IconImageSequence,
                    0x60003000, 0x00091001}) {
                assertTrue(!a.contains(tag), Integer.toHexString(tag));
            }
            assertEquals(null, a.getString(Tag.PatientSex));
        }
        assertEquals(new TreeSet<>(List.of("ANON-0001", "ANON-0002")), patients);

        // KO は CT の新しい UID を指し、SOP クラスは壊れない。文章の項目は無い
        Attributes ko = images.stream().filter(a -> "KO".equals(a.getString(Tag.Modality))).findFirst().orElseThrow();
        Sequence content = ko.getSequence(Tag.ContentSequence);
        assertEquals(1, content.size());
        Attributes ref = content.get(0).getNestedDataset(Tag.ReferencedSOPSequence);
        assertEquals(UID.CTImageStorage, ref.getString(Tag.ReferencedSOPClassUID));
        Attributes target = images.stream()
                .filter(a -> a.getString(Tag.SOPInstanceUID).equals(ref.getString(Tag.ReferencedSOPInstanceUID)))
                .findFirst().orElseThrow();
        assertEquals("CT", target.getString(Tag.Modality));

        // US はマスクの範囲（上 4 行。余白の 2 画素ぶん広がる）が 0
        Attributes us = images.stream().filter(a -> "US".equals(a.getString(Tag.Modality))).findFirst().orElseThrow();
        byte[] px = us.getBytes(Tag.PixelData);
        assertEquals(0, px[0]);
        assertEquals((byte) 200, px[255]);
        assertEquals("NO", us.getString(Tag.BurnedInAnnotation));

        // DICOMDIR は匿名化後の内容で、指すファイルが実在する
        TreeSet<String> dirPatients = new TreeSet<>();
        int referenced = 0;
        try (DicomDirReader r = new DicomDirReader(out.resolve("DICOMDIR").toFile())) {
            for (Attributes pat = r.readFirstRootDirectoryRecord(); pat != null; pat = r.readNextDirectoryRecord(pat)) {
                dirPatients.add(pat.getString(Tag.PatientID));
                for (Attributes st = r.readLowerDirectoryRecord(pat); st != null; st = r.readNextDirectoryRecord(st)) {
                    for (Attributes se = r.readLowerDirectoryRecord(st); se != null; se = r.readNextDirectoryRecord(se)) {
                        for (Attributes im = r.readLowerDirectoryRecord(se); im != null; im = r.readNextDirectoryRecord(im)) {
                            Path f = out.resolve(String.join("/", im.getStrings(Tag.ReferencedFileID)));
                            assertEquals(read(f).getString(Tag.SOPInstanceUID), im.getString(Tag.ReferencedSOPInstanceUIDInFile));
                            referenced++;
                        }
                    }
                }
            }
        }
        assertEquals(patients, dirPatients);
        assertEquals(images.size(), referenced);
        assertTrue(Files.isDirectory(out.resolve("DICOM/ANON-0001/NoDate/Series1")));

        // ビューアの配置情報は、匿名化後のシリーズと画像の UID を指す
        var layouts = new com.fasterxml.jackson.databind.ObjectMapper()
                .readTree(out.resolve("VIEWER/layouts.json").toFile());
        TreeSet<String> seriesUids = new TreeSet<>();
        TreeSet<String> sops = new TreeSet<>();
        images.forEach(a -> {
            seriesUids.add(a.getString(Tag.SeriesInstanceUID));
            sops.add(a.getString(Tag.SOPInstanceUID));
        });
        assertTrue(layouts.size() >= 4, "layouts " + layouts.size());
        layouts.fieldNames().forEachRemaining(k -> assertTrue(seriesUids.contains(k), k));
        layouts.forEach(l -> l.get("cells").forEach(c -> assertTrue(sops.contains(c.get("sopInstanceUid").asText()))));
        // 穴を埋める空白画像も匿名化されている（上の全文検索の対象に入っている）
        var blanks = new com.fasterxml.jackson.databind.ObjectMapper().readTree(out.resolve("VIEWER/blanks.json").toFile());
        assertEquals(1, blanks.size());
        String file = blanks.elements().next().get(0).get("file").asText();
        assertEquals("ANON-0002", read(out.resolve("VIEWER/" + file)).getString(Tag.PatientID));
    }

    @Test
    @Order(3)
    void videoLosesMetadataAndAudioButKeepsTheMp4() throws Exception {
        seed();
        assumeTrue(withVideo, "ffmpeg が無い");
        Path out = tmp.resolve("anon");
        Path mp4 = files(out.resolve("VIDEO")).get(0);
        Process p = new ProcessBuilder(ffmpeg.resolve(), "-hide_banner", "-i", mp4.toString()).redirectErrorStream(true).start();
        String info = new String(p.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
        p.waitFor();
        assertTrue(info.contains("Video: h264"), info);
        assertTrue(!info.contains("Audio:") && !info.contains("title") && !info.contains("creation_time"), info);
    }

    @Test
    @Order(4)
    void planCountsWhatIsLeftOut() throws Exception {
        seed();
        ExportService.AnonymizePlan plan = exportService.anonymizePlan(selections());
        assertEquals(withVideo ? 14 : 13, plan.total());
        assertEquals(plan.total() - 4, plan.included());
        assertEquals(2, plan.patients());
        assertEquals(1, plan.excluded().stream().mapToInt(ExportService.ExcludedSeries::burn).sum());
        assertEquals(3, plan.excluded().stream().mapToInt(ExportService.ExcludedSeries::document).sum());
        assertEquals(0, plan.excluded().stream().mapToInt(ExportService.ExcludedSeries::other).sum());
    }

    @Test
    @Order(5)
    void jobNamesTheOutputWithTheNewIdAndRefusesWhenNothingIsLeft() throws Exception {
        seed();
        ExportJobService jobs = new ExportJobService(exportService);
        Path dest = Files.createDirectories(tmp.resolve("jobs"));
        ExportJobService.Status done = await(jobs, jobs.submit(selections(), false, true, dest.toString(),
                new ExportService.Anonymize(null, null)).jobId());
        assertEquals(ExportJobService.State.DONE, done.state(), done.error());
        assertEquals("graphy-export_ANON-0001_+1.zip", Path.of(done.outputPath()).getFileName().toString());

        ExportJobService.Status none = await(jobs, jobs.submit(
                List.of(new ExportService.Selection(ROOT + "1", List.of(ROOT + "1.3", ROOT + "1.5"))), false, false,
                dest.toString(), new ExportService.Anonymize(null, null)).jobId());
        assertEquals(ExportJobService.State.FAILED, none.state());
        assertNotNull(none.error());
        try (Stream<Path> s = Files.list(dest)) {
            assertEquals(1, s.count(), "空の出力を残さない");
        }
    }

    private static ExportJobService.Status await(ExportJobService jobs, String id) throws InterruptedException {
        long end = System.currentTimeMillis() + 60_000;
        while (System.currentTimeMillis() < end) {
            ExportJobService.Status s = jobs.get(id);
            if (s.state() == ExportJobService.State.DONE || s.state() == ExportJobService.State.FAILED) {
                return s;
            }
            Thread.sleep(20);
        }
        throw new AssertionError("timeout");
    }

    @Test
    @Order(6)
    void onlyAsciiNamesAreAccepted() {
        for (String bad : new String[] {"山田", "a\\b", "x".repeat(65)}) {
            org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                    () -> new ExportService.Anonymize(bad, "ANON-0001"), bad);
        }
    }

    /** 消す処理そのものの負例: 追加の消去を通さないと残る値が、通すと消える（JPEG・JPEG 2000 のコメント）。 */
    @Test
    @Order(7)
    void pixelMetadataIsBlankedWithoutChangingLength() throws Exception {
        byte[] jpeg = jpegWithMetadata();
        int length = jpeg.length;
        assertTrue(new String(jpeg, StandardCharsets.ISO_8859_1).contains("YAMADA"));
        byte[] j2k = j2kWithComment();
        assertTrue(new String(j2k, StandardCharsets.ISO_8859_1).contains("YAMADA"));
        Class<?> c = Class.forName("com.vis.graphynext.anonymize.MediaMetadataScrubber");
        for (var call : Map.of("blankJpegMetadata", jpeg, "blankJpeg2000Comments", j2k).entrySet()) {
            var m = c.getDeclaredMethod(call.getKey(), byte[].class);
            m.setAccessible(true);
            m.invoke(null, (Object) call.getValue());
            assertTrue(!new String(call.getValue(), StandardCharsets.ISO_8859_1).contains("YAMADA"), call.getKey());
        }
        assertEquals(length, jpeg.length);
        var img = ImageIO.read(new java.io.ByteArrayInputStream(jpeg));
        assertEquals(16, img.getWidth());
        assertTrue(img.getRaster().getSample(3, 3, 0) > 200 && img.getRaster().getSample(12, 3, 0) < 50);
    }

    /** 主ヘッダとタイルのヘッダの両方にコメントを持つ、最小の形の JPEG 2000 コードストリーム。 */
    private static byte[] j2kWithComment() throws IOException {
        ByteArrayOutputStream tile = new ByteArrayOutputStream();
        segment(tile, 0x64, "\0\1YAMADA tile");
        tile.write(new byte[] {(byte) 0xFF, (byte) 0x93, 1, 2, 3, 4});
        int psot = 12 + tile.size();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(new byte[] {(byte) 0xFF, 0x4F});
        segment(out, 0x64, "\0\1YAMADA main");
        out.write(new byte[] {(byte) 0xFF, (byte) 0x90, 0, 10, 0, 0, 0, 0, 0, (byte) psot, 0, 1});
        out.write(tile.toByteArray());
        out.write(new byte[] {(byte) 0xFF, (byte) 0xD9});
        return out.toByteArray();
    }
}
