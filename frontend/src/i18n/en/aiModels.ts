/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "aiModels." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "aiModels.loading": "Loading…",
  "aiModels.loadError": "Could not load the model list. Check that the backend is running and reopen ({{error}})",
  "aiModels.saveError": "Could not save the change ({{error}})",
  "aiModels.confirmedOnly": "Use only models confirmed for commercial use",
  "aiModels.confirmedOnly.default": "(default: off)",
  "aiModels.empty": "No installed plugin declares a model yet. Models appear here when you install a plugin that declares them.",
  "aiModels.col.model": "Model",
  "aiModels.col.license": "Weights license",
  "aiModels.col.commercial": "Commercial use",
  "aiModels.col.modalities": "Modalities",
  "aiModels.col.gpu": "GPU",
  "aiModels.status.CONFIRMED": "Confirmed",
  "aiModels.status.NONCOMMERCIAL": "Non-commercial",
  "aiModels.status.UNCONFIRMED": "Unconfirmed",
  "aiModels.unknown": "Unconfirmed",
  "aiModels.changed": "Back to unconfirmed: version or weights changed",
  "aiModels.confirmButton": "Confirm…",
  "aiModels.withdraw": "Withdraw",
  "aiModels.detail.plugin": "Plugin",
  "aiModels.detail.modelId": "Model ID",
  "aiModels.detail.capabilities": "Capabilities",
  "aiModels.detail.codeLicense": "Code license",
  "aiModels.detail.inputs": "Input requirements",
  "aiModels.detail.outputs": "Outputs",
  "aiModels.detail.trainingData": "Training data",
  "aiModels.detail.weightsSha256": "Weights SHA-256",
  "aiModels.detail.terms": "Terms checked at",
  "aiModels.detail.confirmed": "Checked by / at",
  "aiModels.note": "Open a row for the code license, input requirements, outputs, training data and terms location. These are declarations by the plugin; the application has not verified them. Unknown fields show \"Unconfirmed\".",
  "aiModels.confirm.title": "Mark as confirmed for commercial use",
  "aiModels.confirm.terms": "Where you read the terms (required)",
  "aiModels.confirm.date": "Date",
  "aiModels.confirm.by": "Checked by",
  "aiModels.confirm.note": "It returns to unconfirmed when the version or weights change. This does not replace a legal review.",
  "aiModels.confirm.ok": "Mark as confirmed",
};
export default dict;
