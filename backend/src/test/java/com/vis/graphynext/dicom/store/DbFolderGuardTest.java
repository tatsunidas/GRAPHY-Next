/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.store;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

class DbFolderGuardTest {

    @TempDir
    Path tmp;

    private Path parent;
    private Path db;
    private Path store;
    private DbFolderGuard guard;

    @BeforeEach
    void setUp() throws IOException {
        parent = Files.createDirectories(tmp.resolve("parent"));
        db = Files.createDirectories(parent.resolve("db"));
        store = Files.createDirectories(db.resolve("dicom"));
        guard = new DbFolderGuard(db, store);
    }

    private void rejectedAsTarget(Path p) {
        assertThrows(DbFolderGuard.Rejected.class, () -> guard.requireOutside(p));
    }

    private void rejectedAsSource(Path p) {
        assertThrows(DbFolderGuard.Rejected.class, () -> guard.requireNoOverlap(p));
    }

    @Test
    void targetInsideDbFolderIsRejectedButParentIsAllowed() throws IOException {
        rejectedAsTarget(db);
        rejectedAsTarget(store);
        rejectedAsTarget(Files.createDirectories(db.resolve("sub")));
        assertDoesNotThrow(() -> guard.requireOutside(parent));
        Path sibling = Files.createDirectories(parent.resolve("db-copy"));
        assertDoesNotThrow(() -> guard.requireOutside(sibling));
    }

    @Test
    void sourceInsideOrContainingDbFolderIsRejected() throws IOException {
        rejectedAsSource(db);
        rejectedAsSource(store);
        rejectedAsSource(parent);
        rejectedAsSource(tmp);
        rejectedAsSource(store.resolve("not-yet-there.dcm"));
        Path sibling = Files.createDirectories(parent.resolve("db-copy"));
        assertDoesNotThrow(() -> guard.requireNoOverlap(sibling));
        assertDoesNotThrow(() -> guard.requireNoOverlap(sibling.resolve("missing")));
    }

    @Test
    void linksIntoTheDbFolderAreRejected() throws IOException {
        Path link = tmp.resolve("link");
        try {
            Files.createSymbolicLink(link, store);
        } catch (IOException | UnsupportedOperationException e) {
            assumeTrue(false, "この環境ではシンボリックリンクを作れない");
        }
        rejectedAsTarget(link);
        rejectedAsSource(link);
    }

    @Test
    void storageDirOutsideTheDbFolderIsProtectedToo() throws IOException {
        Path elsewhere = Files.createDirectories(tmp.resolve("elsewhere"));
        DbFolderGuard split = new DbFolderGuard(db, elsewhere);
        assertThrows(DbFolderGuard.Rejected.class, () -> split.requireOutside(elsewhere));
        DbFolderGuard unset = new DbFolderGuard((Path) null, elsewhere);
        assertThrows(DbFolderGuard.Rejected.class, () -> unset.requireOutside(elsewhere));
        assertDoesNotThrow(() -> unset.requireOutside(db));
    }
}
