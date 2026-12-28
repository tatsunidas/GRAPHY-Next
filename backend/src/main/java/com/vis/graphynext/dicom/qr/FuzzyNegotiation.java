/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * findscu に {@code --fuzzy} を付けたとき、相手があいまい一致（人名のあいまい照合）を受け入れたかを、
 * findscu の出力に出る A-ASSOCIATE-AC（相手の応答）の拡張ネゴシエーションから読む（純関数）。
 *
 * <p>拡張ネゴシエーションの情報は {@code info: [relational, datetime, fuzzy, timezone]} の順で、
 * 3 つ目が 1 なら受け入れ。応答に拡張ネゴシエーションが無い・3 つ目が 0 なら、相手は受けておらず、
 * 問い合わせは通常の照合（literal）で処理される。実測は dcm4che 5.34 の findscu の出力による。
 */
public final class FuzzyNegotiation {

    private static final Pattern AC_BLOCK = Pattern.compile("A-ASSOCIATE-AC\\[(.*?)\r?\n\\]", Pattern.DOTALL);
    private static final Pattern EXT_INFO = Pattern.compile("ExtendedNegotiation\\[.*?info:\\s*\\[([^\\]]*)\\]", Pattern.DOTALL);

    private FuzzyNegotiation() {
    }

    /** @return 応答（A-ASSOCIATE-AC）が見つかり、あいまい一致を受け入れていれば true。応答が読めないときは false */
    public static boolean accepted(String findscuOutput) {
        if (findscuOutput == null) {
            return false;
        }
        Matcher ac = AC_BLOCK.matcher(findscuOutput);
        if (!ac.find()) {
            return false;
        }
        Matcher ext = EXT_INFO.matcher(ac.group(1));
        while (ext.find()) {
            String[] bytes = ext.group(1).split(",");
            if (bytes.length >= 3 && "1".equals(bytes[2].trim())) {
                return true;
            }
        }
        return false;
    }
}
