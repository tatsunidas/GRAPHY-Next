/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Cinematic v2 — **プログレッシブ Monte-Carlo ボリューム・パストレーサ**（`fw/3d-viewer-design.md` §6.4 v2 / P7）。
 * 旧 GRAPHY `shaders/cinematic.frag`(355行)＋`present.frag` の **WebGL2 (GLSL ES 3.00) 忠実移植**。
 *
 * pure-vtk の描画とは独立した WebGL2 コンテキスト（オーバーレイ canvas）で動く。ボリュームを 3D テクスチャ
 * （[0,1] に正規化した R16F。大きさは `cinematicBudget.planCinematicGrid` が GPU の予算から決め、間引くときは箱平均）、色 LUT＋W/L を焼き込んだ 256×1 テクスチャに載せ、HG 位相関数＋
 * Cook-Torrance GGX サーフェス BRDF＋ソフトシャドウで各ピクセル 1 パス分の放射輝度を推定する。
 *
 * 蓄積は **ping-pong RGBA32F**（float ブレンド拡張に依存せず、前フレーム蓄積をサンプルして加算）。present パスで
 * ÷frameCount → 露出 → Reinhard → gamma して canvas へ。カメラ/LUT/W-L/クリップ/パラメータ変化で蓄積リセット。
 *
 * 座標は tex 空間 [0,1]³（旧 unit-cube を踏襲）。カメラレイは逆 view-projection（`measure3d.inverseViewProj`）で
 * world を復元し、`uWorldToTex`（origin/spacing/direction 由来）で tex 空間へ変換して march する（要件 11＝実空間整合）。
 *
 * ⚠️ GPU 依存（EXT_color_buffer_float 必須 / OES_texture_float_linear 任意）。standalone(Electron) 前提。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type V3 = [number, number, number];

import { maxStepsFor, resampleSlabs, TEXEL_BYTES, type Vec3 as BudgetVec3 } from "./cinematicBudget";

// ── フルスクリーン三角形 頂点シェーダ ──
const VERT = `#version 300 es
in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// ── パストレース フラグメント（cinematic.frag の ES 3.00 / tex空間 移植）──
const CINEMATIC_FRAG = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler3D;
precision highp usampler3D;
precision highp sampler2DArray;

in vec2 vUv;
out vec4 FragColor;

uniform sampler3D volumeTex;   // 正規化スカラー [0,1]
uniform sampler2D uLutTex;     // 256x1 RGBA（W/L 焼き込み済み）
uniform sampler2D uPrevAccum;  // 前フレームまでの蓄積（ping-pong）
uniform usampler3D uLabelTex;       // ROI の番号（0＝どの ROI でもない）。補間しない
uniform sampler2DArray uLabelLut;   // 256x1xL RGBA。層 l-1 が番号 l の色と不透明度
uniform int uLabelOn;               // 1: ROI の色で塗る
uniform int uOutsideHide;           // 1: どの ROI でもない所を消す
uniform int uLabelLinear;           // 1: 検査用。番号を線形補間して丸める（境目に別の番号が出る＝負例）
uniform vec3 uLabelDims;            // ラベルのテクスチャの寸法（テクセル）

uniform mat4 uInvViewProj;     // NDC→world
uniform mat4 uWorldToTex;      // world→tex[0,1]
uniform vec3 uCameraPos;       // world

uniform float uWinCenter;      // 焼き込み済みなら 0.5
uniform float uWinWidth;       // 焼き込み済みなら 1.0

uniform vec3 uLightDir;        // tex 空間・光源方向（正規化）
uniform float uLightIntensity;
uniform float uAmbientIntensity;
uniform float uAnisotropy;
uniform float uLightAngularRadius;
uniform int uSamplesPerFrame;
uniform uint uFrameSeed;

uniform vec3 uClipMin;         // tex 空間クリップ
uniform vec3 uClipMax;

uniform float uRoughness;
uniform float uSpecular;
uniform float uMetallic;
uniform float uClearcoat;
uniform float uClearcoatRoughness;
uniform float uSurfaceGradientThreshold;

uniform vec3 uTexDims;         // 3D テクスチャの寸法（テクセル）
uniform vec3 uBoxMm;           // ボリュームの箱の各軸の長さ（mm）。tex 空間の長さ → mm
uniform float uOpacityUnitMm;  // 不透明度カーブの単位長さ（mm。vtk の scalarOpacityUnitDistance）
uniform int uMaxSteps;         // 一次レイの歩数の上限（箱の対角のテクセル数）
uniform int uCorrect;          // 1: 歩幅に応じた不透明度の補正（検査用に 0 にできる）
uniform int uDebugSteps;       // 1: 中央の一次レイの歩数を色で返す（検査用）

const int SHADOW_STEPS = 48;
const int MAX_BOUNCES = 4;
const float PI = 3.14159265359;

bool intersectBox(vec3 origin, vec3 dir, out float tNear, out float tFar) {
  vec3 invDir = 1.0 / dir;
  vec3 t1v = (uClipMin - origin) * invDir;
  vec3 t2v = (uClipMax - origin) * invDir;
  vec3 tMin = min(t1v, t2v);
  vec3 tMax = max(t1v, t2v);
  tNear = max(max(tMin.x, tMin.y), tMin.z);
  tFar = min(min(tMax.x, tMax.y), tMax.z);
  return tNear <= tFar && tFar > 0.0;
}

float labelFetch(ivec3 c) {
  return float(texelFetch(uLabelTex, clamp(c, ivec3(0), ivec3(uLabelDims) - 1), 0).r);
}

// その場所の ROI の番号。番号は補間しない（標本点の番号は必ず実在する ROI のどれか 1 つ）。
uint labelAt(vec3 texCoord) {
  if (uLabelLinear == 1) {
    vec3 q = texCoord * uLabelDims - 0.5;
    ivec3 i0 = ivec3(floor(q));
    vec3 f = fract(q);
    float c00 = mix(labelFetch(i0), labelFetch(i0 + ivec3(1, 0, 0)), f.x);
    float c10 = mix(labelFetch(i0 + ivec3(0, 1, 0)), labelFetch(i0 + ivec3(1, 1, 0)), f.x);
    float c01 = mix(labelFetch(i0 + ivec3(0, 0, 1)), labelFetch(i0 + ivec3(1, 0, 1)), f.x);
    float c11 = mix(labelFetch(i0 + ivec3(0, 1, 1)), labelFetch(i0 + ivec3(1, 1, 1)), f.x);
    return uint(floor(mix(mix(c00, c10, f.y), mix(c01, c11, f.y), f.z) + 0.5));
  }
  return texelFetch(uLabelTex, clamp(ivec3(floor(texCoord * uLabelDims)), ivec3(0), ivec3(uLabelDims) - 1), 0).r;
}

// ROI の中は、その ROI の層から色と不透明度を引く。どの ROI でもない所は元のまま（または消す）。
vec4 labelSrc(vec3 texCoord, float val, vec4 base) {
  uint l = labelAt(texCoord);
  if (l == 0u) return uOutsideHide == 1 ? vec4(base.rgb, 0.0) : base;
  return texture(uLabelLut, vec3(val, 0.5, float(l) - 1.0));
}

float sampleAlpha(vec3 texCoord, out vec3 albedo) {
  float rawVal = texture(volumeTex, texCoord).r;
  float winMin = uWinCenter - (uWinWidth * 0.5);
  float val = clamp((rawVal - winMin) / uWinWidth, 0.0, 1.0);
  vec4 src = texture(uLutTex, vec2(val, 0.5));
  if (uLabelOn == 1) src = labelSrc(texCoord, val, src);
  albedo = src.rgb;
  return src.a;
}

// 不透明度カーブの α は「単位長さ uOpacityUnitMm を通り抜けたときの不透明度」。歩幅 stepMm の 1 歩の不透明度に直す。
float stepAlpha(float alpha, float stepMm) {
  if (uCorrect == 0) return alpha;
  return 1.0 - pow(1.0 - alpha, stepMm / uOpacityUnitMm);
}

// 一次レイの歩数: 箱の中の区間をテクセル単位で測った弦長の切り上げ（1 歩 ≤ 1 テクセル）。float の誤差で 100.0 が 101 にならないよう 1e-3 を引く。
int primaryStepsFor(float dist, vec3 dir) {
  float chord = length(dir * dist * uTexDims);
  return clamp(int(ceil(chord - 1e-3)), 1, uMaxSteps);
}

float sampleAlphaOnly(vec3 texCoord) {
  float rawVal = texture(volumeTex, texCoord).r;
  float winMin = uWinCenter - (uWinWidth * 0.5);
  float val = clamp((rawVal - winMin) / uWinWidth, 0.0, 1.0);
  vec4 src = texture(uLutTex, vec2(val, 0.5));
  if (uLabelOn == 1) src = labelSrc(texCoord, val, src);
  return src.a;
}

vec3 computeGradient(vec3 pos) {
  // 中心差分の幅は各軸 1 テクセル（テクスチャの解像度に合わせる）。
  vec3 e = 1.0 / uTexDims;
  float dx = sampleAlphaOnly(pos + vec3(e.x, 0.0, 0.0)) - sampleAlphaOnly(pos - vec3(e.x, 0.0, 0.0));
  float dy = sampleAlphaOnly(pos + vec3(0.0, e.y, 0.0)) - sampleAlphaOnly(pos - vec3(0.0, e.y, 0.0));
  float dz = sampleAlphaOnly(pos + vec3(0.0, 0.0, e.z)) - sampleAlphaOnly(pos - vec3(0.0, 0.0, e.z));
  return vec3(dx, dy, dz);
}

uint rngState;
uint pcgHash(uint x) {
  x = x * 747796405u + 2891336453u;
  uint word = ((x >> ((x >> 28u) + 4u)) ^ x) * 277803737u;
  return (word >> 22u) ^ word;
}
float rand() {
  rngState = pcgHash(rngState);
  return float(rngState) * (1.0 / 4294967296.0);
}
vec3 randomUnitVector() {
  float z = rand() * 2.0 - 1.0;
  float a = rand() * 2.0 * PI;
  float r = sqrt(max(0.0, 1.0 - z * z));
  return vec3(r * cos(a), r * sin(a), z);
}
float phaseHG(float cosTheta, float g) {
  float g2 = g * g;
  float denom = 1.0 + g2 - 2.0 * g * cosTheta;
  return (1.0 - g2) / (4.0 * PI * denom * sqrt(max(denom, 1e-4)));
}
vec3 sampleHG(vec3 forward, float g) {
  float cosTheta;
  if (abs(g) < 1e-3) {
    cosTheta = 1.0 - 2.0 * rand();
  } else {
    float sq = (1.0 - g * g) / (1.0 + g - 2.0 * g * rand());
    cosTheta = (1.0 + g * g - sq * sq) / (2.0 * g);
  }
  float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
  float phi = 2.0 * PI * rand();
  vec3 up = abs(forward.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(up, forward));
  vec3 bitangent = cross(forward, tangent);
  return tangent * (sinTheta * cos(phi)) + bitangent * (sinTheta * sin(phi)) + forward * cosTheta;
}
vec3 jitteredLightDir() {
  if (uLightAngularRadius <= 0.0) return uLightDir;
  float r = uLightAngularRadius * sqrt(rand());
  float phi = 2.0 * PI * rand();
  vec3 up = abs(uLightDir.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 tangent = normalize(cross(up, uLightDir));
  vec3 bitangent = cross(uLightDir, tangent);
  return normalize(uLightDir + tangent * (r * cos(phi)) + bitangent * (r * sin(phi)));
}
float shadowTransmittance(vec3 origin) {
  vec3 lightDir = jitteredLightDir();
  float tNear, tFar;
  if (!intersectBox(origin, lightDir, tNear, tFar)) return 1.0;
  tNear = max(tNear, 0.0);
  float dist = tFar - tNear;
  if (dist <= 0.0001) return 1.0;
  float stepSize = dist / float(SHADOW_STEPS);
  // 光学的厚みは歩幅（mm）に比例させる（補正あり）。補正なしは 1 歩あたり α のまま。
  float depthScale = uCorrect == 0 ? 1.0 : length(lightDir * stepSize * uBoxMm) / uOpacityUnitMm;
  vec3 pos = origin + lightDir * tNear;
  float opticalDepth = 0.0;
  for (int i = 0; i < SHADOW_STEPS; i++) {
    vec3 albedo;
    float alpha = sampleAlpha(pos, albedo);
    opticalDepth += -log(max(1.0 - alpha, 1e-4)) * depthScale;
    pos += lightDir * stepSize;
  }
  return exp(-opticalDepth);
}
float D_GGX(float NoH, float roughness) {
  float a2 = roughness * roughness * roughness * roughness;
  float d = (NoH * NoH) * (a2 - 1.0) + 1.0;
  return a2 / (PI * d * d + 1e-7);
}
float G_Smith(float NoL, float NoV, float roughness) {
  float a2 = roughness * roughness * roughness * roughness;
  float k = a2 * 0.5;
  float gL = NoL / (NoL * (1.0 - k) + k + 1e-5);
  float gV = NoV / (NoV * (1.0 - k) + k + 1e-5);
  return gL * gV;
}
vec3 F_Schlick(float cosTheta, vec3 F0) {
  return F0 + (1.0 - F0) * pow(max(1.0 - cosTheta, 0.0), 5.0);
}
vec3 cookTorranceSpecular(vec3 N, vec3 V, vec3 L, float roughness, vec3 F0) {
  vec3 H = normalize(V + L);
  float NoH = max(dot(N, H), 0.0);
  float NoV = max(dot(N, V), 1e-4);
  float NoL = max(dot(N, L), 0.0);
  float VoH = max(dot(V, H), 0.0);
  float D = D_GGX(NoH, roughness);
  float G = G_Smith(NoL, NoV, roughness);
  vec3 F = F_Schlick(VoH, F0);
  return D * G * F / (4.0 * NoV * NoL + 1e-5);
}
vec3 sampleGGX(vec3 V, vec3 N, float roughness) {
  float a2 = roughness * roughness * roughness * roughness;
  float r0 = rand();
  float r1 = rand();
  float cosTheta2 = (1.0 - r0) / (r0 * (a2 - 1.0) + 1.0);
  float cosTheta = sqrt(max(cosTheta2, 0.0));
  float sinTheta = sqrt(max(1.0 - cosTheta2, 0.0));
  float phi = 2.0 * PI * r1;
  vec3 up = abs(N.z) < 0.999 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
  vec3 T = normalize(cross(up, N));
  vec3 B = cross(N, T);
  vec3 H = normalize(T * (sinTheta * cos(phi)) + B * (sinTheta * sin(phi)) + N * cosTheta);
  return reflect(-V, H);
}

vec3 tracePath(vec3 rayOrigin, vec3 rayDir) {
  vec3 radiance = vec3(0.0);
  vec3 throughput = vec3(1.0);
  for (int bounce = 0; bounce < MAX_BOUNCES; bounce++) {
    float tNear, tFar;
    if (!intersectBox(rayOrigin, rayDir, tNear, tFar)) break;
    tNear = max(tNear, 0.0);
    float dist = tFar - tNear;
    if (dist <= 0.0001) break;
    int nSteps = primaryStepsFor(dist, rayDir);
    float stepSize = dist / float(nSteps);
    float stepMm = length(rayDir * stepSize * uBoxMm);
    vec3 pos = rayOrigin + rayDir * (tNear + rand() * stepSize);
    bool hit = false;
    vec3 hitAlbedo = vec3(0.0);
    for (int i = 0; i < nSteps; i++) {
      vec3 albedo;
      float alpha = stepAlpha(sampleAlpha(pos, albedo), stepMm);
      if (rand() < alpha) { hit = true; hitAlbedo = albedo; break; }
      pos += rayDir * stepSize;
    }
    if (!hit) break;
    float visibility = shadowTransmittance(pos);
    vec3 gradient = computeGradient(pos);
    float gradMag = length(gradient);
    if (gradMag >= uSurfaceGradientThreshold) {
      vec3 N = normalize(-gradient);
      if (dot(N, -rayDir) < 0.0) N = -N;
      vec3 V = -rayDir;
      vec3 L = uLightDir;
      float NoL = max(dot(N, L), 0.0);
      vec3 F0 = mix(vec3(0.04 * uSpecular), hitAlbedo, uMetallic);
      vec3 Fv = F_Schlick(max(dot(N, V), 1e-4), F0);
      float kS_scalar = clamp(max(Fv.r, max(Fv.g, Fv.b)), 0.0, 1.0);
      float kD = (1.0 - kS_scalar) * (1.0 - uMetallic);
      vec3 diffuse = kD * hitAlbedo / PI;
      vec3 spec = cookTorranceSpecular(N, V, L, max(uRoughness, 0.01), F0);
      vec3 ccSpec = uClearcoat * cookTorranceSpecular(N, V, L, max(uClearcoatRoughness, 0.01), vec3(0.04));
      vec3 direct = (diffuse + spec + ccSpec) * uLightIntensity * visibility * NoL
                  + hitAlbedo * uAmbientIntensity;
      radiance += throughput * direct;
      float specProb = clamp(kS_scalar, 0.1, 0.9);
      if (rand() < specProb) {
        vec3 nextDir = sampleGGX(V, N, max(uRoughness, 0.01));
        if (dot(nextDir, N) <= 0.0) break;
        throughput *= F_Schlick(max(dot(N, nextDir), 0.0), F0) / specProb;
        rayDir = nextDir;
      } else {
        vec3 nextDir = normalize(N + randomUnitVector());
        if (dot(nextDir, N) <= 0.0) break;
        throughput *= hitAlbedo / (1.0 - specProb);
        rayDir = nextDir;
      }
    } else {
      float cosTheta = dot(rayDir, uLightDir);
      float phase = phaseHG(cosTheta, uAnisotropy);
      vec3 direct = hitAlbedo * (uLightIntensity * visibility * phase * 4.0 * PI + uAmbientIntensity);
      radiance += throughput * direct;
      if (bounce >= 1) {
        float continueProb = clamp(max(hitAlbedo.r, max(hitAlbedo.g, hitAlbedo.b)), 0.05, 0.95);
        if (rand() > continueProb) break;
        throughput /= continueProb;
      }
      throughput *= hitAlbedo;
      rayDir = sampleHG(rayDir, uAnisotropy);
    }
    rayOrigin = pos;
  }
  return radiance;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec4 wF = uInvViewProj * vec4(ndc, 1.0, 1.0);
  vec3 farW = wF.xyz / wF.w;
  vec3 oTex = (uWorldToTex * vec4(uCameraPos, 1.0)).xyz;
  vec3 fTex = (uWorldToTex * vec4(farW, 1.0)).xyz;
  vec3 primaryDir = normalize(fTex - oTex);

  if (uDebugSteps == 1) {
    // 検査用: 一次レイの歩数をそのまま返す（RGBA32F の蓄積に書き、1 画素読み戻す）。
    float dn, df;
    int ns = 0;
    if (intersectBox(oTex, primaryDir, dn, df)) ns = primaryStepsFor(df - max(dn, 0.0), primaryDir);
    FragColor = vec4(float(ns) / 4096.0, 0.0, 0.0, 1.0);
    return;
  }

  uvec2 px = uvec2(gl_FragCoord.xy);
  uint pixelSeed = px.x * 1973u + px.y * 9277u + uFrameSeed * 26699u;

  vec3 accumulated = vec3(0.0);
  int samples = max(1, uSamplesPerFrame);
  for (int s = 0; s < samples; s++) {
    rngState = pixelSeed ^ (uint(s) * 374761393u);
    accumulated += tracePath(oTex, primaryDir);
  }
  accumulated /= float(samples);

  vec3 prev = texture(uPrevAccum, vUv).rgb;
  FragColor = vec4(prev + accumulated, 1.0);
}`;

// ── present（present.frag 移植）──
const PRESENT_FRAG = `#version 300 es
precision highp float;
in vec2 vUv;
out vec4 FragColor;
uniform sampler2D uAccumTex;
uniform float uFrameCount;
uniform float uExposure;
void main() {
  vec3 sum = texture(uAccumTex, vUv).rgb;
  vec3 color = (sum / max(uFrameCount, 1.0)) * uExposure;
  color = color / (1.0 + color);
  color = pow(max(color, 0.0), vec3(1.0 / 2.2));
  FragColor = vec4(color, 1.0);
}`;

/** パストレーサのマテリアル/ライトパラメータ。旧 `CinematicParams` に対応。 */
export interface PathTraceParams {
  lightIntensity: number;
  ambientIntensity: number;
  anisotropy: number;
  lightAngularRadius: number;
  samplesPerFrame: number;
  roughness: number;
  specular: number;
  metallic: number;
  clearcoat: number;
  clearcoatRoughness: number;
  surfaceGradientThreshold: number;
  exposure: number;
  /** world 空間の光源方向（正規化前でも可・シーンから光源へ）。 */
  lightDirWorld: V3;
}

export function defaultPathTraceParams(): PathTraceParams {
  return {
    lightIntensity: 1.5,
    ambientIntensity: 0.25,
    anisotropy: 0.3,
    lightAngularRadius: 0.08,
    samplesPerFrame: 1,
    roughness: 0.5,
    specular: 1,
    metallic: 0,
    clearcoat: 0,
    clearcoatRoughness: 0.05,
    surfaceGradientThreshold: 0.12,
    exposure: 1.5,
    lightDirWorld: [0.3, -0.5, 0.8],
  };
}

/** 3D テクスチャの実際の大きさ（テクスチャを作った後に読む）。 */
export interface CinematicTexInfo {
  /** 作ったテクスチャの寸法。 */
  texDims: BudgetVec3;
  /** 元のボリュームの寸法。 */
  srcDims: BudgetVec3;
  /** 間引き後の 1 テクセルの間隔 mm（元の箱と同じ長さを保つ）。 */
  spacingMm: BudgetVec3;
  /** テクスチャのバイト数（R16F）。 */
  textureBytes: number;
}

/** ROI の番号の格子（表示の 3D テクスチャと同じ寸法。x が最速）。 */
export interface CinematicLabelGrid {
  data: Uint8Array;
  dims: BudgetVec3;
}

export type CinematicLabelResult = { ok: true; bytes: number } | { ok: false; reason: "out-of-memory" | "error"; detail?: string };

/** ラベルのテクスチャの状態（検査・表示用）。 */
export interface CinematicLabelInfo {
  on: boolean;
  dims: BudgetVec3 | null;
  bytes: number;
  layers: number;
  /** 3D テクスチャを上げ直した回数。 */
  uploads: number;
  /** LUT を上げ直した回数。 */
  lutUploads: number;
}

export type CinematicCreateFailure = "unsupported" | "shader" | "out-of-memory" | "error";

export type CinematicCreateResult =
  | { ok: true; engine: CinematicEngine }
  | { ok: false; reason: CinematicCreateFailure; detail?: string };

export interface CinematicEngine {
  /** 3D テクスチャの実際の大きさ。 */
  getTexInfo(): CinematicTexInfo;
  /** 不透明度カーブの単位長さ（mm。vtk の scalarOpacityUnitDistance）。歩幅に応じた不透明度の補正の基準。蓄積はやり直す。 */
  setOpacityUnitMm(mm: number): void;
  /** 開発・検査用: 歩幅に応じた不透明度の補正を入／切（既定は入）。蓄積はやり直す。 */
  setOpacityCorrection(on: boolean): void;
  /** 開発・検査用: 中央の画素の一次レイの歩数（シェーダが決めた値）を読み戻す。蓄積は壊れる。読めなければ null。 */
  debugPrimarySteps(): number | null;
  /** このコンテキストが失われたか（GPU のメモリ不足・ドライバのリセットなど）。失われたら描画は止まる。 */
  isLost(): boolean;
  /** コンテキストが失われたときに呼ばれる。戻り値で解除。 */
  onLost(cb: () => void): () => void;
  /** 開発・検査用: 乱数の種をずらす（画は同じ分布で別の雑音になる。蓄積は呼び出し側が reset する）。 */
  setSeedOffset(n: number): void;
  /** 開発・検査用: 3D テクスチャの z 層を読み戻す（[0,1] に正規化した値、tx×ty の Float32Array）。読めなければ null。 */
  readTexLayer(z: number): Float32Array | null;
  /** vtk カメラ（renderer から取得）と表示サイズで per-pixel レイを更新。 */
  setCamera(invViewProj: number[], cameraPosWorld: V3): void;
  /** 色 LUT（W/L 焼き込み済み 256×4 RGBA 0..255）を設定。 */
  setLut(rgba: Uint8Array): void;
  /**
   * ROI の番号の格子を載せる（null で外す＝ROI の色で塗らない）。番号は補間せずに引く。蓄積はやり直す。
   * 確保に失敗したら外した状態にして理由を返す（描画は続けられる）。
   */
  setLabels(grid: CinematicLabelGrid | null): CinematicLabelResult;
  /** ROI ごとの色と不透明度（256×1×layers の RGBA。層 l−1 が番号 l）と、どの ROI でもない所を消すか。蓄積はやり直す。 */
  setLabelLut(rows: Uint8Array, layers: number, outsideHide: boolean): void;
  getLabelInfo(): CinematicLabelInfo;
  /** 開発・検査用: ラベルのテクスチャの z 層を読み戻す（tx×ty の番号）。読めなければ null。 */
  readLabelLayer(z: number): Uint8Array | null;
  /** 開発・検査用: 番号を線形補間して丸める（境目に別の番号が出る＝負例）。蓄積はやり直す。 */
  setLabelFilterForTest(mode: "nearest" | "linear"): void;
  /** tex 空間クリップ [min,max]（既定 [0,0,0]-[1,1,1]）。 */
  setClip(min: V3, max: V3): void;
  setParams(p: PathTraceParams): void;
  /** 蓄積をリセット（カメラ/パラメータ変化時）。 */
  reset(): void;
  /** 1 フレーム蓄積して present（収束まで毎フレーム呼ぶ）。 */
  renderFrame(): void;
  /** 現在の蓄積フレーム数。 */
  getFrameCount(): number;
  resize(width: number, height: number): void;
  /**
   * 内部解像度の縮小率 k（蓄積を ⌈W/k⌉×⌈H/k⌉ で作り直し、蓄積を 0 からやり直す。k=1 は全解像度＝今まで通り）。
   * レイは NDC から作るのでカメラ・幾何（LPS mm）は変わらない。present で canvas 全面に引き伸ばす。
   */
  setRenderScale(k: number): void;
  getRenderScale(): number;
  /** 蓄積の内部サイズ（縮小しているときは canvas より小さい）。 */
  getInternalSize(): { width: number; height: number };
  /** GPU の完了を待つ（1×1 の読み戻し）。1 フレームの実時間を測るために使う。 */
  finish(): void;
  /**
   * 直前に出したフレームが GPU で終わっているか（待たない）。遅い機械で未完了のフレームを溜めないために、
   * 呼び出し側は終わっていないあいだ次のフレームを出さない（GPU の命令は取り消せないので、溜めると操作への反応が遅れる）。
   */
  isIdle(): boolean;
  dispose(): void;
}

/**
 * WebGL2 パストレーサを canvas 上に構築する。3D テクスチャの寸法は呼び出し側が決める（`texDims`。
 * `cinematicBudget.planCinematicGrid` の結果）。失敗したら**作ったコンテキストを必ず解放**し、理由を返す
 * （unsupported=WebGL2・float 描画が使えない／shader／out-of-memory=テクスチャの確保で GPU のメモリ不足／error）。
 */
export function createCinematicPathTracer(
  canvas: HTMLCanvasElement,
  imageData: Any,
  geom: { origin: V3; spacing: V3; direction: number[]; dims: [number, number, number] },
  params: PathTraceParams,
  texDims: BudgetVec3,
): CinematicCreateResult {
  const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: false, antialias: false });
  if (!gl) return { ok: false, reason: "unsupported" };
  const release = (reason: CinematicCreateFailure, detail?: string): CinematicCreateResult => {
    try {
      gl.getExtension("WEBGL_lose_context")?.loseContext(); // 失敗した経路でもコンテキストを残さない（開閉で上限に達する）
    } catch {
      /* ignore */
    }
    return { ok: false, reason, detail };
  };
  if (!gl.getExtension("EXT_color_buffer_float")) return release("unsupported"); // RGBA32F レンダー必須
  const floatLinear = !!gl.getExtension("OES_texture_float_linear"); // 蓄積（RGBA32F）の線形補間用。ボリュームは R16F なので不要

  const compile = (type: number, src: string): WebGLShader | null => {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      // eslint-disable-next-line no-console
      console.error("[cinematic] shader error:", gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  };
  const link = (fragSrc: string): WebGLProgram | null => {
    const vs = compile(gl.VERTEX_SHADER, VERT);
    const fs = compile(gl.FRAGMENT_SHADER, fragSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    if (!prog) return null;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, "aPos");
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      // eslint-disable-next-line no-console
      console.error("[cinematic] link error:", gl.getProgramInfoLog(prog));
      return null;
    }
    return prog;
  };

  const traceProg = link(CINEMATIC_FRAG);
  const presentProg = link(PRESENT_FRAG);
  if (!traceProg || !presentProg) return release("shader");

  // フルスクリーン三角形。
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  // ── 3D ボリュームテクスチャ（正規化・箱平均で間引き・R16F）──
  const built = buildVolumeTexture(gl, imageData, geom.dims, texDims);
  if (!built.ok) return release(built.reason, built.detail);
  const volTex = built.tex;
  const texInfo: CinematicTexInfo = {
    texDims: built.texDims,
    srcDims: [geom.dims[0], geom.dims[1], geom.dims[2]],
    spacingMm: [0, 1, 2].map((i) => (geom.dims[i] * (geom.spacing[i] || 1)) / built.texDims[i]) as BudgetVec3,
    textureBytes: built.texDims[0] * built.texDims[1] * built.texDims[2] * TEXEL_BYTES,
  };
  let lost = false;
  const lostCbs = new Set<() => void>();
  canvas.addEventListener(
    "webglcontextlost",
    (e) => {
      e.preventDefault();
      lost = true;
      for (const cb of Array.from(lostCbs)) cb();
    },
    false,
  );

  // ── LUT テクスチャ（256×1 RGBA）──
  const lutTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, lutTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, grayscaleLut());
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  // ── ROI の番号（R8UI・補間なし）と ROI ごとの LUT（2D 配列）。使わないあいだも 1 テクセルの物を束ねておく
  // （サンプラの型とテクスチャの型が合わないと描画がエラーになるため）。
  const allocLabelTex = (dims: BudgetVec3, data: Uint8Array): WebGLTexture | null => {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R8UI, dims[0], dims[1], dims[2]);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, 0, dims[0], dims[1], dims[2], gl.RED_INTEGER, gl.UNSIGNED_BYTE, data);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return tex;
  };
  const uploadLabelLut = (rows: Uint8Array, layers: number): void => {
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, labelLutTex);
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA, 256, 1, layers, 0, gl.RGBA, gl.UNSIGNED_BYTE, rows);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  };
  let labelTex: WebGLTexture | null = allocLabelTex([1, 1, 1], new Uint8Array(1));
  const labelLutTex = gl.createTexture();
  uploadLabelLut(grayscaleLut(), 1);
  let labelOn = false;
  let labelDims: BudgetVec3 = [1, 1, 1];
  let labelLayers = 0;
  let labelUploads = 0;
  let labelLutUploads = 0;
  let outsideHide = false;
  let labelLinear = false;

  // ── ping-pong 蓄積 RGBA32F ──
  let W = Math.max(1, canvas.width);
  let H = Math.max(1, canvas.height);
  // 内部解像度の縮小率（操作中だけ 1 より大きい）と、蓄積の大きさ。
  let scale = 1;
  let IW = W;
  let IH = H;
  const internalSize = () => {
    IW = Math.max(1, Math.ceil(W / scale));
    IH = Math.max(1, Math.ceil(H / scale));
  };
  const accum: { tex: WebGLTexture; fbo: WebGLFramebuffer }[] = [];
  const makeAccum = (w: number, h: number) => {
    for (const a of accum) {
      gl.deleteTexture(a.tex);
      gl.deleteFramebuffer(a.fbo);
    }
    accum.length = 0;
    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
      // 縮小して描いた蓄積を引き伸ばして見せるので、float の線形補間が使えるときだけ LINEAR（k=1 では 1 対 1 で結果は変わらない）。
      const filter = floatLinear ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      accum.push({ tex, fbo });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  makeAccum(W, H);

  // uniform locations（trace）。
  const uT = (n: string) => gl.getUniformLocation(traceProg, n);
  const loc = {
    volumeTex: uT("volumeTex"), uLutTex: uT("uLutTex"), uPrevAccum: uT("uPrevAccum"),
    uInvViewProj: uT("uInvViewProj"), uWorldToTex: uT("uWorldToTex"), uCameraPos: uT("uCameraPos"),
    uWinCenter: uT("uWinCenter"), uWinWidth: uT("uWinWidth"),
    uLightDir: uT("uLightDir"), uLightIntensity: uT("uLightIntensity"), uAmbientIntensity: uT("uAmbientIntensity"),
    uAnisotropy: uT("uAnisotropy"), uLightAngularRadius: uT("uLightAngularRadius"),
    uSamplesPerFrame: uT("uSamplesPerFrame"), uFrameSeed: uT("uFrameSeed"),
    uClipMin: uT("uClipMin"), uClipMax: uT("uClipMax"),
    uRoughness: uT("uRoughness"), uSpecular: uT("uSpecular"), uMetallic: uT("uMetallic"),
    uClearcoat: uT("uClearcoat"), uClearcoatRoughness: uT("uClearcoatRoughness"),
    uSurfaceGradientThreshold: uT("uSurfaceGradientThreshold"),
    uTexDims: uT("uTexDims"), uBoxMm: uT("uBoxMm"), uOpacityUnitMm: uT("uOpacityUnitMm"),
    uMaxSteps: uT("uMaxSteps"), uCorrect: uT("uCorrect"), uDebugSteps: uT("uDebugSteps"),
    uLabelTex: uT("uLabelTex"), uLabelLut: uT("uLabelLut"), uLabelOn: uT("uLabelOn"),
    uOutsideHide: uT("uOutsideHide"), uLabelLinear: uT("uLabelLinear"), uLabelDims: uT("uLabelDims"),
  };
  const uP = (n: string) => gl.getUniformLocation(presentProg, n);
  const ploc = { uAccumTex: uP("uAccumTex"), uFrameCount: uP("uFrameCount"), uExposure: uP("uExposure") };

  // 状態。
  const worldToTex = buildWorldToTex(geom);
  let invViewProj: number[] = identity16();
  let cameraPos: V3 = [0, 0, 0];
  let clipMin: V3 = [0, 0, 0];
  let clipMax: V3 = [1, 1, 1];
  let p = { ...params };
  let frameCount = 0;
  let seedOffset = 0; // 検査用（乱数の種だけ変えて雑音の床を測る）
  let opacityUnitMm = 1.0; // vtk の scalarOpacityUnitDistance（呼び出し側が渡す）
  let opacityCorrection = true; // 検査用に切れる
  const boxMm: V3 = [geom.dims[0] * (geom.spacing[0] || 1), geom.dims[1] * (geom.spacing[1] || 1), geom.dims[2] * (geom.spacing[2] || 1)];
  const maxSteps = maxStepsFor(texInfo.texDims);
  let fence: WebGLSync | null = null; // 直前のフレームの完了を見る（isIdle）
  let src = 0; // 現在の「前フレーム蓄積」= accum[src]、書込先 = accum[1-src]

  const lightTex = (): V3 => {
    // world 光源方向 → tex 空間（線形部）→ 正規化。
    const l = p.lightDirWorld;
    const t: V3 = [
      worldToTex[0] * l[0] + worldToTex[4] * l[1] + worldToTex[8] * l[2],
      worldToTex[1] * l[0] + worldToTex[5] * l[1] + worldToTex[9] * l[2],
      worldToTex[2] * l[0] + worldToTex[6] * l[1] + worldToTex[10] * l[2],
    ];
    const n = Math.hypot(t[0], t[1], t[2]) || 1;
    return [t[0] / n, t[1] / n, t[2] / n];
  };

  const drawFullscreen = () => {
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  /** trace プログラムの uniform を現在の状態で設定する（renderFrame と検査用の読み戻しで共有）。 */
  const applyTraceUniforms = (debugSteps: boolean): void => {
  gl.uniformMatrix4fv(loc.uInvViewProj, false, new Float32Array(invViewProj));
  gl.uniformMatrix4fv(loc.uWorldToTex, false, new Float32Array(worldToTex));
  gl.uniform3fv(loc.uCameraPos, cameraPos);
  gl.uniform1f(loc.uWinCenter, 0.5);
  gl.uniform1f(loc.uWinWidth, 1.0);
  gl.uniform3fv(loc.uLightDir, lightTex());
  gl.uniform1f(loc.uLightIntensity, p.lightIntensity);
  gl.uniform1f(loc.uAmbientIntensity, p.ambientIntensity);
  gl.uniform1f(loc.uAnisotropy, p.anisotropy);
  gl.uniform1f(loc.uLightAngularRadius, p.lightAngularRadius);
  gl.uniform1i(loc.uSamplesPerFrame, Math.max(1, Math.round(p.samplesPerFrame)));
  gl.uniform1ui(loc.uFrameSeed, (frameCount + 1 + seedOffset) >>> 0);
  gl.uniform3fv(loc.uClipMin, clipMin);
  gl.uniform3fv(loc.uClipMax, clipMax);
  gl.uniform1f(loc.uRoughness, p.roughness);
  gl.uniform1f(loc.uSpecular, p.specular);
  gl.uniform1f(loc.uMetallic, p.metallic);
  gl.uniform1f(loc.uClearcoat, p.clearcoat);
  gl.uniform1f(loc.uClearcoatRoughness, p.clearcoatRoughness);
  gl.uniform1f(loc.uSurfaceGradientThreshold, p.surfaceGradientThreshold);
    gl.uniform3f(loc.uTexDims, texInfo.texDims[0], texInfo.texDims[1], texInfo.texDims[2]);
    gl.uniform3fv(loc.uBoxMm, boxMm);
    gl.uniform1f(loc.uOpacityUnitMm, opacityUnitMm);
    gl.uniform1i(loc.uMaxSteps, maxSteps);
    gl.uniform1i(loc.uCorrect, opacityCorrection ? 1 : 0);
    gl.uniform1i(loc.uDebugSteps, debugSteps ? 1 : 0);
    // ROI の番号と LUT（装置 3・4）。塗るのは番号と LUT の両方が載っているときだけ。
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_3D, labelTex);
    gl.uniform1i(loc.uLabelTex, 3);
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, labelLutTex);
    gl.uniform1i(loc.uLabelLut, 4);
    gl.uniform1i(loc.uLabelOn, labelOn && labelLayers > 0 ? 1 : 0);
    gl.uniform1i(loc.uOutsideHide, outsideHide ? 1 : 0);
    gl.uniform1i(loc.uLabelLinear, labelLinear ? 1 : 0);
    gl.uniform3f(loc.uLabelDims, labelDims[0], labelDims[1], labelDims[2]);
  };

  const engine: CinematicEngine = {
    getTexInfo() {
      return texInfo;
    },
    setOpacityUnitMm(mm) {
      if (Number.isFinite(mm) && mm > 0 && mm !== opacityUnitMm) {
        opacityUnitMm = mm;
        frameCount = 0;
      }
    },
    setOpacityCorrection(on) {
      if (on !== opacityCorrection) {
        opacityCorrection = on;
        frameCount = 0;
      }
    },
    debugPrimarySteps() {
      try {
        // 中央の画素の一次レイの歩数をシェーダに出力させ、1 画素読み戻す。蓄積は壊れるので 0 からやり直す。
        const dst = 1 - src;
        gl.bindFramebuffer(gl.FRAMEBUFFER, accum[dst].fbo);
        gl.viewport(0, 0, IW, IH);
        gl.disable(gl.BLEND);
        gl.useProgram(traceProg);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_3D, volTex);
        gl.uniform1i(loc.volumeTex, 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, lutTex);
        gl.uniform1i(loc.uLutTex, 1);
        gl.activeTexture(gl.TEXTURE2);
        gl.bindTexture(gl.TEXTURE_2D, accum[src].tex);
        gl.uniform1i(loc.uPrevAccum, 2);
        applyTraceUniforms(true);
        drawFullscreen();
        const px = new Float32Array(4);
        gl.readPixels(Math.floor(IW / 2), Math.floor(IH / 2), 1, 1, gl.RGBA, gl.FLOAT, px);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        frameCount = 0;
        return Math.round(px[0] * 4096);
      } catch {
        return null;
      }
    },
    setSeedOffset(n) {
      seedOffset = Math.max(0, Math.floor(n)) >>> 0;
    },
    isLost() {
      return lost || gl.isContextLost();
    },
    onLost(cb) {
      lostCbs.add(cb);
      return () => lostCbs.delete(cb);
    },
    readTexLayer(z) {
      try {
        const [tx, ty, tz] = texInfo.texDims;
        if (!(z >= 0 && z < tz)) return null;
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, volTex, 0, z);
        let out: Float32Array | null = null;
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
          out = new Float32Array(tx * ty * 4);
          gl.readPixels(0, 0, tx, ty, gl.RGBA, gl.FLOAT, out);
          const r = new Float32Array(tx * ty);
          for (let i = 0; i < r.length; i++) r[i] = out[i * 4];
          out = r;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fbo);
        return out;
      } catch {
        return null;
      }
    },
    setCamera(ivp, pos) {
      invViewProj = ivp.slice();
      cameraPos = [pos[0], pos[1], pos[2]];
    },
    setLut(rgba) {
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    },
    setLabels(grid) {
      const drop = () => {
        gl.deleteTexture(labelTex);
        labelTex = allocLabelTex([1, 1, 1], new Uint8Array(1));
        labelOn = false;
        labelDims = [1, 1, 1];
        frameCount = 0;
      };
      if (!grid) {
        if (labelOn) drop();
        return { ok: true, bytes: 0 };
      }
      const d = grid.dims;
      if (grid.data.length < d[0] * d[1] * d[2]) return { ok: false, reason: "error", detail: "size" };
      try {
        while (gl.getError() !== gl.NO_ERROR) {
          /* 直前までの未取得のエラーを捨てる（確保の結果だけを見る） */
        }
        gl.deleteTexture(labelTex);
        labelTex = allocLabelTex(d, grid.data);
        const err = gl.getError();
        if (err !== gl.NO_ERROR) {
          drop();
          return { ok: false, reason: err === gl.OUT_OF_MEMORY ? "out-of-memory" : "error", detail: `label:${err}` };
        }
      } catch (e) {
        drop();
        return { ok: false, reason: "error", detail: String(e) };
      }
      labelOn = true;
      labelDims = [d[0], d[1], d[2]];
      labelUploads++;
      frameCount = 0;
      return { ok: true, bytes: d[0] * d[1] * d[2] };
    },
    setLabelLut(rows, layers, hide) {
      const n = Math.max(0, Math.floor(layers));
      if (n > 0 && rows.length >= 256 * 4 * n) uploadLabelLut(rows, n);
      labelLayers = n > 0 && rows.length >= 256 * 4 * n ? n : 0;
      outsideHide = hide;
      labelLutUploads++;
      frameCount = 0;
    },
    getLabelInfo() {
      return {
        on: labelOn && labelLayers > 0,
        dims: labelOn ? labelDims : null,
        bytes: labelOn ? labelDims[0] * labelDims[1] * labelDims[2] : 0,
        layers: labelLayers,
        uploads: labelUploads,
        lutUploads: labelLutUploads,
      };
    },
    readLabelLayer(z) {
      try {
        if (!labelOn || !(z >= 0 && z < labelDims[2])) return null;
        const [tx, ty] = labelDims;
        const fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, labelTex, 0, z);
        let out: Uint8Array | null = null;
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) {
          const px = new Uint32Array(tx * ty * 4);
          gl.readPixels(0, 0, tx, ty, gl.RGBA_INTEGER, gl.UNSIGNED_INT, px);
          out = new Uint8Array(tx * ty);
          for (let i = 0; i < out.length; i++) out[i] = px[i * 4];
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(fbo);
        return out;
      } catch {
        return null;
      }
    },
    setLabelFilterForTest(mode) {
      labelLinear = mode === "linear";
      frameCount = 0;
    },
    setClip(min, max) {
      clipMin = [min[0], min[1], min[2]];
      clipMax = [max[0], max[1], max[2]];
    },
    setParams(next) {
      p = { ...next };
    },
    reset() {
      frameCount = 0;
    },
    getFrameCount() {
      return frameCount;
    },
    renderFrame() {
      const dst = 1 - src;
      // ── 蓄積パス: accum[dst] = accum[src](前) + 今フレームの推定 ──
      gl.bindFramebuffer(gl.FRAMEBUFFER, accum[dst].fbo);
      gl.viewport(0, 0, IW, IH);
      gl.disable(gl.BLEND);
      gl.useProgram(traceProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_3D, volTex);
      gl.uniform1i(loc.volumeTex, 0);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, lutTex);
      gl.uniform1i(loc.uLutTex, 1);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, frameCount === 0 ? accum[dst].tex : accum[src].tex);
      // frameCount===0 の前蓄積は 0 にしたいので、クリアした dst 自身をサンプル（下でクリア）。
      gl.uniform1i(loc.uPrevAccum, 2);
      if (frameCount === 0) {
        // dst をクリアしてから、それを prev(=0) としてサンプル。
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      applyTraceUniforms(false);
      drawFullscreen();
      frameCount++;
      src = dst; // 次回の prev = 今書いた dst

      // ── present: canvas へ ──
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, W, H);
      gl.useProgram(presentProg);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, accum[src].tex);
      gl.uniform1i(ploc.uAccumTex, 0);
      gl.uniform1f(ploc.uFrameCount, frameCount);
      gl.uniform1f(ploc.uExposure, p.exposure);
      drawFullscreen();
      if (fence) gl.deleteSync(fence);
      fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
    },
    isIdle() {
      if (!fence) return true;
      // WebGL では getSyncParameter(SYNC_STATUS) で見る（clientWaitSync の待たない呼び出しは、実際は未完了でも終わったように返しうる）
      if (gl.getSyncParameter(fence, gl.SYNC_STATUS) !== gl.SIGNALED) return false;
      gl.deleteSync(fence);
      fence = null;
      return true;
    },
    resize(width, height) {
      W = Math.max(1, Math.floor(width));
      H = Math.max(1, Math.floor(height));
      canvas.width = W;
      canvas.height = H;
      internalSize();
      makeAccum(IW, IH);
      src = 0;
      frameCount = 0;
    },
    setRenderScale(k) {
      const next = Number.isFinite(k) && k >= 1 ? Math.floor(k) : 1;
      if (next === scale) return;
      scale = next;
      internalSize();
      makeAccum(IW, IH);
      src = 0;
      frameCount = 0;
    },
    getRenderScale() {
      return scale;
    },
    getInternalSize() {
      return { width: IW, height: IH };
    },
    finish() {
      gl.bindFramebuffer(gl.FRAMEBUFFER, accum[src].fbo);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, new Float32Array(4));
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (fence) {
        gl.deleteSync(fence);
        fence = null;
      }
    },
    dispose() {
      lostCbs.clear(); // 自分で loseContext するので、その通知は失敗として扱わせない
      try {
        if (fence) gl.deleteSync(fence);
        for (const a of accum) {
          gl.deleteTexture(a.tex);
          gl.deleteFramebuffer(a.fbo);
        }
        gl.deleteTexture(volTex);
        gl.deleteTexture(lutTex);
        gl.deleteTexture(labelTex);
        gl.deleteTexture(labelLutTex);
        gl.deleteProgram(traceProg);
        gl.deleteProgram(presentProg);
        gl.deleteBuffer(vbo);
        gl.deleteVertexArray(vao);
      } catch {
        /* ignore */
      }
      // ⚠️ リソース削除だけでは WebGL コンテキスト自体が残る（canvas が GC されるまで生存）。
      // 開閉を繰り返すとブラウザのコンテキスト上限に達し、古いコンテキストが強制ロスト＝白画面、
      // 以降 getContext() が null を返して 3D 表示が起動不能になるため、明示的にロストさせる。
      try {
        gl.getExtension("WEBGL_lose_context")?.loseContext();
      } catch {
        /* ignore */
      }
    },
  };
  return { ok: true, engine };
}

// ── ヘルパ ──────────────────────────────────────────────────────

/** グレースケール 256×1 RGBA（初期 LUT）。 */
function grayscaleLut(): Uint8Array {
  const a = new Uint8Array(256 * 4);
  for (let i = 0; i < 256; i++) {
    a[i * 4] = i;
    a[i * 4 + 1] = i;
    a[i * 4 + 2] = i;
    a[i * 4 + 3] = i; // alpha ランプ
  }
  return a;
}

/**
 * imageData のスカラーを [0,1] に正規化し、{@link texDims} の R16F 3D テクスチャにする（寸法が違う軸は箱平均で間引く）。
 * `texStorage3D` で確保してから z の板ごとに `texSubImage3D` で上げる（一時配列は板 1 枚＋元スライス 1 枚ぶん）。
 * 確保・アップロードの直後に `gl.getError()` を見て、GPU のメモリ不足（OUT_OF_MEMORY）を失敗として返す。
 * R16F は WebGL2 の本体で線形補間できる（拡張が要らない）。float→半精度の変換は最近接丸めか切り捨てかが実装まかせで
 * （実機の Mesa では切り捨て相当だった）、誤差は [0,1] で最大 1 ulp ＝ 2^-11 以下。LUT の 1 段（1/255）の 1/7 以下。
 */
function buildVolumeTexture(
  gl: WebGL2RenderingContext,
  imageData: Any,
  dims: [number, number, number],
  texDims: BudgetVec3,
): { ok: true; tex: WebGLTexture; texDims: BudgetVec3 } | { ok: false; reason: CinematicCreateFailure; detail?: string } {
  try {
    const scalars = imageData.getPointData().getScalars();
    const data = scalars.getData() as ArrayLike<number>;
    const [nx, ny, nz] = dims;
    if (!data || data.length < nx * ny * nz) return { ok: false, reason: "error", detail: "no-scalars" };
    let dmin = Infinity, dmax = -Infinity;
    const range = scalars.getRange?.();
    if (Array.isArray(range) && range.length >= 2 && range[1] > range[0]) {
      dmin = range[0];
      dmax = range[1];
    } else {
      for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (v < dmin) dmin = v;
        if (v > dmax) dmax = v;
      }
    }
    const span = dmax - dmin || 1;
    const td: BudgetVec3 = [
      Math.max(1, Math.min(nx, Math.floor(texDims[0]))),
      Math.max(1, Math.min(ny, Math.floor(texDims[1]))),
      Math.max(1, Math.min(nz, Math.floor(texDims[2]))),
    ];
    while (gl.getError() !== gl.NO_ERROR) {
      /* 直前までの未取得のエラーを捨てる（確保の結果だけを見る） */
    }
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.texStorage3D(gl.TEXTURE_3D, 1, gl.R16F, td[0], td[1], td[2]);
    let err = gl.getError();
    if (err !== gl.NO_ERROR) {
      gl.deleteTexture(tex);
      return { ok: false, reason: err === gl.OUT_OF_MEMORY ? "out-of-memory" : "error", detail: `texStorage3D:${err}` };
    }
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    resampleSlabs(data, dims, td, dmin, span, (z, slab) => {
      gl.texSubImage3D(gl.TEXTURE_3D, 0, 0, 0, z, td[0], td[1], 1, gl.RED, gl.FLOAT, slab);
    });
    err = gl.getError();
    if (err !== gl.NO_ERROR) {
      gl.deleteTexture(tex);
      return { ok: false, reason: err === gl.OUT_OF_MEMORY ? "out-of-memory" : "error", detail: `texSubImage3D:${err}` };
    }
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return { ok: true, tex: tex as WebGLTexture, texDims: td };
  } catch (e) {
    return { ok: false, reason: "error", detail: String(e) };
  }
}

/** world→tex[0,1] の列優先 mat4（origin/spacing/direction/dims 由来。`labelVolume.worldToVoxel` と同じ写像）。 */
function buildWorldToTex(geom: {
  origin: V3;
  spacing: V3;
  direction: number[];
  dims: [number, number, number];
}): number[] {
  const { origin: o, spacing: s, direction: d, dims: D } = geom;
  const m = new Array<number>(16).fill(0);
  for (let b = 0; b < 3; b++) {
    const dir: V3 = [d[b], d[3 + b], d[6 + b]]; // 軸 b の world 方向
    const sd = (s[b] || 1) * (D[b] || 1);
    const ax = dir[0] / sd, ay = dir[1] / sd, az = dir[2] / sd;
    const tb = -(dir[0] * o[0] + dir[1] * o[1] + dir[2] * o[2]) / sd + 0.5 / (D[b] || 1);
    m[0 * 4 + b] = ax;
    m[1 * 4 + b] = ay;
    m[2 * 4 + b] = az;
    m[3 * 4 + b] = tb;
  }
  m[0 * 4 + 3] = 0;
  m[1 * 4 + 3] = 0;
  m[2 * 4 + 3] = 0;
  m[3 * 4 + 3] = 1;
  return m;
}

function identity16(): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
}
