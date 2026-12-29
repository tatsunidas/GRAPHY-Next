/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 上流のブラシ・はさみに、本体のロックと編集の規則を通す。上流が形の内側の画素ごとに「書いてよいか」を
 * 聞く口（`createIsInThreshold`）を持つ方式を、上流の部品から組み直して道具の設定に入れる。
 */
import { cache } from "@cornerstonejs/core";
import { StrategyCallbacks } from "@cornerstonejs/tools/enums";
import BrushStrategy from "@cornerstonejs/tools/tools/segmentation/strategies/BrushStrategy";
import compositions from "@cornerstonejs/tools/tools/segmentation/strategies/compositions/index";
import { CIRCLE_STRATEGY } from "@cornerstonejs/tools/tools/segmentation/strategies/fillCircle";
import { RECTANGLE_STRATEGY } from "@cornerstonejs/tools/tools/segmentation/strategies/fillRectangle";
import { SPHERE_STRATEGY } from "@cornerstonejs/tools/tools/segmentation/strategies/fillSphere";
import { labelmapIdsOf, sliceGuard, sourceIdsOf, type SliceGuard } from "./writeGuard";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyObj = Record<string, any>;

/** 上流の 1 回の操作ぶんの判定。画素の番号は、1 枚の画像か、枚数ぶん積んだ立体の通し番号。 */
function predicate(op: AnyObj): (index: number) => boolean {
  const maskId = op.segmentationId as string;
  const vm = op.segmentationVoxelManager;
  const next = Number(op.segmentIndex) || 0;
  const target = Number(op.previewSegmentIndex) || next;
  const ids = labelmapIdsOf(maskId);
  const sources = sourceIdsOf(maskId);
  const one = ids.findIndex((id) => (cache.getImage(id) as AnyObj | undefined)?.voxelManager === vm);
  const [w, h] = vm.dimensions as number[];
  const sliceLen = w * h;
  const guards = new Map<number, SliceGuard>();
  const guardOf = (z: number) => {
    let g = guards.get(z);
    if (!g) {
      const at = one >= 0 ? undefined : { getAtIndex: (i: number) => vm.getAtIndex(z * sliceLen + i), setAtIndex: () => {} };
      guards.set(z, (g = sliceGuard(maskId, sources[z], next, target, at)));
    }
    return g;
  };
  return (index) => {
    const z = one >= 0 ? one : Math.floor(index / sliceLen);
    const i = one >= 0 ? index : index % sliceLen;
    if (!sources[z]) return true;
    const g = guardOf(z);
    if (!g.allows(i)) return false;
    g.take(i);
    return true;
  };
}

const rules = { [StrategyCallbacks.CreateIsInThreshold]: predicate };
type Composition = ConstructorParameters<typeof BrushStrategy>[1];
const build = (name: string, parts: unknown[]) =>
  new BrushStrategy(name, ...([...parts, rules] as Composition[])).strategyFunction;

const erase = (compositions as AnyObj).erase;
const circle = (CIRCLE_STRATEGY as AnyObj).compositions as unknown[];
const rect = (RECTANGLE_STRATEGY as AnyObj).compositions as unknown[];
const sphere = (SPHERE_STRATEGY as AnyObj).compositions as unknown[];

/** ブラシと消しゴムの塗り方。 */
export const brushStrategies = () => ({
  FILL_INSIDE_CIRCLE: build("GraphyCircle", circle),
  ERASE_INSIDE_CIRCLE: build("GraphyEraseCircle", [erase, ...circle]),
});
/** はさみ（矩形・円・球）の塗り方。 */
export const scissorStrategies = (shape: "rect" | "circle" | "sphere") => {
  const parts = shape === "rect" ? rect : shape === "circle" ? circle : sphere;
  return {
    FILL_INSIDE: build(`Graphy-${shape}`, parts),
    ERASE_INSIDE: build(`GraphyErase-${shape}`, [erase, ...parts]),
  };
};
