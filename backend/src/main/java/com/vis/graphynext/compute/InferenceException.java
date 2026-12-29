/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

/** 推論サーバーの接続で止めた理由。{@link #reason()} は画面で訳すコード。 */
public final class InferenceException extends RuntimeException {
    private final String reason;

    public InferenceException(String reason) {
        this(reason, null);
    }

    public InferenceException(String reason, String detail) {
        super(detail == null ? reason : reason + ": " + detail);
        this.reason = reason;
    }

    public String reason() {
        return reason;
    }
}
