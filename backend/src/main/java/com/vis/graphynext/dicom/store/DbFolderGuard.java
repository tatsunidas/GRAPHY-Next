/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.stream.Stream;

/**
 * 利用者が選んだ書き出し先・取り込み元が、使用中の DB フォルダ（索引の DB と保管庫）と重ならないかを見る。
 * 中へ書き出すと保管庫に余計なファイルが混ざり、中や親から取り込むと保管庫の画像を自分自身へ取り込み直す。
 *
 * <p>比較は文字列ではなく {@link Files#isSameFile}（リンク経由や、大文字小文字を区別しないファイル系でも同じ扱いになる）。
 */
@Component
public class DbFolderGuard {

    /** 重なるので受け付けないときの符号（応答の本文に載せる。パスは載せない）。 */
    public static final String CODE = "inside-db-folder";

    public static final class Rejected extends IllegalArgumentException {
        public Rejected() {
            super(CODE);
        }
    }

    private final List<Path> roots;

    @Autowired
    public DbFolderGuard(@Value("${graphy.db.folder:}") String dbFolder, StorageLayout layout) {
        this(dbFolder == null || dbFolder.isBlank() ? null : Path.of(dbFolder), layout.root());
    }

    /** @param dbFolder 未設定なら null（保管庫だけを守る）。 */
    public DbFolderGuard(Path dbFolder, Path storageDir) {
        this.roots = Stream.of(dbFolder, storageDir)
                .filter(java.util.Objects::nonNull)
                .map(p -> p.toAbsolutePath().normalize())
                .toList();
    }

    /** 書き出し先: DB フォルダそのものか、その中なら拒否（親は、新しい名前で作るだけなので許す）。 */
    public void requireOutside(Path target) {
        if (roots.stream().anyMatch(root -> within(target, root))) {
            throw new Rejected();
        }
    }

    /** 取り込み元: DB フォルダそのもの・その中・DB フォルダを含む親なら拒否。 */
    public void requireNoOverlap(Path source) {
        if (roots.stream().anyMatch(root -> within(source, root) || within(root, source))) {
            throw new Rejected();
        }
    }

    /** {@code child} が {@code parent} と同じか、その下にあるか。 */
    private static boolean within(Path child, Path parent) {
        if (!Files.exists(parent)) {
            return false;
        }
        for (Path p = real(child); p != null; p = p.getParent()) {
            try {
                if (Files.exists(p) && Files.isSameFile(p, parent)) {
                    return true;
                }
            } catch (IOException e) {
                // 読めない階層は一致しないとみなして、上の階層を見る
            }
        }
        return false;
    }

    /** 実体のパス。まだ無い・読めないときは、正規化した絶対パス。 */
    private static Path real(Path p) {
        try {
            return p.toRealPath();
        } catch (IOException e) {
            return p.toAbsolutePath().normalize();
        }
    }
}
