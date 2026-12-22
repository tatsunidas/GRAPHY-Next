/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.export;

import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;

/**
 * 画像の書き出し（DICOM）用に、1 件分の DICOM を返す。応答はバイト列（ストリームにしない。失敗は JSON の {@code error}）。
 * standalone だけ。
 */
@RestController
@RequestMapping("/api/export")
public class ViewDicomController {

    private static final MediaType APPLICATION_DICOM = MediaType.parseMediaType("application/dicom");

    /** @param display null なら元のファイルをそのまま返す。 */
    public record Request(String studyUid, String seriesUid, String sopUid, DisplayDto display) {
    }

    public record DisplayDto(Double windowCenter, Double windowWidth, Boolean invert) {
    }

    private final ViewDicomService service;
    private final boolean standalone;

    public ViewDicomController(ViewDicomService service, Environment env) {
        this.service = service;
        this.standalone = env.acceptsProfiles(Profiles.of("standalone"));
    }

    @PostMapping("/view-dicom")
    public ResponseEntity<?> viewDicom(@RequestBody Request req) {
        if (!standalone) {
            return error(HttpStatus.CONFLICT, "unsupported");
        }
        ViewDicomService.Display display = null;
        if (req.display() != null) {
            DisplayDto d = req.display();
            if (d.windowCenter() == null || d.windowWidth() == null) {
                return error(HttpStatus.BAD_REQUEST, "bad-display");
            }
            display = new ViewDicomService.Display(d.windowCenter(), d.windowWidth(), Boolean.TRUE.equals(d.invert()));
        }
        try {
            byte[] body = service.build(req.studyUid(), req.seriesUid(), req.sopUid(), display);
            return ResponseEntity.ok().contentType(APPLICATION_DICOM).contentLength(body.length).body(body);
        } catch (ViewDicomService.ViewDicomException e) {
            return switch (e.code()) {
                case "bad-display" -> error(HttpStatus.BAD_REQUEST, e.code());
                case "not-found" -> error(HttpStatus.NOT_FOUND, e.code());
                default -> error(HttpStatus.CONFLICT, "unsupported");
            };
        }
    }

    private static ResponseEntity<Map<String, String>> error(HttpStatus s, String code) {
        return ResponseEntity.status(s).contentType(MediaType.APPLICATION_JSON).body(Map.of("error", code));
    }
}
