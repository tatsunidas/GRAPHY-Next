// Windows の長いパス（260 文字超）への備え。保管庫のファイルのパスは
// `<DB フォルダ>/<StudyUID>/<SeriesUID>/<SOPUID>.dcm` で、UID は最長 64 文字（DICOM PS3.5 Table 6.2-1）。
//
// 🔴 electron を import しない（CI の Desktop ジョブは npm install しない）。

const { execFileSync } = require("node:child_process");

/** 区切り 3 つ＋UID 最長 64 文字 × 3＋「.dcm」。 */
const MAX_RELATIVE = 3 + 64 * 3 + 4;
const MAX_PATH = 260;

/** そのフォルダの下で起こり得る最長のパスの長さ。 */
function maxStoredPathLength(folder) {
  return String(folder).length + MAX_RELATIVE;
}

/** Windows で、保管庫のパスが 260 文字を超え得るか。Windows 以外にこの制限は無い。 */
function longPathRisk(folder, platform = process.platform) {
  return platform === "win32" && maxStoredPathLength(folder) >= MAX_PATH;
}

/** `reg query` の出力から LongPathsEnabled を読む。値が無い・読めないときは null（不明）。 */
function parseLongPathsEnabled(output) {
  const m = /LongPathsEnabled\s+REG_DWORD\s+0x([0-9a-fA-F]+)/.exec(String(output));
  return m ? parseInt(m[1], 16) !== 0 : null;
}

/** OS の「長いパスを有効にする」設定。Windows 以外・読めないときは null。設定は書き換えない。 */
function longPathsEnabled(platform = process.platform, exec = execFileSync) {
  if (platform !== "win32") return null;
  try {
    const out = exec("reg", ["query", "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem", "/v", "LongPathsEnabled"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 5000,
    });
    return parseLongPathsEnabled(out);
  } catch {
    return null;
  }
}

module.exports = { MAX_RELATIVE, MAX_PATH, maxStoredPathLength, longPathRisk, parseLongPathsEnabled, longPathsEnabled };
