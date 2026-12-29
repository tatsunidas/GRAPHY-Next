/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインから別のプラグインのサービスを呼ぶ（`host.plugins.callService`・H80）の本体ロジック（画面・読み込みに依存しない）。
 *
 * <p>許可は**呼ばれる側**が決める（`services[]` と `callableBy`）。呼ぶ側には `plugin-call` 権限と、能力ごとの契約の範囲
 * （`requires`）が要る。**副作用のある確認・実行より前に、安い検査をすべて済ませる**（権限 → 連鎖の深さ・循環 → 宣言 →
 * 契約・版の範囲 → 引数 → 利用者の確認 → 実行 → 結果）。どれかで落ちたら、相手のコードは読み込みもしない。
 *
 * <p>黙って別の提供側へ切り替えない。結果は補正せず、JSON にできない・大きすぎるものは止める。
 */
import type { Ledger } from "../aireview/api";
import { validatePluginArgs } from "../assistant/pluginTools";
import { toolTimeoutMs } from "../viewer2d/pluginToolBridge";
import { EffectViolation } from "./hostEffects";
import type { PluginCallOptions, PluginCallOutcome, PluginManifest, PluginServiceListing, PluginServiceModel, PluginServiceSpec } from "./pluginTypes";

export const PLUGIN_CALL_PERMISSION = "plugin-call";
/** 呼び出しの連鎖（呼び出し元から数えたプラグインの数）の上限。肺 → オーケストレータ → 提供側 で 2 つ目の呼び出しまで。 */
export const MAX_CHAIN = 2;
/** サービスの結果（JSON）の大きさの上限。超えたら切り詰めず止める。 */
export const MAX_RESULT_BYTES = 1024 * 1024;
const MAX_SERVICE_TIMEOUT_MS = 3600000;

/** `1.0`・`1.2.3`・`>=1.0 <2.0` のような範囲（比較子を空白で並べる・AND）を満たすか。欠けた桁は 0。壊れた範囲は満たさない。 */
export function satisfiesRange(version: string, range: string): boolean {
  const v = parseVer(version);
  if (!v) return false;
  const tokens = range.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return false;
  for (const tok of tokens) {
    const m = /^(>=|<=|>|<|=)?(\d{1,3}(?:\.\d{1,3}){0,2})$/.exec(tok);
    if (!m) return false;
    const t = parseVer(m[2]);
    if (!t) return false;
    const c = cmp(v, t);
    const ok = { ">=": c >= 0, "<=": c <= 0, ">": c > 0, "<": c < 0, "=": c === 0, "": c === 0 }[m[1] ?? ""];
    if (!ok) return false;
  }
  return true;
}

function parseVer(s: string): [number, number, number] | null {
  const m = /^v?(\d{1,3})(?:\.(\d{1,3}))?(?:\.(\d{1,3}))?(?:[-+].*)?$/.exec(s.trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

function cmp(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  return 0;
}

export interface CallConfirmRequest {
  callerId: string;
  callerName: string;
  targetId: string;
  targetName: string;
  service: string;
  capability: string;
  description: string;
  effect: PluginServiceSpec["effect"];
  /** 引数の表示用。患者情報は入れない（臓器名など宣言された閉じた型の値だけ）。 */
  args: Record<string, unknown>;
}

export interface CallAuditEntry {
  callerId: string;
  targetId: string;
  service: string;
  capability: string;
  contract: string;
  ok: boolean;
  error?: string;
}

export interface PluginCallDeps {
  manifests(): Promise<PluginManifest[]>;
  /** 相手の実装を取り出す（host を束ねて effect を強制した関数）。`chain` はその実装が更に呼ぶときの連鎖。無ければ null。 */
  load(target: PluginManifest, spec: PluginServiceSpec, chain: string[]): Promise<((args: Record<string, unknown>) => unknown) | null>;
  confirm(req: CallConfirmRequest): Promise<boolean>;
  audit?(e: CallAuditEntry): void;
  /** 利用者向けの 3 要素（何が起きた・原因・次の一手）の文。`code` ごとに ja/en を返す。 */
  message(code: string, vars?: Record<string, string>): string;
  /** モデル台帳。モデルを申告している提供側にだけ引く。 */
  modelLedger?(): Promise<Ledger>;
}

/**
 * この能力で使うモデルの確認状態。`capabilities` を書いていないモデルは、どの能力にも使うものとして数える。
 * 「確認済みだけ使う」で、使えるモデルが 1 つも無ければ `blocked`。モデルの申告が無い提供側は止めない
 * （AI を使わない機能かもしれず、本体からは区別できない）。
 */
export function modelGate(ledger: Ledger, pluginId: string, capability: string): { models: PluginServiceModel[]; blocked: boolean } {
  const rows = ledger.models.filter(
    (m) => m.pluginId === pluginId && (!m.capabilities?.length || m.capabilities.includes(capability)),
  );
  return {
    models: rows.map((m) => ({ modelId: m.modelId, name: m.name, version: m.version, status: m.status, selectable: m.selectable })),
    blocked: ledger.confirmedOnly && rows.length > 0 && !rows.some((m) => m.selectable),
  };
}

const fail = (deps: PluginCallDeps, error: string, vars?: Record<string, string>): PluginCallOutcome => ({
  ok: false,
  error,
  message: deps.message(error.split(":")[0], { ...vars, detail: error.includes(":") ? error.slice(error.indexOf(":") + 1) : "" }),
});

/** 相手がこの呼び出し元に対して互換か。互換でなければ理由（利用者向けでなく診断用）を返す。 */
export function compatibility(caller: PluginManifest, target: PluginManifest, spec: PluginServiceSpec): { ok: true } | { ok: false; reason: string } {
  const need = caller.requires?.[spec.capability];
  if (!need) return { ok: false, reason: `contract-not-declared:${spec.capability}` };
  if (!satisfiesRange(spec.contract, need)) return { ok: false, reason: `contract ${spec.contract} is outside ${need}` };
  const dep = caller.enginesPlugins?.[target.id];
  if (dep && !satisfiesRange(target.version, dep)) return { ok: false, reason: `${target.id} ${target.version} is outside ${dep}` };
  return { ok: true };
}

export async function listPluginServices(
  deps: PluginCallDeps,
  caller: PluginManifest,
  filter?: { capability?: string },
): Promise<PluginServiceListing[]> {
  if (!caller.permissions?.includes(PLUGIN_CALL_PERMISSION)) return [];
  const out: PluginServiceListing[] = [];
  let ledger: Promise<Ledger | null> | null = null;
  // 台帳が読めなければ、確認状態は分からないので使えるとは言わない
  const readLedger = () => (ledger ??= deps.modelLedger!().catch(() => null));
  for (const m of await deps.manifests()) {
    if (m.id === caller.id || !m.callableBy?.includes(caller.id)) continue;
    for (const s of m.services ?? []) {
      if (filter?.capability && s.capability !== filter.capability) continue;
      // 自分の requires に無い能力は見せない（呼べないものを並べない）
      if (!caller.requires || !(s.capability in caller.requires)) continue;
      let c = compatibility(caller, m, s);
      let models: PluginServiceModel[] | undefined;
      if (m.models?.length && deps.modelLedger) {
        const l = await readLedger();
        const gate = l && modelGate(l, m.id, s.capability);
        if (gate && gate.models.length) models = gate.models;
        if (c.ok && !gate) c = { ok: false, reason: "model-ledger-unavailable" };
        else if (c.ok && gate?.blocked) c = { ok: false, reason: "model-not-confirmed" };
      }
      out.push({
        pluginId: m.id,
        pluginName: m.name,
        pluginVersion: m.version,
        service: s.name,
        capability: s.capability,
        contract: s.contract,
        effect: s.effect,
        description: s.description,
        compatible: c.ok,
        ...(c.ok ? {} : { reason: c.reason }),
        ...(models ? { models } : {}),
      });
    }
  }
  return out;
}

/**
 * @param chain 呼び出し元までの連鎖（呼び出し元自身を含む。最初の呼び出しなら `[caller.id]`）
 */
export async function callPluginService(
  deps: PluginCallDeps,
  caller: PluginManifest,
  chain: string[],
  targetId: string,
  service: string,
  args: Record<string, unknown> | undefined,
  opts?: PluginCallOptions,
): Promise<PluginCallOutcome> {
  // 1. 権限
  if (!caller.permissions?.includes(PLUGIN_CALL_PERMISSION)) return fail(deps, "permission-denied", { caller: caller.name });
  // 2. 連鎖の深さと循環
  if (chain.length > MAX_CHAIN) return fail(deps, "depth-exceeded");
  if (targetId === caller.id || chain.includes(targetId)) return fail(deps, "cycle", { target: targetId });
  // 3. 相手の宣言。許可の無い呼び出し元には、相手が在るかも・サービス名も明かさない
  let manifests: PluginManifest[];
  try {
    manifests = await deps.manifests();
  } catch {
    return fail(deps, "unavailable");
  }
  const target = manifests.find((m) => m.id === targetId);
  if (!target || !target.callableBy?.includes(caller.id)) return fail(deps, "not-callable", { target: targetId, caller: caller.name });
  const spec = target.services?.find((s) => s.name === service);
  if (!spec) return fail(deps, "unknown-service", { target: target.name, service });
  // 4. 契約と版の範囲
  const c = compatibility(caller, target, spec);
  if (!c.ok) {
    return fail(deps, c.reason.startsWith("contract-not-declared") ? "contract-not-declared" : "contract-mismatch", {
      target: target.name,
      version: target.version,
      contract: spec.contract,
      capability: spec.capability,
      need: caller.requires?.[spec.capability] ?? "-",
      reason: c.reason,
    });
  }
  // モデルの確認状態（相手のコードを読み込む前）。指定された提供側が使えなければ、別の提供側へは切り替えない
  if (target.models?.length && deps.modelLedger) {
    let ledger: Ledger;
    try {
      ledger = await deps.modelLedger();
    } catch {
      return fail(deps, "unavailable", { target: target.name });
    }
    if (modelGate(ledger, target.id, spec.capability).blocked) return fail(deps, "model-not-confirmed", { target: target.name });
  }
  // 5. 引数
  const v = validatePluginArgs(spec.parameters, args);
  if (!v.ok) return fail(deps, `bad-args:${v.error}`);
  // 6. 利用者の確認（既定は取り消し）。ここまでは相手のコードを読み込んでいない
  let allowed = false;
  try {
    allowed = await deps.confirm({
      callerId: caller.id,
      callerName: caller.name,
      targetId: target.id,
      targetName: target.name,
      service: spec.name,
      capability: spec.capability,
      description: spec.description,
      effect: spec.effect,
      args: v.params,
    });
  } catch {
    allowed = false;
  }
  if (!allowed) return fail(deps, "cancelled", { target: target.name });
  // 7. 実行
  const audit = (ok: boolean, error?: string) =>
    deps.audit?.({ callerId: caller.id, targetId: target.id, service: spec.name, capability: spec.capability, contract: spec.contract, ok, ...(error ? { error } : {}) });
  const timeoutMs = Math.min(opts?.timeoutMs ?? Infinity, spec.timeoutSec ? Math.min(MAX_SERVICE_TIMEOUT_MS, toolTimeoutMsLong(spec.timeoutSec)) : toolTimeoutMs(undefined));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fn = await deps.load(target, spec, [...chain, target.id]);
    if (!fn) {
      audit(false, "unavailable");
      return fail(deps, "unavailable", { target: target.name });
    }
    const data = await Promise.race([
      Promise.resolve().then(() => fn(v.params)),
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => rej(new Error("timeout")), timeoutMs);
      }),
    ]);
    // 8. 結果。JSON にできない・大きすぎるものは補正せず止める
    let json: string | undefined;
    try {
      json = JSON.stringify(data === undefined ? null : data);
    } catch {
      json = undefined;
    }
    if (json === undefined || json.length > MAX_RESULT_BYTES) {
      audit(false, "bad-result");
      return fail(deps, "bad-result", { target: target.name });
    }
    audit(true);
    return {
      ok: true,
      data: JSON.parse(json) as unknown,
      provider: { pluginId: target.id, pluginVersion: target.version, service: spec.name, capability: spec.capability, contract: spec.contract },
    };
  } catch (e) {
    const code = e instanceof EffectViolation ? "effect-violation" : e instanceof Error && e.message === "timeout" ? "timeout" : "plugin-error";
    audit(false, code);
    return fail(deps, code, { target: target.name });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** サービスの待ち時間。AI ツールの上限（900 秒）でなく、外部計算機を使う長いサービス向けに最大 1 時間まで許す。 */
function toolTimeoutMsLong(sec: number): number {
  return Number.isFinite(sec) ? Math.max(5000, Math.round(sec * 1000)) : 30000;
}
