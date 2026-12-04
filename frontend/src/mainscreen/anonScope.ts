/**
 * 匿名化の対象スタディの決め方（純関数）。
 *
 * 🔴 対象になるのは「一覧の行頭でチェックしたスタディ」だけ。行を選択（クリック）しただけのものは
 * 対象にしない（2026-12-04 ユーザー指示）。選択は見た目の強調にすぎず、書き出す件数を決める操作としては
 * 気づきにくい。1 件のつもりが他の症例まで出る事故（2026-08-20）を、チェックという明示の操作に限って防ぐ。
 * 検索結果全体は `wholeList` を明示的に ON にしたときだけ。
 */
export type AnonScope =
  | { kind: "whole" }
  | { kind: "checked"; uids: string[] }
  | { kind: "none" };

export function resolveAnonScope(wholeList: boolean, checkedUids: readonly string[]): AnonScope {
  if (wholeList) return { kind: "whole" };
  // チェックの重複と空文字は数えない（同じスタディを二重に書き出さない）。
  const uids = Array.from(new Set(checkedUids.filter((u) => u)));
  return uids.length > 0 ? { kind: "checked", uids } : { kind: "none" };
}
