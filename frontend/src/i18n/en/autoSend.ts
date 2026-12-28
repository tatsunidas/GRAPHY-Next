/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "autoSend." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "autoSend.title": "Send created DICOM automatically",
  "autoSend.help": "DICOM that GRAPHY newly creates (GSPS, SR, SEG, RTSTRUCT, derived series, …) is sent to the chosen destination right after it is saved. Images that arrive by receive or import are not sent. Only items created after you enable this are sent. Items that cannot be sent stay queued and are retried automatically.",
  "autoSend.dest": "Destination:",
  "autoSend.off": "Off (do not send automatically)",
  "autoSend.confirm.text": "Created DICOM (including patient information) will be sent automatically to the chosen destination. Sent data cannot be taken back.",
  "autoSend.confirm.check": "I have checked the destination",
  "autoSend.needConfirm": "Check the destination confirmation.",
  "autoSend.saved": "Saved. DICOM created from now on is sent to {{ae}} automatically.",
  "autoSend.savedOff": "Saved. Nothing is sent automatically (queued items stay).",
  "autoSend.saveFail": "Failed: {{error}}",
  "autoSend.status.off": "Automatic sending is off.",
  "autoSend.status.counts": "Queue for {{ae}}:",
  "autoSend.status.pending": " (retrying)",
  "autoSend.status.rejected": " (rejected by the peer, stopped)",
  "autoSend.status.lastError": "Last error: {{error}}",
  "autoSend.status.lastSent": "Last sent: {{at}}",
  "autoSend.retry": "Retry now",
  "autoSend.retried": "Retrying {{n}} item(s).",
  "autoSend.clear": "Clear the queue",
  "autoSend.clear.ask": "Remove {{n}} queued item(s)? (Already sent data cannot be taken back.)",
  "autoSend.clear.ok": "Remove",
  "autoSend.cleared": "Removed {{n}} queued item(s).",
  "autoSend.notice": "{{n}} DICOM item(s) could not be sent automatically (destination {{ae}}).",
  "autoSend.notice.open": "Open settings",
};
export default dict;
