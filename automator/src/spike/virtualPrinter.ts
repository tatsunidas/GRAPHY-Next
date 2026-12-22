/*
 * 検査用の仮想プリンタ（Linux）。利用者権限の cupsd を専用のポートで立て、出力先を手元の受け口にする。
 * 待ち行列は raw なので、アプリが送った PDF がそのままファイルになる。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const SINK = `
import socket, sys
out, port = sys.argv[1], int(sys.argv[2])
s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); s.bind(("127.0.0.1", port)); s.listen(8)
n = 0
while True:
    c, _ = s.accept()
    data = b""
    while True:
        b = c.recv(65536)
        if not b: break
        data += b
    c.close()
    if data:
        n += 1
        open(f"{out}/job-{n}.prn", "wb").write(data)
`;

export interface VirtualPrinter {
  /** CUPS_SERVER に入れる値。 */
  server: string;
  queue: string;
  /** ここに job-N.prn ができる。 */
  out: string;
  stop(): void;
}

/** 作れない環境（cupsd が無い・起動に失敗）では null。 */
export async function startVirtualPrinter(dir: string, ippPort = 8631, sinkPort = 9631): Promise<VirtualPrinter | null> {
  if (!fs.existsSync("/usr/sbin/cupsd")) return null;
  const at = (...p: string[]) => path.join(dir, ...p);
  for (const d of ["root", "state", "cache", "spool", "tmp", "log", "out"]) fs.mkdirSync(at(d), { recursive: true });
  const allow = "  Order allow,deny\n  Allow from 127.0.0.1\n";
  fs.writeFileSync(at("root", "cupsd.conf"), `Listen 127.0.0.1:${ippPort}\nBrowsing Off\nDefaultAuthType None\nWebInterface No\n<Location />\n${allow}</Location>\n<Location /admin>\n${allow}</Location>\n<Policy default>\n <Limit All>\n${allow} </Limit>\n</Policy>\n`);
  const user = os.userInfo().username;
  const group = spawnSync("id", ["-gn"], { encoding: "utf8" }).stdout.trim();
  fs.writeFileSync(at("root", "cups-files.conf"), `ServerRoot ${at("root")}\nStateDir ${at("state")}\nCacheDir ${at("cache")}\nRequestRoot ${at("spool")}\nTempDir ${at("tmp")}\nErrorLog ${at("log", "error")}\nAccessLog ${at("log", "access")}\nPageLog ${at("log", "page")}\nSystemGroup ${group}\nUser ${user}\nGroup ${group}\n`);
  const children: ChildProcess[] = [
    spawn("python3", ["-I", "-c", SINK, at("out"), String(sinkPort)], { stdio: "ignore" }),
    spawn("/usr/sbin/cupsd", ["-c", at("root", "cupsd.conf"), "-s", at("root", "cups-files.conf"), "-f"], { stdio: "ignore" }),
  ];
  const stop = () => children.forEach((c) => c.kill());
  const server = `127.0.0.1:${ippPort}`;
  const env = { ...process.env, CUPS_SERVER: server };
  await new Promise((r) => setTimeout(r, 2000));
  const add = spawnSync("lpadmin", ["-p", "graphytest", "-E", "-v", `socket://127.0.0.1:${sinkPort}`], { env, encoding: "utf8" });
  if (add.status !== 0 || children.some((c) => c.exitCode !== null)) {
    stop();
    return null;
  }
  return { server, queue: "graphytest", out: at("out"), stop };
}
