/*
 * MR 再構成プラグインの検査が、プラグインを通さずに BART を実行するための部品。
 * Windows では BART は WSL2 の中にあるので、MR_RECON_BART に `\\wsl.localhost\<ディストリビューション>\…\bart` を指定し、wsl.exe 経由で起動する。
 */
import { execFileSync } from "node:child_process";

const UNC = /^\\\\(?:wsl\.localhost|wsl\$)\\([^\\]+)(\\.*)$/i;

/** WSL の中の BART ならディストリビューションと Linux のパス。そうでなければ null。 */
export function wslTarget(bart: string): { distro: string; path: string } | null {
  const m = UNC.exec(bart);
  return m ? { distro: m[1], path: m[2].replaceAll("\\", "/") } : null;
}

/** BART を 1 スレッドで実行して、標準出力を返す。引数の Windows の絶対パスは WSL の中のパスに直す。 */
export function runBart(bart: string, cwd: string, args: string[]): string {
  const opts = { cwd, encoding: "utf8" as const, stdio: ["ignore", "pipe", "inherit"] as ["ignore", "pipe", "inherit"] };
  const wsl = wslTarget(bart);
  if (!wsl) return execFileSync(bart, args, { ...opts, env: { ...process.env, OMP_NUM_THREADS: "1" } });
  const inWsl = (command: string[]) => execFileSync("wsl.exe", ["-d", wsl.distro, "--cd", cwd, "--exec", ...command], { ...opts, env: { ...process.env, WSL_UTF8: "1" } });
  const linux = args.map((a) => (/^[A-Za-z]:[\\/]/.test(a) ? inWsl(["wslpath", "-a", "--", a]).trim() : a));
  return inWsl(["env", "OMP_NUM_THREADS=1", wsl.path, ...linux]);
}
