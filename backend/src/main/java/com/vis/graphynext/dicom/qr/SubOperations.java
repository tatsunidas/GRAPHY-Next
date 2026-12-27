/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
package com.vis.graphynext.dicom.qr;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * C-MOVE／C-GET の最終の応答が伝える、個々の画像の送受信（サブオペレーション）の件数と、失敗した画像の UID。
 * movescu／getscu の出力（応答の件数つきの行と、応答のデータセットの Failed SOP Instance UID List）から読む。
 *
 * <p>🔴 status だけでは「一部が失敗」か「警告」かは分からない。status B000H は規格上「完了したが 1 つ以上の失敗」を
 * 含む警告の区分で、件数（{@code failed} と {@code warning}）が実際の中身を示す。件数を返さない相手では
 * 件数は null（不明）で、0 とは読まない。
 *
 * @param remaining  まだ処理されていない件数
 * @param completed  成功した件数
 * @param failed     失敗した件数
 * @param warning    警告つきで終わった件数
 * @param failedSopUids 失敗した画像の SOP Instance UID（相手が返したとき）。上限を超える分は切り捨てる
 */
public record SubOperations(Integer remaining, Integer completed, Integer failed, Integer warning,
                            List<String> failedSopUids) {

    /** 返す UID の最大数（応答を表示・保存する量を抑える）。 */
    public static final int MAX_UIDS = 500;

    /** 件数つきの応答行。最後に現れたものが最終の応答。 */
    private static final Pattern COUNTS = Pattern.compile(
            "C-(?:MOVE|GET)-RSP\\[pcid=\\d+, remaining=(\\d+), completed=(\\d+), failed=(\\d+), warning=(\\d+), status=([0-9a-fA-F]+)H");
    /** 応答のデータセットの Failed SOP Instance UID List（(0008,0058)）の行。UID は逆スラッシュでつながる。 */
    private static final Pattern FAILED_UIDS = Pattern.compile(
            "\\(0008,0058\\) UI \\[([^\\]\\r\\n]*)\\] FailedSOPInstanceUIDList");

    /** 失敗した件数が 1 以上か。件数が不明（null）なら false（失敗とは決めつけない）。 */
    public boolean hasFailures() {
        return failed != null && failed > 0;
    }

    /** 警告つきの件数が 1 以上か。 */
    public boolean hasWarnings() {
        return warning != null && warning > 0;
    }

    /**
     * 出力から最終の応答の件数を読む。件数つきの応答が 1 つも無ければ null（相手が件数を返さない・応答が無い）。
     */
    public static SubOperations parse(String output) {
        String out = output == null ? "" : output;
        Matcher m = COUNTS.matcher(out);
        Integer remaining = null;
        Integer completed = null;
        Integer failed = null;
        Integer warning = null;
        int lastEnd = -1;
        while (m.find()) {
            // 途中経過（ff00H/ff01H）も件数を持つ。最後のものが最終の状態。
            remaining = Integer.parseInt(m.group(1));
            completed = Integer.parseInt(m.group(2));
            failed = Integer.parseInt(m.group(3));
            warning = Integer.parseInt(m.group(4));
            lastEnd = m.end();
        }
        if (lastEnd < 0) {
            return null;
        }
        List<String> uids = new ArrayList<>();
        Matcher u = FAILED_UIDS.matcher(out);
        u.region(lastEnd, out.length()); // 最終の応答のデータセット（それより前の応答のものは含めない）
        while (u.find()) {
            for (String uid : u.group(1).split("\\\\")) {
                String s = uid.trim();
                if (!s.isEmpty() && uids.size() < MAX_UIDS) {
                    uids.add(s);
                }
            }
        }
        return new SubOperations(remaining, completed, failed, warning, List.copyOf(uids));
    }
}
