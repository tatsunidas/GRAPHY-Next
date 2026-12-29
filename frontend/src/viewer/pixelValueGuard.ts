/*
 * 画素値の扱いを迂回する書き方を見つける検査の本体（`pixelValueGuard.test.ts` が全ソースに掛ける）。
 *
 * 値の欠落・回り込み・二重校正は、画面の見た目では気づきにくい。そのため「16bit の配列を作る」
 * 「校正の情報を自分で読む」「保存の入口を通さず派生シリーズを作る」を、理由を書いた例外だけに限る。
 */

export type Rule = "int16Array" | "calibrationRead" | "rawEncode" | "derivedSave";

export const PATTERNS: Record<Exclude<Rule, "derivedSave">, RegExp> = {
  int16Array: /\bnew\s+(?:Int16|Uint16)Array\b|\b(?:Int16|Uint16)Array\s*\.\s*(?:from|of)\b/g,
  calibrationRead: /["'`]modalityLutModule["'`]|\bpreScale\b|x0028105[234]|\b(?:image|img)\??\s*\.\s*(?:slope|intercept)\b/g,
  // 別の意味の同名関数（マスクの圧縮）があるので、係数化の関数を取り込んでいるかで見る。
  rawEncode: /\bimport\s*\{[^}]*\bencodeFrames\b[^}]*\}\s*from\s*["'][^"']*derivedSeriesEncode["']/g,
};

const SAVE_ENDPOINT = /["'`]\/api\/series\/derived(?:\/volume)?["'`]/;
const SAVE_ENTRY = /\bencodeForSave\s*\(/;

/** 例外。ファイル（`src/` からの相対）→ 規則 → [件数, 理由]。派生シリーズの保存は件数 1。 */
export type Allowed = Record<string, Partial<Record<Rule, readonly [number, string]>>>;

/** `code` はコメントを除いたソース。返すのは、例外の一覧と合わない箇所（多くても少なくても）。 */
export function violations(files: ReadonlyArray<{ path: string; code: string }>, allowed: Allowed): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const { path, code } of files) {
    const counts: Partial<Record<Rule, number>> = {};
    for (const [rule, re] of Object.entries(PATTERNS) as Array<[Rule, RegExp]>) {
      const n = code.match(re)?.length ?? 0;
      if (n) counts[rule] = n;
    }
    if (SAVE_ENDPOINT.test(code) && !SAVE_ENTRY.test(code)) counts.derivedSave = 1;
    for (const rule of ["int16Array", "calibrationRead", "rawEncode", "derivedSave"] as const) {
      const found = counts[rule] ?? 0;
      const expected = allowed[path]?.[rule]?.[0] ?? 0;
      if (found !== expected) out.push(`${path}: ${rule} が ${found} 件（例外の一覧は ${expected} 件）`);
    }
    seen.add(path);
  }
  for (const path of Object.keys(allowed)) if (!seen.has(path)) out.push(`${path}: 例外の一覧にあるがファイルが無い`);
  return out;
}
