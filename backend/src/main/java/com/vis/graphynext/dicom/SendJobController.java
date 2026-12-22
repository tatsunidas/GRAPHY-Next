/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom;

import com.vis.graphynext.dicom.store.SendJobService;
import org.springframework.context.annotation.Profile;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/** DICOM Send のジョブ API（standalone のみ）。引数は {@code POST /api/dicom/send} と同じ。 */
@RestController
@Profile("standalone")
@RequestMapping("/api/dicom/send/jobs")
public class SendJobController {

    private final SendJobService jobs;
    private final DicomLocalAeService localAe;

    public SendJobController(SendJobService jobs, DicomLocalAeService localAe) {
        this.jobs = jobs;
        this.localAe = localAe;
    }

    @PostMapping
    public SendJobService.Status submit(@RequestBody DicomController.SendRequest req) {
        var selections = DicomController.selectionsOf(req);
        var options = DicomController.optionsOf(req);
        boolean noStudy = selections.stream().allMatch(s -> s == null || s.studyUid() == null || s.studyUid().isBlank());
        if (noStudy) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "送る検査がありません");
        }
        if (req.host() == null || req.host().isBlank() || req.calledAet() == null || req.calledAet().isBlank()
                || req.port() < 1 || req.port() > 65535) {
            throw new ResponseStatusException(HttpStatus.BAD_REQUEST, "宛先が不正です");
        }
        return jobs.submit(selections, req.host(), req.port(), req.calledAet(),
                DicomController.callingAetOf(req, localAe), req.tls(), options);
    }

    @GetMapping("/{jobId}")
    public SendJobService.Status get(@PathVariable String jobId) {
        SendJobService.Status s = jobs.get(jobId);
        if (s == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        return s;
    }

    @PostMapping("/{jobId}/cancel")
    public SendJobService.Status cancel(@PathVariable String jobId) {
        SendJobService.Status s = jobs.cancel(jobId);
        if (s == null) {
            throw new ResponseStatusException(HttpStatus.NOT_FOUND);
        }
        return s;
    }
}
