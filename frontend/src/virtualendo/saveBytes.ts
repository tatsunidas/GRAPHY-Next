/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { desktop } from "../desktopBridge";
import { downloadBytes } from "../viewer/xaFrameExport";

/** 名前を付けて保存（デスクトップは OS のダイアログ、ブラウザはダウンロード）。取り消し・失敗は ok=false。 */
export async function saveBytes(bytes: Uint8Array, name: string, mime: string, ext: string): Promise<{ ok: boolean }> {
  const d = desktop();
  if (d?.saveFile) return { ok: (await d.saveFile({ defaultName: name, bytes, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })).ok };
  downloadBytes(bytes, name, mime);
  return { ok: true };
}
