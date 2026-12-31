/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.export;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.util.List;
import java.util.Map;

/**
 * ROI/マスクの DICOM 書き出しエンドポイント。マスク→DICOM SEG（S1）、ROI→RTSTRUCT（S2）。
 * 生成した DICOM は standalone のローカル保管庫に取り込み、新シリーズとして返す
 * （設計 {@code fw/dicom-seg-rtstruct-design.md}）。
 */
@RestController
@RequestMapping("/api/dicom")
public class DicomExportController {

    private final SegExportService segService;
    private final RtStructExportService rtStructService;
    private final GspsExportService gspsService;
    private final RtStructReadService rtStructReadService;
    private final SegReadService segReadService;
    private final RtDoseExportService rtDoseService;
    private final RtDoseReadService rtDoseReadService;
    private final RtPlanReadService rtPlanReadService;

    public DicomExportController(SegExportService segService, RtStructExportService rtStructService,
            RtStructReadService rtStructReadService, SegReadService segReadService,
            RtDoseExportService rtDoseService, GspsExportService gspsService, RtDoseReadService rtDoseReadService,
            RtPlanReadService rtPlanReadService) {
        this.rtPlanReadService = rtPlanReadService;
        this.rtDoseReadService = rtDoseReadService;
        this.gspsService = gspsService;
        this.segService = segService;
        this.rtStructService = rtStructService;
        this.rtStructReadService = rtStructReadService;
        this.segReadService = segReadService;
        this.rtDoseService = rtDoseService;
    }

    /** マスク群を DICOM SEG（BINARY）として保存し、新 Series/SOP UID を返す。 */
    @PostMapping("/seg")
    public SegExportService.Result exportSeg(@RequestBody SegExportRequest req) {
        try {
            return segService.export(req);
        } catch (SegOverlapException e) {
            throw e;
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "DICOM SEG の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 2D ベクタ ROI 群を DICOM RT Structure Set として保存し、新 Series/SOP UID を返す。 */
    @PostMapping("/rtstruct")
    public RtStructExportService.Result exportRtStruct(@RequestBody RtStructExportRequest req) {
        try {
            return rtStructService.export(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTSTRUCT の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 2D の ROI・注釈を DICOM GSPS（PR シリーズ）として保存し、新 Series/SOP UID を返す。 */
    @PostMapping("/gsps")
    public GspsExportService.Result exportGsps(@RequestBody GspsExportRequest req) {
        try {
            return gspsService.export(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "GSPS の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    /**
     * 線量分布を DICOM RT Dose として保存し、新 Series/SOP UID を返す（host API の H23）。
     *
     * <p>結果の {@code warnings} には「出力はしたが DICOM の要求を満たしていない点」が入る
     * （核医学の線量評価には RT Plan が無いので Type 1C を満たせない、など）。
     * <b>呼び出し側はこれをユーザーに見せること。</b>
     */
    @PostMapping("/rtdose")
    public RtDoseExportService.Result exportRtDose(@RequestBody RtDoseExportRequest req) {
        try {
            return rtDoseService.export(req);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTDOSE の保存に失敗しました: " + e.getMessage(), e);
        }
    }

    /** シリーズ内の RTDOSE の見出し（画素は含まない）。 */
    @GetMapping("/rtdose/list")
    public List<RtDoseReadService.Summary> listRtDose(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid) {
        try {
            return rtDoseReadService.list(studyUid, seriesUid);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTDOSE の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /** RTDOSE の線量格子（Gy または相対値）。読めない理由は 400 の本文の先頭の語で返す。 */
    @GetMapping("/rtdose")
    public RtDoseReadService.Grid readRtDose(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid, @RequestParam(value = "sop", required = false) String sopUid) {
        try {
            return rtDoseReadService.read(studyUid, seriesUid, sopUid);
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTDOSE の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /** シリーズ内の RTPLAN（ビーム・制御点・MU）。患者を特定する項目は含めない。 */
    @GetMapping("/rtplan")
    public List<RtPlanReadService.Plan> readRtPlan(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid) {
        try {
            return rtPlanReadService.read(studyUid, seriesUid);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTPLAN の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 指定 RTSTRUCT シリーズを読み、ROI 輪郭（患者座標 mm）を返す（frontend が ROI へ復元）。 */
    @GetMapping("/rtstruct")
    public List<RtStructRoiDto> readRtStruct(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid) {
        try {
            return rtStructReadService.read(studyUid, seriesUid);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "RTSTRUCT の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /**
     * 指定 SEG シリーズの<b>セグメントの見出しだけ</b>を返す（マスク平面は含まない）。
     *
     * <p>「どのセグメントを使うか」を選ばせる画面のためのもの。{@code /seg} は 1 セグメントあたり
     * 512×512×スライス数の Base64 を返すので、名前を出すためだけに呼ぶには重すぎる。
     * セグメントは<b>番号の昇順</b>で返るので、i 番目 ＝ シリーズレイアウトのチャンネル i。
     */
    @GetMapping("/seg/segments")
    public SegImportResult readSegSegments(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid,
            @RequestParam(value = "instance", required = false) String instance) {
        try {
            SegImportResult res = segReadService.readSegments(studyUid, seriesUid, instance);
            return res != null ? res : new SegImportResult(0, 0, List.of());
        } catch (SegRejectedException e) {
            throw e;
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "SEG の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /**
     * 指定 SEG シリーズを読み、セグメント毎のマスク平面を返す（frontend が Cornerstone labelmap へ復元）。
     * {@code segments=12,13} でセグメント番号を絞れる（全身モデルの SEG は全部だと 1 GB 近い JSON になる）。
     */
    @GetMapping("/seg")
    public SegImportResult readSeg(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid,
            @RequestParam(value = "segments", required = false) List<Integer> segments,
            @RequestParam(value = "instance", required = false) String instance) {
        try {
            SegImportResult res = segReadService.read(studyUid, seriesUid,
                    segments == null || segments.isEmpty() ? null : new java.util.HashSet<>(segments), instance);
            return res != null ? res : new SegImportResult(0, 0, List.of());
        } catch (SegRejectedException e) {
            throw e;
        } catch (IllegalArgumentException e) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, e.getMessage(), e);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "SEG の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /** シリーズ内の SEG の一覧（画素は読まない）。 */
    @GetMapping("/seg/instances")
    public List<SegInstance> readSegInstances(@RequestParam("study") String studyUid,
            @RequestParam("series") String seriesUid) {
        try {
            return segReadService.instances(studyUid, seriesUid);
        } catch (IOException e) {
            throw new ResponseStatusException(HttpStatus.INTERNAL_SERVER_ERROR,
                    "SEG の読込に失敗しました: " + e.getMessage(), e);
        }
    }

    /** 重なる塗りは Label Map で書けない。画面が文を組めるように、名前と画素数を返す。 */
    @ExceptionHandler(SegOverlapException.class)
    public ResponseEntity<Map<String, Object>> segOverlap(SegOverlapException e) {
        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("status", HttpStatus.BAD_REQUEST.value());
        body.put("error", e.getClass().getSimpleName());
        body.put("message", e.getMessage());
        body.put("code", "OVERLAP");
        body.put("first", e.first());
        body.put("second", e.second());
        body.put("pixels", e.pixels());
        return ResponseEntity.badRequest().body(body);
    }

    /** 取り込まない SEG。画面が理由ごとの文を出せるように、分類と長さを返す。 */
    @ExceptionHandler(SegRejectedException.class)
    public ResponseEntity<Map<String, Object>> segRejected(SegRejectedException e) {
        Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("status", HttpStatus.BAD_REQUEST.value());
        body.put("error", e.getClass().getSimpleName());
        body.put("message", e.getMessage());
        body.put("code", e.code());
        body.put("expectedBytes", e.expectedBytes());
        body.put("actualBytes", e.actualBytes());
        return ResponseEntity.badRequest().body(body);
    }
}
