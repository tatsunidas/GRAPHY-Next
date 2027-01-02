/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.radiomics;

/**
 * 位置だけがずれたマスクをそろえ直して当てた量。画素番号どうしで重ねた場合から、画像の右・下へ何画素（何 mm）動かしたか
 * （左・上は負）。画面の取り込みの {@code GridShift} と同じ。
 */
public record MaskShift(int right, int down, double rightMm, double downMm) {}
