/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { httpGet, httpSend } from "../http";
import type { Recipe, RecipePreview, RunStatus } from "./recipeView";

/** standalone のみ（web では 404）。 */
export const fetchRecipes = () => httpGet<Recipe[]>("/api/recipes");

/** 全置換。保存後の一覧（id が採番される）を返す。誤りは 400 {error:コード}。 */
export const saveRecipes = (list: Recipe[]) => httpSend<Recipe[]>("/api/recipes", "PUT", list);

/** 照会だけ（データは動かない）。 */
export const previewRecipe = (id: string) => httpSend<RecipePreview>(`/api/recipes/${encodeURIComponent(id)}/preview`, "POST");

/** preview で見せた検査だけを実行する（すぐ返る。同時に 1 件）。 */
export const runRecipe = (id: string, studyUids: string[]) =>
  httpSend<RunStatus>(`/api/recipes/${encodeURIComponent(id)}/runs`, "POST", { studyUids });

export const fetchRecipeRun = (runId: string) => httpGet<RunStatus>(`/api/recipes/runs/${encodeURIComponent(runId)}`);

export const cancelRecipeRun = (runId: string) => httpSend<RunStatus>(`/api/recipes/runs/${encodeURIComponent(runId)}/cancel`, "POST");
