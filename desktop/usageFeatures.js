// 使用回数を数える機能の列挙。ここに無い ID は記録しない。frontend/src/settings/usageFeatures.ts と一致させる（テストが照合する）。
// plugin.<ID> は列挙せず、導入されているプラグインの ID かを main が確かめる。
const TOOL2D = [
  "windowLevel", "pan", "zoom", "length", "bidirectional", "angle", "cobbAngle", "magnify", "label", "arrowAnnotate", "ellipse", "circle", "rect",
  "probe", "polygon", "polyline", "freehand", "freeLine", "sculptor", "point", "brush", "eraser", "region3d", "wand2d", "levelset2d", "scissors",
  "crossPoint", "roiRange",
];
const MAIN = [
  "2d", "3d", "mpr", "slicer", "virtualendo", "qr", "computejobs", "assistant",
  "export", "send", "nonDicomImport", "anonymizer", "tagExtractor", "seriesExtractor", "tagViewer", "report", "reportManager", "aiReview", "dose", "taskLauncher", "urlImport",
];

const FEATURES = [...TOOL2D.map((k) => `tool2d.${k}`), ...MAIN.map((k) => `main.${k}`)];
const KNOWN = new Set(FEATURES);
const PLUGIN_RE = /^plugin\.([A-Za-z0-9_.-]{1,80})$/;

/** プラグインの記録の ID なら、そのプラグインの ID。そうでなければ null。 */
function pluginIdOf(id) {
  const m = typeof id === "string" ? PLUGIN_RE.exec(id) : null;
  return m ? m[1] : null;
}

/** 記録してよい ID か。installedPluginIds は導入されているプラグインの ID。 */
function isAllowedFeature(id, installedPluginIds = []) {
  if (typeof id !== "string") return false;
  if (KNOWN.has(id)) return true;
  const plugin = pluginIdOf(id);
  return plugin !== null && installedPluginIds.includes(plugin);
}

module.exports = { FEATURES, pluginIdOf, isAllowedFeature };
