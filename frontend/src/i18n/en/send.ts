/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "send." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "send.noChecked": "No study to send. Tick the checkbox at the left of the studies to send in the list (selecting a row alone does not make it a target; the select-all box covers only the page shown).",

  // DICOM Send (C-STORE SCU to a remote AE)
  "send.title": "DICOM Send (C-STORE)",
  "send.dest": "Destination",
  "send.dest.manual": "(manual entry)",
  "send.aeTitle": "AE Title",
  "send.host": "Host",
  "send.port": "Port",
  "send.tls": "TLS",
  "send.keyOnly": "Send key images only (finalized and draft)",
  "send.keyOnly.ko": "Also send the key object",
  "send.keyOnly.unavailable": "The selected studies have no key images (finalized or draft)",
  "send.keyOnly.frameNote": "Key images that point to a specific frame are sent as the whole instance ({{n}})",
  "send.ts": "Transfer syntax",
  "send.ts.STORED": "As stored",
  "send.ts.EXPLICIT_LE": "Explicit VR LE",
  "send.ts.IMPLICIT_LE": "Implicit VR LE",
  "send.echo": "Echo",
  "send.echo.running": "Checking…",
  "send.echo.ok": "C-ECHO succeeded ({{ms}} ms)",
  "send.echo.fail": "C-ECHO failed: {{message}}",
  "send.run": "Send",
  "send.running": "Sending…",
  "send.result.ok": "Sent {{sent}} instance(s)",
  "send.result.partial": "Sent {{sent}} of {{total}}, {{failed}} failed",
};
export default dict;
