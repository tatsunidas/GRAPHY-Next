/**
 * 保存する DICOM の出所。id・名前・版は本体が付ける（プラグインに名乗らせない）。
 * 計算したアルゴリズムの来歴（`algorithm`）だけは、結果を作ったプラグインが申告する。
 */
import type { PluginAlgorithm } from "./pluginTypes";

export function withAlgorithm<P extends object>(
  producer: P,
  req: { algorithm?: PluginAlgorithm },
): P & { algorithm?: PluginAlgorithm } {
  const a = req.algorithm;
  if (!a) return producer;
  // 決めた項目だけを写す（要求に紛れた余分な値を送らない）
  const { type, name, version, weightsSha256, environment } = a;
  return { ...producer, algorithm: { type, name, version, weightsSha256, environment } };
}
