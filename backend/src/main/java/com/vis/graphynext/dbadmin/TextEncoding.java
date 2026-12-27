package com.vis.graphynext.dbadmin;

import org.dcm4che3.data.Attributes;
import org.dcm4che3.data.SpecificCharacterSet;
import org.dcm4che3.data.Tag;
import org.dcm4che3.data.VR;

/**
 * DICOM のテキストの文字集合（0008,0005）まわりの検査と再符号化。
 *
 * <p>0008,0005 は 1 つの属性がデータセット全体のテキストの読み方を決める（PS3.5 6.1.2.3）。
 * 宣言だけを書き換えると、触っていない属性の中身まで化けるので、変えるときは必ず中身も書き直す。
 */
final class TextEncoding {

    private TextEncoding() {
    }

    /** 文字集合の宣言に従うテキストの VR。 */
    static boolean isText(VR vr) {
        return vr == VR.SH || vr == VR.LO || vr == VR.ST || vr == VR.LT || vr == VR.UT || vr == VR.UC
                || vr == VR.PN;
    }

    private static String delimiters(VR vr) {
        return vr == VR.PN ? "^=" : "\n\f\r";
    }

    /** {@code value} を {@code ds} が宣言する文字集合で書いて読み戻したとき、同じ文字列に戻るか。 */
    static boolean representable(Attributes ds, VR vr, String value) {
        if (!isText(vr) || value == null || value.isEmpty()) {
            return true;
        }
        SpecificCharacterSet scs = ds.getSpecificCharacterSet(vr);
        String d = delimiters(vr);
        return value.equals(scs.decode(scs.encode(value, d), d));
    }

    /** 宣言を UTF-8（ISO_IR 192）にして、中のテキストをすべて書き直す。すでに UTF-8 なら false。 */
    static boolean convertToUtf8(Attributes ds) {
        if (ds.getSpecificCharacterSet().isUTF8() && ds.getStrings(Tag.SpecificCharacterSet) != null
                && ds.getStrings(Tag.SpecificCharacterSet).length == 1) {
            return false;
        }
        com.vis.graphynext.dicom.Utf8Output.apply(ds); // 宣言を替える前に、今の宣言で全値（入れ子も）を復号する
        return true;
    }
}
