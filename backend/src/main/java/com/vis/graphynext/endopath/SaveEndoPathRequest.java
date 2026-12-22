/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

/** 経路の一式の保存。{@code version} は読んだときの版（初回は null）。 */
public record SaveEndoPathRequest(String json, int pathCount, Long version) {
}
