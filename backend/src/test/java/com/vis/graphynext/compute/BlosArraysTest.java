/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.zip.GZIPInputStream;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

/**
 * 配列形式の読み書き。{@code inference/*.nnia} は公式の serialization.py と blosc2 4.18.0 で作った本物
 * （zstd・全ゼロ・同値の繰り返し・memcpy を含む）。{@code *.raw.gz} は元の値。
 */
class BlosArraysTest {

    static byte[] resource(String name) throws IOException {
        try (var in = BlosArraysTest.class.getResourceAsStream("/inference/" + name)) {
            return in.readAllBytes();
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"blob", "zeros", "ones", "random", "big", "halves", "memcpy"})
    void readsArraysMadeByTheOfficialSerializer(String name) throws IOException {
        byte[] want = new GZIPInputStream(new ByteArrayInputStream(resource(name + ".raw.gz"))).readAllBytes();
        BlosArrays.Array a = BlosArrays.readBytesArray(resource(name + ".nnia"), 1 << 24);
        assertEquals("uint8", a.dtype());
        assertEquals(want.length, Arrays.stream(a.shape()).reduce(1, (x, y) -> x * y));
        assertArrayEquals(want, a.data());
    }

    @Test
    void refusesTruncatedOversizedAndForeignData() throws IOException {
        byte[] good = resource("blob.nnia");
        assertThrows(InferenceException.class,
                () -> BlosArrays.readBytesArray(Arrays.copyOf(good, good.length - 7), 1 << 24));
        assertThrows(InferenceException.class, () -> BlosArrays.readBytesArray(good, 1000)); // 依頼より大きい
        byte[] magic = good.clone();
        magic[0] = 'X';
        assertThrows(InferenceException.class, () -> BlosArrays.readBytesArray(magic, 1 << 24));
        byte[] filtered = good.clone();
        int chunk = 8 + 5 + 3 * 8 + 4 + 16;
        filtered[chunk + 21] = 1; // shuffle フィルタ付きは読まない（直さず断る）
        assertThrows(InferenceException.class, () -> BlosArrays.readBytesArray(filtered, 1 << 24));
    }

    @Test
    void writtenArraysReadBack() throws IOException {
        byte[] v = new byte[24];
        for (int i = 0; i < v.length; i++) {
            v[i] = (byte) i;
        }
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        BlosArrays.Writer w = new BlosArrays.Writer(out, "uint8", new long[]{1, 2, 3, 4}, v.length, 1);
        w.write(Arrays.copyOfRange(v, 0, 10), 10);
        w.write(Arrays.copyOfRange(v, 10, 24), 14);
        w.finish();
        assertArrayEquals(v, BlosArrays.readBytesArray(out.toByteArray(), 100).data());
        // 公式の unpack_array で読めることは、この出力を python で確かめる（target/nnia-written.bin）
        Files.write(Path.of("target", "nnia-written.bin"), out.toByteArray());
    }
}
