/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.compute;

import io.airlift.compress.zstd.ZstdDecompressor;

import java.io.IOException;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

/**
 * nnInteractive の配列形式（"NNIA" 版 1）の読み書き。中身は blosc2 のチャンク
 * （Blosc/c-blosc2 の README_CHUNK_FORMAT.rst）。送りは無圧縮（memcpy）のチャンク、受けは
 * サーバーが返す ZSTD・フィルタ無し（と、全ゼロ・同値の繰り返し・memcpy）だけを読む。ほかは断る。
 */
final class BlosArrays {

    private static final byte[] MAGIC = "NNIA".getBytes(StandardCharsets.US_ASCII);
    private static final int CHUNK_HEADER = 32;
    static final int CHUNK_BYTES = 1 << 30;

    private BlosArrays() {
    }

    /**
     * 配列を順に書く。{@code totalBytes} は shape と型から決まる大きさで、{@link #write} に渡した合計が一致すること。
     */
    static final class Writer {
        private final OutputStream out;
        private final long total;
        private long written;
        private int chunkLeft;

        Writer(OutputStream out, String dtype, long[] shape, long totalBytes, int itemSize) throws IOException {
            this.out = out;
            this.total = totalBytes;
            byte[] name = dtype.getBytes(StandardCharsets.US_ASCII);
            ByteBuffer h = le(8 + name.length + shape.length * 8 + 4);
            h.put(MAGIC).put((byte) 1).put((byte) 1).put((byte) shape.length).put((byte) name.length).put(name);
            for (long s : shape) {
                h.putLong(s);
            }
            h.putInt((int) ((totalBytes + CHUNK_BYTES - 1) / CHUNK_BYTES));
            out.write(h.array());
            this.itemSize = itemSize;
        }

        private final int itemSize;

        void write(byte[] b, int len) throws IOException {
            int off = 0;
            while (off < len) {
                if (chunkLeft == 0) {
                    chunkLeft = (int) Math.min(CHUNK_BYTES, total - written);
                    if (chunkLeft <= 0) {
                        throw new IOException("array longer than declared");
                    }
                    ByteBuffer h = le(16 + CHUNK_HEADER);
                    h.putLong(chunkLeft).putLong(chunkLeft + CHUNK_HEADER);
                    // 版 5・形式版 1・flags=拡張ヘッダ(0x01|0x04)＋memcpy(0x02)＋分割なし(0x10)
                    h.put((byte) 5).put((byte) 1).put((byte) 0x17).put((byte) itemSize);
                    h.putInt(chunkLeft).putInt(chunkLeft).putInt(chunkLeft + CHUNK_HEADER);
                    out.write(h.array()); // 残り 16 バイト（フィルタ等）は 0
                }
                int n = Math.min(chunkLeft, len - off);
                out.write(b, off, n);
                off += n;
                chunkLeft -= n;
                written += n;
            }
        }

        void finish() throws IOException {
            if (written != total) {
                throw new IOException("array shorter than declared");
            }
            out.flush();
        }
    }

    /** 読んだ配列。{@code data} はリトルエンディアンの生の値。 */
    record Array(String dtype, long[] shape, byte[] data) {
    }

    /** 1 バイト型（uint8・bool）だけを読む（受けるのはマスクの差分だけ）。{@code maxBytes} を超える宣言は断る。 */
    static Array readBytesArray(byte[] buf, long maxBytes) {
        try {
            ByteBuffer b = ByteBuffer.wrap(buf).order(ByteOrder.LITTLE_ENDIAN);
            byte[] magic = new byte[4];
            b.get(magic);
            int version = b.get();
            int codec = b.get();
            int ndim = b.get();
            int nameLen = b.get();
            if (!Arrays.equals(magic, MAGIC) || version != 1 || codec != 1 || ndim < 1 || ndim > 4
                    || nameLen < 1 || nameLen > 16) {
                throw bad("array header");
            }
            byte[] name = new byte[nameLen];
            b.get(name);
            String dtype = new String(name, StandardCharsets.US_ASCII);
            if (!dtype.equals("uint8") && !dtype.equals("bool")) {
                throw bad("dtype " + dtype);
            }
            long[] shape = new long[ndim];
            long n = 1;
            for (int i = 0; i < ndim; i++) {
                shape[i] = b.getLong();
                if (shape[i] < 0 || shape[i] > maxBytes) {
                    throw bad("shape");
                }
                n = Math.multiplyExact(n, shape[i]);
            }
            if (n > maxBytes) {
                throw bad("too large");
            }
            byte[] out = new byte[(int) n];
            int chunks = b.getInt();
            int at = 0;
            for (int c = 0; c < chunks; c++) {
                long ulen = b.getLong();
                long clen = b.getLong();
                if (ulen < 0 || ulen > out.length - at || clen < CHUNK_HEADER || clen > b.remaining()) {
                    throw bad("chunk size");
                }
                chunk(buf, b.position(), (int) clen, out, at, (int) ulen);
                b.position(b.position() + (int) clen);
                at += (int) ulen;
            }
            if (at != out.length || b.hasRemaining()) {
                throw bad("payload size");
            }
            return new Array(dtype, shape, out);
        } catch (InferenceException e) {
            throw e;
        } catch (RuntimeException e) { // 途中で切れている・展開できない
            throw bad("corrupt array");
        }
    }

    private static void chunk(byte[] src, int start, int clen, byte[] dst, int dstOff, int ulen) {
        ByteBuffer h = ByteBuffer.wrap(src, start, clen).slice().order(ByteOrder.LITTLE_ENDIAN);
        int flags = h.get(2) & 0xff;
        int nbytes = h.getInt(4);
        int blocksize = h.getInt(8);
        int cbytes = h.getInt(12);
        if ((flags & 0x05) != 0x05 || nbytes != ulen || cbytes != clen) {
            throw bad("chunk header");
        }
        int flags2 = h.get(30) & 0xff;
        int blosc2 = h.get(31) & 0xff;
        int special = (blosc2 >> 4) & 0x7;
        if (flags2 != 0 || (blosc2 & 0x0f) != 0) { // 辞書・遅延・可変長ブロックは読まない
            throw bad("unsupported chunk");
        }
        if (special != 0) {
            if (special == 1) {
                Arrays.fill(dst, dstOff, dstOff + ulen, (byte) 0);
            } else if (special == 3 && (src[start + 3] & 0xff) == 1 && clen == CHUNK_HEADER + 1) {
                Arrays.fill(dst, dstOff, dstOff + ulen, src[start + CHUNK_HEADER]);
            } else {
                throw bad("special chunk " + special);
            }
            return;
        }
        for (int i = 16; i < 22; i++) {
            if (src[start + i] != 0) {
                throw bad("filtered chunk");
            }
        }
        if ((flags & 0x02) != 0) { // memcpy
            if (clen != CHUNK_HEADER + ulen) {
                throw bad("memcpy chunk");
            }
            System.arraycopy(src, start + CHUNK_HEADER, dst, dstOff, ulen);
            return;
        }
        if ((flags >> 5) != 4) {
            throw bad("codec " + (flags >> 5));
        }
        if (blocksize <= 0) {
            throw bad("blocksize");
        }
        int blocks = (int) (((long) ulen + blocksize - 1) / blocksize);
        boolean split = (flags & 0x10) == 0;
        int typesize = src[start + 3] & 0xff;
        ZstdDecompressor zstd = new ZstdDecompressor();
        for (int blk = 0; blk < blocks; blk++) {
            int neblock = (int) Math.min(blocksize, ulen - (long) blk * blocksize);
            // 端数のブロックは分割されない
            int streams = split && neblock == blocksize && typesize > 1 ? typesize : 1;
            int size = neblock / streams;
            int p = h.getInt(CHUNK_HEADER + blk * 4);
            int o = dstOff + blk * blocksize;
            for (int s = 0; s < streams; s++) {
                if (p < CHUNK_HEADER || p > clen - 4) {
                    throw bad("block offset");
                }
                int csize = h.getInt(p);
                p += 4;
                if (csize == 0) {
                    Arrays.fill(dst, o, o + size, (byte) 0);
                } else if (csize < 0) {
                    if ((src[start + p] & 1) == 0) {
                        throw bad("run token");
                    }
                    Arrays.fill(dst, o, o + size, (byte) -csize);
                    p += 1;
                } else {
                    if (csize > clen - p) {
                        throw bad("stream size");
                    }
                    if (csize == size) {
                        System.arraycopy(src, start + p, dst, o, size);
                    } else if (zstd.decompress(src, start + p, csize, dst, o, size) != size) {
                        throw bad("zstd size");
                    }
                    p += csize;
                }
                o += size;
            }
        }
    }

    private static ByteBuffer le(int n) {
        return ByteBuffer.allocate(n).order(ByteOrder.LITTLE_ENDIAN);
    }

    private static InferenceException bad(String detail) {
        return new InferenceException("bad-response", detail);
    }
}
