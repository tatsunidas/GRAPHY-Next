/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.endopath;

/** 経路の一式の読み出し結果。未保存のときは {@code json}・{@code version} が null。 */
public record EndoPathDto(String seriesUid, String json, int pathCount, String updatedAt, Long version) {
}
