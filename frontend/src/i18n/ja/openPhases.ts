/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// "openPhases." で始まるキー。ja と en の同じ名前のファイルをそろえる。
const dict: Record<string, string> = {
  "openPhases.register": "撮影位置・視野・向きがシリーズ間で少し違います（向きの傾きは 10° まで）。3D で、先頭の時相の格子へ再サンプルし、剛体位置合わせ（体動の補正ではありません）をしてから表示します。1 時相あたり数十秒かかることがあります。",
  "openPhases.title": "時相として 3D で開く",
  "openPhases.open": "3D で開く（時相）",
  "openPhases.menu": "時相で 3D… ({{count}} 本)",
};
export default dict;
