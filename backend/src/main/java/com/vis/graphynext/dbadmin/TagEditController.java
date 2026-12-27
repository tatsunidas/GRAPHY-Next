/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dbadmin;

import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 任意の DICOM タグの編集（standalone のローカル保管庫だけ。web は PACS の値を書き換える標準の手段が無いので読むだけ）。
 * 決まりに合わない編集は 400 で、行ごとの理由（{@code problems}）を返す。
 */
@RestController
@Profile("standalone")
public class TagEditController {

    private final TagEditService service;

    public TagEditController(TagEditService service) {
        this.service = service;
    }

    public record Request(TagEditService.Scope scope, List<TagEditService.Edit> edits) {
    }

    /** 書かずに、範囲の画像数と「今の値が見えていた値と異なる」画像数を返す。 */
    @PostMapping("/api/dbadmin/tags/preview")
    public TagEditService.Preview preview(@RequestBody Request req) {
        return service.preview(req.scope(), req.edits());
    }

    public record ScopeRequest(TagEditService.Scope scope) {
    }

    /** 範囲内の画像の文字集合を UTF-8 へ変換する（宣言と中身のテキストを一緒に書き直す）。 */
    @PostMapping("/api/dbadmin/tags/convert-charset")
    public TagEditService.Result convertCharset(@RequestBody ScopeRequest req) {
        return service.convertToUtf8(req.scope());
    }

    @PostMapping("/api/dbadmin/tags/apply")
    public TagEditService.Result apply(@RequestBody Request req) {
        return service.apply(req.scope(), req.edits());
    }

    @ExceptionHandler(TagEditService.InvalidEditException.class)
    public ResponseEntity<Map<String, Object>> invalid(TagEditService.InvalidEditException e) {
        return ResponseEntity.badRequest().body(Map.of("error", "invalid-tag-edit", "problems", e.problems()));
    }
}
