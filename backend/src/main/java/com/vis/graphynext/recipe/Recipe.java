/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.recipe;

/**
 * 「取り寄せ → 送信」のレシピ。取り寄せ元・送り先は登録済みの AE タイトルで持ち、接続先は実行のたびに引く。
 *
 * @param modality null なら絞らない
 * @param skipMcpConfirm 外部 AI クライアントからの起動で、画面の確認を省くか（既定 false）
 */
public record Recipe(String id, String name, String sourceAet, String destAet, String modality, DateRange dateRange,
                     boolean skipMcpConfirm) {

    /** @param kind today / yesterday / pastDays / any。@param days pastDays のときだけ 1〜30 */
    public record DateRange(String kind, Integer days) {
    }
}
