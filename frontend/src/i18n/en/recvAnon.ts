/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "recvAnon." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "recvAnon.title": "Anonymize on receive",
  "recvAnon.help": "Images received by C-STORE and C-GET are anonymized before they enter the store. The originals are not kept. Patient IDs and UIDs become pseudonyms derived from the original value and a key, so images of the same patient or study group together even when sent on different days. Takes effect from the next receive after saving, without a restart.",
  "recvAnon.enabled": "Anonymize received images before storing",
  "recvAnon.confirm.text": "Once enabled, the originals are not kept by this app. Images that may have text burned into the pixels (BurnedInAnnotation=YES, or US/SC/ES/XC/GM/OT without the attribute) are refused and an error is returned to the sender. If the pseudonym key is lost, the same patient gets a different pseudonym afterwards. Export the key with the button below and keep it safe.",
  "recvAnon.confirm.check": "I understand the above",
  "recvAnon.pixelNote": "Text in the pixels is not removed on receive (the options only change how tags are treated).",
  "recvAnon.prefix": "Patient ID prefix",
  "recvAnon.name": "Patient name",
  "recvAnon.name.placeholder": "Empty = same as patient ID",
  "recvAnon.saved": "Saved. Effective from the next receive",
  "recvAnon.saveFail": "Could not save: {{error}}",
  "recvAnon.err.confirm": "Tick the confirmation before enabling",
  "recvAnon.err.prefixLong": "The patient ID prefix is too long (max 54 characters)",
  "recvAnon.key.export": "Export key",
  "recvAnon.key.exported": "Key exported. Keep it in a safe place",
  "recvAnon.key.exportFail": "Could not export the key",
  "recvAnon.status.title": "Status",
  "recvAnon.status.invalid": "The profile is invalid. Every receive is refused until it is fixed.",
  "recvAnon.status.counts": "Accepted {{accepted}} / refused {{rejected}} (since app start)",
  "recvAnon.status.key": "Key created: {{at}}",
  "recvAnon.status.keyNone": "The key is created on the first receive",
  "recvAnon.status.keyNew": "A new key was created in this run. Studies received with a previous key get different pseudonyms.",
  "recvAnon.status.recent": "Recent refusals:",
  "recvAnon.reason.burned": "Image with text burned into the pixels",
  "recvAnon.reason.modality": "Type prone to burned-in text, and the attribute is missing",
  "recvAnon.reason.document": "Document (PDF etc.): text inside cannot be removed",
  "recvAnon.reason.failed": "Anonymization failed",
  "recvAnon.reason.unknown": "Reason unknown",
  "recvAnon.bar.on": "Anonymize on receive: on (accepted {{accepted}} / refused {{rejected}})",
  "recvAnon.bar.invalid": "Anonymize on receive: invalid settings (refusing all)",
};
export default dict;
