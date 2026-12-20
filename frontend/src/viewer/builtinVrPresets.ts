/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 本体が足す既定の VR プリセット。Cornerstone の `CONSTANTS.VIEWPORT_PRESETS` と同じ形式で持ち、同じ配列へ登録する
 * （3D・MPR・LUT 変換のどの経路も、この配列を名前で引くため）。
 */
import { CONSTANTS } from "@cornerstonejs/core";

/** 頭頸部の造影 CT 向け。色は (HU, r, g, b 0〜1)、不透明度は (HU, 値)。先頭の数は値の個数。 */
export const BUILTIN_VR_PRESETS = [
  {
    name: "CT-Head-Neck-Translucent",
    gradientOpacity: "4 0 1 255 1",
    specularPower: "10",
    scalarOpacity: "14 -3024 0 -60 0 40 0.05 150 0.1 260 0.45 440 0.7 3071 0.75",
    specular: "0.2",
    shade: "1",
    ambient: "0.1",
    colorTransfer: "32 -3024 0.0 0.0 0.0 -150 0.235294 0.031373 0.023529 30 0.588235 0.086275 0.070588 120 0.803922 0.176471 0.137255 230 0.921569 0.372549 0.27451 330 0.960784 0.745098 0.647059 480 1.0 0.964706 0.92549 3071 1.0 1.0 0.980392",
    diffuse: "0.9",
    interpolation: "1",
  },
  {
    name: "CT-Head-Neck-Muscle",
    gradientOpacity: "4 0 1 255 1",
    specularPower: "10",
    scalarOpacity: "18 -3024 0 -40 0 45 0.01 95 0.4 120 0.4 170 0.12 260 0.45 440 0.7 3071 0.75",
    specular: "0.2",
    shade: "1",
    ambient: "0.1",
    colorTransfer: "44 -3024 0.0 0.0 0.0 -150 0.235294 0.031373 0.023529 25 0.666667 0.176471 0.14902 62 0.470588 0.023529 0.023529 120 0.588235 0.054902 0.039216 230 0.921569 0.372549 0.27451 330 0.933333 0.686275 0.568627 480 0.909804 0.831373 0.713725 1500 0.862745 0.768627 0.627451 1900 1.0 1.0 1.0 3071 1.0 1.0 1.0",
    diffuse: "0.9",
    interpolation: "1",
  },
] as const;

export const BUILTIN_VR_PRESET_NAMES = BUILTIN_VR_PRESETS.map((p) => p.name);

/** 同じ名前が無いときだけ足す（何度呼んでも 1 件）。 */
export function registerBuiltinVrPresets(): void {
  const list = (CONSTANTS as unknown as { VIEWPORT_PRESETS: { name: string }[] }).VIEWPORT_PRESETS;
  for (const p of BUILTIN_VR_PRESETS) if (!list.some((q) => q.name === p.name)) list.push({ ...p });
}

registerBuiltinVrPresets();
