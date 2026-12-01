/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin.hidden;

import org.springframework.context.annotation.Profile;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/** 検査の非表示（standalone のローカル DB のみ）。 */
@RestController
@Profile("standalone")
@RequestMapping("/api/dbadmin/hidden")
public class StudyHiddenController {

    private final StudyHiddenService service;

    public StudyHiddenController(StudyHiddenService service) {
        this.service = service;
    }

    public record SetRequest(List<String> studyUids, boolean hidden) {
    }

    @GetMapping
    public List<String> list() {
        return service.list();
    }

    /** 反映後の非表示の一覧を返す。 */
    @PostMapping
    public List<String> set(@RequestBody SetRequest req) {
        service.set(req == null ? null : req.studyUids(), req != null && req.hidden());
        return service.list();
    }
}
