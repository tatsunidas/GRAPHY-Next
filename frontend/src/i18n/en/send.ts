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
  "send.title.stow": "DICOM Send (DICOMweb)",
  "send.proto": "Protocol",
  "send.proto.dimse": "DICOM (C-STORE)",
  "send.proto.stow": "DICOMweb (STOW-RS)",
  "send.stow.url": "Destination URL",
  "send.stow.token": "Token",
  "send.stow.tokenHint": "Enter each time (not stored)",
  "send.stow.note": "Only https destinations are allowed (http only for localhost on this PC). The token is never stored or logged; enter it for each send. Do not put ? or # in the URL.",
  "send.commitment": "Also confirm the receiver stored them",
  "send.commitment.help": "Uses Storage Commitment to confirm the receiver (PACS) stored the images. If it does not support it, \"No response\" or \"Request failed\" is shown (the send itself is unaffected).",
  "send.commitment.status.REQUESTED": "Storage confirmation: waiting for the receiver",
  "send.commitment.status.NO_RESPONSE": "Storage confirmation: no response (updates if the receiver reports later)",
  "send.commitment.status.COMMITTED": "Storage confirmation: the receiver stored all {{total}}",
  "send.commitment.status.PARTIAL_FAILURE": "Storage confirmation: the receiver could not store {{failed}} of {{total}}",
  "send.commitment.status.REQUEST_FAILED": "Storage confirmation: the request failed",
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
