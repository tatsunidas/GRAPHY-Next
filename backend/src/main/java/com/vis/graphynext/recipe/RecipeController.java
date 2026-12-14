/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

import org.springframework.context.annotation.Profile;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/** 自動化のレシピ（取り寄せ → 送信）の API（standalone だけ）。失敗は {@code {"error":"<固定の符号>"}}。 */
@RestController
@Profile("standalone")
@RequestMapping("/api/recipes")
public class RecipeController {

    public record RunRequest(List<String> studyUids) {
    }

    private final RecipeService recipes;
    private final RecipeRunService runs;

    public RecipeController(RecipeService recipes, RecipeRunService runs) {
        this.recipes = recipes;
        this.runs = runs;
    }

    private static ResponseEntity<Object> fail(RecipeService.RecipeException e) {
        return ResponseEntity.status(e.status).body(Map.of("error", e.getMessage()));
    }

    @GetMapping
    public List<Recipe> list() {
        return recipes.list();
    }

    @PutMapping
    public ResponseEntity<Object> replace(@RequestBody(required = false) List<Recipe> body) {
        try {
            return ResponseEntity.ok(recipes.replaceAll(body));
        } catch (RecipeService.RecipeException e) {
            return fail(e);
        }
    }

    @PostMapping("/{id}/preview")
    public ResponseEntity<Object> preview(@PathVariable String id) {
        try {
            return ResponseEntity.ok(recipes.preview(id));
        } catch (RecipeService.RecipeException e) {
            return fail(e);
        }
    }

    @PostMapping("/{id}/runs")
    public ResponseEntity<Object> start(@PathVariable String id, @RequestBody(required = false) RunRequest body) {
        try {
            return ResponseEntity.ok(runs.start(id, body == null ? null : body.studyUids()));
        } catch (RecipeService.RecipeException e) {
            return fail(e);
        }
    }

    @GetMapping("/runs/{runId}")
    public ResponseEntity<Object> get(@PathVariable String runId) {
        RecipeRunService.Status s = runs.get(runId);
        return s == null ? ResponseEntity.status(404).body(Map.of("error", "unknown-run")) : ResponseEntity.ok(s);
    }

    @PostMapping("/runs/{runId}/cancel")
    public ResponseEntity<Object> cancel(@PathVariable String runId) {
        RecipeRunService.Status s = runs.cancel(runId);
        return s == null ? ResponseEntity.status(404).body(Map.of("error", "unknown-run")) : ResponseEntity.ok(s);
    }
}
