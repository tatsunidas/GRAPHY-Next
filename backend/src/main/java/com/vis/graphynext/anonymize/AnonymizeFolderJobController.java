/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.anonymize;

import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.util.List;
import java.util.Map;

/** 匿名化してフォルダ・ZIP へ書き出すジョブ API（standalone だけ）。画素の焼き込み消去は扱わない。 */
@RestController
@RequestMapping("/api/anonymizer/folder-jobs")
@Profile("standalone")
public class AnonymizeFolderJobController {

    /** @param zip ZIP にまとめる。@param destination 出力先の親フォルダ（絶対パス。この中に新しい名前で作る）。 */
    public record JobRequest(List<String> studyUids, List<String> options, String replacePatientName,
                             String replacePatientId, boolean zip, String destination) {
    }

    private final AnonymizeFolderJobService jobs;
    private final AnonymizeService service;

    public AnonymizeFolderJobController(AnonymizeFolderJobService jobs, AnonymizeService service) {
        this.jobs = jobs;
        this.service = service;
    }

    @PostMapping
    public ResponseEntity<Object> submit(@RequestBody JobRequest req) {
        if (req == null) {
            return ResponseEntity.badRequest().build();
        }
        AnonymizeController.AnonRequest ar = new AnonymizeController.AnonRequest(req.studyUids(), req.options(),
                req.replacePatientName(), req.replacePatientId(), null, null, null, false, req.destination());
        AnonymizeController.validate(ar);
        AnonymizeConfig cfg = AnonymizeController.toConfig(ar);
        if (cfg.hasOption(AnonymizeConfig.Option.CleanPixelData)) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST,
                    "このジョブは画素の焼き込み消去（CleanPixelData）に対応していません");
        }
        AnonymizeService.Preflight pre = service.preflight(req.studyUids());
        if (pre.resolvable() == 0) {
            throw new ResponseStatusException(HttpStatus.CONFLICT,
                    "匿名化できるインスタンスが 0 件のため出力しませんでした（索引 " + pre.indexed() + " 件）");
        }
        try {
            return ResponseEntity.ok(jobs.submit(req.studyUids(), cfg, req.zip(), req.destination(), pre.indexed()));
        } catch (com.vis.graphynext.dicom.store.DbFolderGuard.Rejected e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.badRequest().body(Map.of("error", e.getMessage()));
        }
    }

    @GetMapping("/{jobId}")
    public ResponseEntity<AnonymizeFolderJobService.Status> get(@PathVariable String jobId) {
        AnonymizeFolderJobService.Status s = jobs.get(jobId);
        return s == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(s);
    }

    @PostMapping("/{jobId}/cancel")
    public ResponseEntity<AnonymizeFolderJobService.Status> cancel(@PathVariable String jobId) {
        AnonymizeFolderJobService.Status s = jobs.cancel(jobId);
        return s == null ? ResponseEntity.notFound().build() : ResponseEntity.ok(s);
    }
}
