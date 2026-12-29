/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "pluginCall." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  // H80: plugin-to-plugin calls (confirmation dialog; errors say what happened, why, and what to do next)
  "pluginCall.title": "\"{{caller}}\" wants to call a function of \"{{target}}\"",
  "pluginCall.what": "Runs service {{service}} (capability {{capability}}).",
  "pluginCall.imageNote": "If images would be sent to an external compute endpoint, you are asked again on a separate screen before anything is sent.",
  "pluginCall.remember": "Do not ask again for this pair during this session",
  "pluginCall.allow": "Call",
  "pluginCall.err.permission-denied": "\"{{caller}}\" cannot call other plugins: the plugin-call permission is not declared. Ask the plugin author to add it to plugin.json.",
  "pluginCall.err.depth-exceeded": "The call chain is too deep (limit: 2 levels). Review the plugin design.",
  "pluginCall.err.cycle": "Stopped: the same plugin ({{target}}) would be called twice in one chain. Review the call design.",
  "pluginCall.err.not-callable": "\"{{target}}\" does not allow \"{{caller}}\" to call it (or is not installed). Install or update {{target}}, or ask its author to add the caller to callableBy.",
  "pluginCall.err.unknown-service": "\"{{target}}\" has no service {{service}}. Its version may be outdated. Update it and try again.",
  "pluginCall.err.contract-not-declared": "The caller does not declare a contract range for capability {{capability}}. Add it to requires in the caller's plugin.json.",
  "pluginCall.err.contract-mismatch": "Contract {{contract}} of \"{{target}}\" {{version}} is outside the range the caller needs ({{need}}; {{reason}}). Update both plugins together or go back to matching versions.",
  "pluginCall.err.bad-args": "The call arguments do not match the declaration ({{detail}}). Check for an update of the calling plugin.",
  "pluginCall.err.cancelled": "The call to \"{{target}}\" was cancelled. Run it again and press Call if you want to proceed.",
  "pluginCall.err.unavailable": "Could not load the function of \"{{target}}\". Reinstall the plugin or restart the app.",
  "pluginCall.err.timeout": "\"{{target}}\" did not finish in time. Try again in a moment.",
  "pluginCall.err.effect-violation": "Stopped: \"{{target}}\" tried to use app functions beyond what it declared. Check for a plugin update.",
  "pluginCall.err.plugin-error": "\"{{target}}\" raised an error. Check the input, and contact the author if it persists.",
  "pluginCall.err.bad-result": "The result of \"{{target}}\" was not JSON or too large and was not accepted. Check for a plugin update.",
  "pluginCall.err.model-not-confirmed": "\"{{target}}\" cannot be used: its model is not confirmed for commercial use and \"use only confirmed models\" is on. Read the terms and confirm it under Settings > AI models, or choose another provider.",
};
export default dict;
