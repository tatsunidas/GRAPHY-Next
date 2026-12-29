/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 提供元 1 件の追加・編集フォーム。設計: `fw/ai-routing-design.md` §14
 *
 * <h3>🔑 何のためにあるか</h3>
 * **「どの AI が来ても足せる」ようにするため。** OpenAI 互換の口を持つ提供元なら、
 * アダプタを書かずにここから登録できる。
 *
 * <h3>🔴 検査をここに書き写さないこと</h3>
 * 形の検査は main の `aiProviders.validateProvider` が正本。ここは入力中に
 * `aiProvidersValidate`（書かない口）を叩いて**その結果を見せるだけ**。
 * 二重に持つと必ずずれ、「画面では通るのに保存で消える」が起きる。
 *
 * <h3>意図的に出していない欄</h3>
 * **追加ヘッダ（`headers`）**。自由記入欄を出すと利用者は必ず `x-api-key: sk-…` を貼り、
 * 鍵が `ai-providers.json` に平文で入る（そこはレンダラから読める）。JSON を手で書く人のために
 * 受理はするが、欄は出さない。
 */
import React, { useEffect, useMemo, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { desktop, type AiProviderEntry } from "../desktopBridge";

/** 編集中の下書き。**すべて文字列で持つ**（入力途中の状態を壊さない）。 */
export interface ProviderDraft {
  id: string;
  label: string;
  kind: string;
  endpoint: string;
  pathStyle: string;
  apiVersion: string;
  authHeader: string;
  authPrefix: string;
  /** API キーを使わない（`auth: "none"`）。この PC の中か、院内の宛先だけ（main が検査する）。 */
  authNone: boolean;
  /** 会話のツール呼び出しの扱い。画面からは変えられない（持ち回りだけ）。 */
  toolMode: string;
  /** Gemini 3 系の思考の深さ（minimal/low/medium/high）。空欄＝既定（ツールを使う会話は high）。 */
  thinkingLevel: string;
  models: Record<string, string>;
  paths: Record<string, string>;
}

/** 既定値の案内（placeholder に出す）。**空欄＝この既定を使う**が見て分かるように。 */
const DEFAULTS: Record<string, { auth: string; prefix: string; apiVersion: string; path: Record<string, string> }> = {
  gemini: {
    auth: "x-goog-api-key",
    prefix: "",
    apiVersion: "v1beta",
    path: { "image-to-image": "/v1beta/models/<model>:generateContent", "image-to-text": "/v1beta/models/<model>:generateContent" },
  },
  openai: {
    auth: "Authorization",
    prefix: "Bearer ",
    apiVersion: "",
    path: { "image-to-image": "/v1/images/edits", "image-to-text": "/v1/chat/completions" },
  },
  "azure-openai": {
    auth: "api-key",
    prefix: "",
    apiVersion: "2024-10-21",
    path: { "image-to-image": "/openai/deployments/<model>/images/edits", "image-to-text": "/openai/deployments/<model>/chat/completions" },
  },
  anthropic: {
    auth: "x-api-key",
    prefix: "",
    apiVersion: "2026-10-21",
    path: { "image-to-text": "/v1/messages", "text-to-text": "/v1/messages" },
  },
};

/** 系統が持たない用途（欄を使えなくする）。 */
export const UNSUPPORTED_BY_KIND: Record<string, readonly string[]> = { anthropic: ["image-to-image", "speech-to-text"] };

/** Anthropic を選んだときに入れておくモデル名（公式の現行のもの）。利用者が書き換えられる。 */
export const ANTHROPIC_DEFAULT_MODEL = "claude-opus-5-6";

/**
 * 取得した名前を、用途ごとの候補に分ける。
 *
 * <p>🔴 **名前だけで判定する提案であって、制限ではない**（各社が名前の付け方を変えると外れる）。
 * だから候補を絞るだけで、手入力と保存は止めない。絞って空になるときは全件に戻す。
 * 一覧の API は能力（画像を編集できるか）を返さない提供元が多く、チャット用を画像用の欄に選んで
 * 「モデルが存在しない」と 400 になる取り違えが実際に起きた。
 */
export function modelCandidates(all: string[], capability: string): string[] {
  const tokens = (m: string) => m.toLowerCase().split(/[-_./:]/);
  const isImage = (m: string) => m.toLowerCase().startsWith("dall-e") || tokens(m).includes("image");
  const NOT_CHAT = new Set(["embedding", "tts", "whisper", "transcribe", "moderation", "realtime", "audio", "sora", "live"]);
  const pick = (pred: (m: string) => boolean) => {
    const r = all.filter(pred);
    return r.length > 0 ? r : all;
  };
  if (capability === "image-to-image") return pick(isImage);
  if (capability === "image-to-text") return pick((m) => !isImage(m) && !tokens(m).some((t) => NOT_CHAT.has(t)));
  return all;
}

export function emptyDraft(capabilities: string[]): ProviderDraft {
  const models: Record<string, string> = {};
  const paths: Record<string, string> = {};
  for (const c of capabilities) {
    models[c] = "";
    paths[c] = "";
  }
  return { id: "", label: "", kind: "openai", endpoint: "", pathStyle: "", apiVersion: "", authHeader: "", authPrefix: "", authNone: false, toolMode: "", thinkingLevel: "", models, paths };
}

/** 追加時に選べる提供元。`endpoint` が空のものは利用者ごとに違う（Azure）か自由入力（その他）。 */
export const PRESETS = [
  { key: "openai", label: "OpenAI", id: "openai", kind: "openai", endpoint: "https://api.openai.com" },
  { key: "gemini", label: "Google Gemini", id: "gemini", kind: "gemini", endpoint: "https://generativelanguage.googleapis.com" },
  { key: "anthropic", label: "Anthropic", id: "anthropic", kind: "anthropic", endpoint: "https://api.anthropic.com" },
  { key: "azure", label: "Azure OpenAI", id: "azure-openai", kind: "azure-openai", endpoint: "" },
  { key: "other", label: "", id: "", kind: "openai", endpoint: "" },
] as const;
export type PresetKey = (typeof PRESETS)[number]["key"];

/**
 * プリセットから新規の下書きを作る。id が既存と重なれば `-2`, `-3` … を付ける。
 * 🔑 **モデル名は入れない**——使うモデルは利用者が決める（仮の値を置かない）。
 */
export function presetDraft(key: PresetKey, existingIds: string[], capabilities: string[]): ProviderDraft {
  const p = PRESETS.find((x) => x.key === key) ?? PRESETS[PRESETS.length - 1];
  let id: string = p.id;
  for (let n = 2; id && existingIds.includes(id); n++) id = `${p.id}-${n}`;
  const draft = { ...emptyDraft(capabilities), id, label: p.label, kind: p.kind, endpoint: p.endpoint };
  if (p.kind === "anthropic") {
    for (const c of ["image-to-text", "text-to-text"]) if (c in draft.models) draft.models[c] = ANTHROPIC_DEFAULT_MODEL;
  }
  return draft;
}

export function toDraft(p: AiProviderEntry, capabilities: string[]): ProviderDraft {
  const d = emptyDraft(capabilities);
  const auth = typeof p.auth === "object" && p.auth ? p.auth : {};
  return {
    ...d,
    id: p.id,
    label: p.label,
    kind: p.kind,
    endpoint: p.endpoint,
    pathStyle: p.pathStyle ?? "",
    apiVersion: p.apiVersion ?? "",
    authHeader: auth.header ?? "",
    authPrefix: auth.prefix ?? "",
    authNone: p.auth === "none",
    toolMode: p.toolMode ?? "",
    thinkingLevel: p.thinkingLevel ?? "",
    models: { ...d.models, ...p.models },
    paths: { ...d.paths, ...(p.paths ?? {}) },
  };
}

/** 下書きを保存する形へ。**空欄は項目ごと落とす**（「未指定＝既定」を保つ）。 */
export function fromDraft(d: ProviderDraft): AiProviderEntry {
  const models: Record<string, string> = {};
  for (const [k, v] of Object.entries(d.models)) if (v.trim() && !UNSUPPORTED_BY_KIND[d.kind]?.includes(k)) models[k] = v.trim();
  const paths: Record<string, string> = {};
  for (const [k, v] of Object.entries(d.paths)) if (v.trim()) paths[k] = v.trim();
  const out: AiProviderEntry = {
    id: d.id.trim(),
    label: d.label.trim() || d.id.trim(),
    kind: d.kind,
    endpoint: d.endpoint.trim(),
    models,
  };
  if (d.authHeader.trim() || d.authPrefix) out.auth = { header: d.authHeader.trim(), prefix: d.authPrefix };
  else if (d.authNone) out.auth = "none";
  if (d.toolMode) out.toolMode = d.toolMode;
  if (d.kind === "gemini" && d.thinkingLevel) out.thinkingLevel = d.thinkingLevel;
  if (d.pathStyle) out.pathStyle = d.pathStyle;
  if (d.apiVersion.trim()) out.apiVersion = d.apiVersion.trim();
  if (Object.keys(paths).length) out.paths = paths;
  return out;
}

interface Props {
  draft: ProviderDraft;
  /** 新規なら true（id を編集できるのは新規のときだけ）。 */
  isNew: boolean;
  capabilities: string[];
  /** ほかの提供元（保存時に丸ごと渡すため、検査もこの並びで行う）。 */
  others: AiProviderEntry[];
  defaults: Record<string, string>;
  busy: boolean;
  onCancel: () => void;
  /** 編集のとき、保存済みの鍵があるか（一覧の取得は保存済みの鍵を使う）。 */
  hasApiKey?: boolean;
  /** `apiKey` は追加フォームで入れたときだけ（空なら渡さない）。 */
  onSave: (entry: AiProviderEntry, apiKey?: string) => void;
}

export function AiProviderForm({ draft: initial, isNew, capabilities, others, defaults, busy, hasApiKey, onCancel, onSave }: Props) {
  const { t } = useI18n();
  const d = desktop();
  const [draft, setDraft] = useState<ProviderDraft>(initial);
  const [problems, setProblems] = useState<string[]>([]);
  /** 新規のときの選択（"" ＝ まだ選んでいない）。編集では使わない。 */
  const [preset, setPreset] = useState<PresetKey | "">("");
  const [endpointCustom, setEndpointCustom] = useState(false);
  const [apiKey, setApiKey] = useState("");
  /** 提供元の API から取った、選べるモデル名（空＝まだ取っていない）。 */
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [listState, setListState] = useState<"idle" | "loading" | { error: string }>("idle");

  const entry = useMemo(() => fromDraft(draft), [draft]);
  const hint = DEFAULTS[draft.kind] ?? DEFAULTS.openai;

  // 🔑 入力中の検査は **main に聞く**（規則を書き写さない）。300ms だけ待つ。
  useEffect(() => {
    const validate = d?.aiProvidersValidate;
    if (!validate) return;
    let alive = true;
    const timer = setTimeout(() => {
      void validate({ providers: [...others, entry], defaults })
        .then((r) => {
          if (!alive) return;
          // この提供元に関わるものだけを見せる（他の提供元の問題は下部にまとめて出る）。
          setProblems(r.problems.filter((p) => p.startsWith(`provider:${entry.id}:`) || p.startsWith("config:")));
        })
        .catch(() => undefined);
    }, 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [d, entry, others, defaults]);

  const set = (patch: Partial<ProviderDraft>) => setDraft((s) => ({ ...s, ...patch }));
  const idOk = /^[a-z0-9-]{1,32}$/.test(draft.id.trim());
  const usable = Object.values(draft.models).some((m) => m.trim());
  const chosen = !isNew || preset !== "";
  const fixed = isNew && preset !== "" && preset !== "other" ? PRESETS.find((x) => x.key === preset) : undefined;
  const canSave = chosen && idOk && usable && draft.endpoint.trim().length > 0 && problems.length === 0;

  // 一覧を取れるか。Azure は一覧の API が無い／公式以外の接続先は鍵を送れない（main が決める）ので手入力。
  const listable = isNew
    ? (preset === "openai" || preset === "gemini" || preset === "anthropic") && !endpointCustom
    : hasApiKey === true && draft.kind !== "azure-openai" && draft.pathStyle !== "azure-deployment";
  /** 直近に一覧を取った鍵（新規のみ）。同じ鍵で何度も取らない。 */
  const [fetchedKey, setFetchedKey] = useState<string | null>(null);
  const fetchModels = async () => {
    if (!d?.aiListModels) return;
    const key = apiKey.trim();
    if (isNew) setFetchedKey(key);
    setListState("loading");
    try {
      const r = await d.aiListModels(isNew ? { kind: draft.kind, endpoint: draft.endpoint, apiKey: key } : { providerId: draft.id });
      if (r.ok) {
        setModelOptions(r.models);
        setListState("idle");
      } else {
        setModelOptions([]);
        setListState({ error: t(`settings.ai.test.verdict.${r.verdict}`) });
      }
    } catch (e) {
      setListState({ error: String(e) });
    }
  };
  // 編集: 開いたときに自動で取る（保存済みの鍵がある場合だけ）。
  useEffect(() => {
    if (!isNew && listable) void fetchModels();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // 新規: 鍵の欄から離れたときに取る。**入力の途中では送らない**（途中までの鍵を提供元へ送らない）。
  const onKeyBlur = () => {
    const key = apiKey.trim();
    if (isNew && listable && key && key !== fetchedKey && listState !== "loading") void fetchModels();
  };

  const choose = (key: PresetKey | "") => {
    setPreset(key);
    setModelOptions([]);
    setListState("idle");
    setFetchedKey(null);
    setEndpointCustom(false);
    if (key) setDraft(presetDraft(key, others.map((x) => x.id), capabilities));
  };

  return (
    <div style={form} data-testid="ai-provider-form">
      {isNew ? (
        <Field label={t("settings.ai.provider.preset")}>
          <select style={{ ...input, maxWidth: 360 }} value={preset}
                  onChange={(e) => choose(e.target.value as PresetKey | "")} data-testid="ai-provider-preset">
            <option value="">{t("settings.ai.provider.preset.choose")}</option>
            {PRESETS.map((x) => (
              <option key={x.key} value={x.key}>{x.key === "other" ? t("settings.ai.provider.preset.other") : x.label}</option>
            ))}
          </select>
        </Field>
      ) : null}
      {!chosen ? <p style={helpBlock}>{t("settings.ai.provider.preset.help")}</p> : null}
      {chosen ? (<>
      <Field label={t("settings.ai.provider.id")}>
        {isNew && !fixed ? (
          <input
            style={input}
            value={draft.id}
            onChange={(e) => set({ id: e.target.value })}
            placeholder="grok"
            spellCheck={false}
            data-testid="ai-provider-field-id"
          />
        ) : (
          <>
            <span style={mono} data-testid="ai-provider-field-id">{draft.id}</span>
            {fixed ? null : (<>
            {/* 🔴 id を変えられるようにしない。鍵の名前に入っているので、変えると鍵が
                消えたように見える（削除して作り直す＝鍵も入れ直す、が正しい）。 */}
            <span style={helpInline}>{t("settings.ai.provider.id.immutable")}</span>
            </>)}
          </>
        )}
      </Field>
      {isNew && draft.id && !idOk ? <p style={err}>{t("settings.ai.problem.invalid-id")}</p> : null}

      <Field label={t("settings.ai.provider.label")}>
        <input style={input} value={draft.label} onChange={(e) => set({ label: e.target.value })}
               placeholder={draft.id || "xAI Grok"} data-testid="ai-provider-field-label" />
      </Field>

      {fixed ? null : <Field label={t("settings.ai.provider.kind")}>
        <select style={{ ...input, maxWidth: 200 }} value={draft.kind}
                onChange={(e) => set({ kind: e.target.value })} data-testid="ai-provider-field-kind">
          <option value="openai">{t("settings.ai.provider.kind.openai")}</option>
          <option value="gemini">{t("settings.ai.provider.kind.gemini")}</option>
          <option value="azure-openai">{t("settings.ai.provider.kind.azure")}</option>
          <option value="anthropic">{t("settings.ai.provider.kind.anthropic")}</option>
        </select>
      </Field>}

      <Field label={t("settings.ai.provider.endpoint")}>
        {fixed && fixed.endpoint && !endpointCustom ? (
          <select style={{ ...input, maxWidth: 360 }} value={fixed.endpoint} data-testid="ai-provider-field-endpoint-select"
                  onChange={(e) => { if (e.target.value === "__custom__") { setEndpointCustom(true); setModelOptions([]); setListState("idle"); } }}>
            <option value={fixed.endpoint}>{fixed.endpoint}</option>
            <option value="__custom__">{t("settings.ai.provider.endpoint.custom")}</option>
          </select>
        ) : (
          <input style={input} value={draft.endpoint} onChange={(e) => set({ endpoint: e.target.value })}
                 placeholder={preset === "azure" ? "https://<resource>.openai.azure.com" : "https://api.x.ai"}
                 spellCheck={false} data-testid="ai-provider-field-endpoint" />
        )}
      </Field>
      <p style={helpBlock}>{t("settings.ai.provider.endpoint.help")}</p>

      {fixed ? null : (
        <>
          <Field label={t("settings.ai.provider.keyless")}>
            <input type="checkbox" checked={draft.authNone} onChange={(e) => { set({ authNone: e.target.checked, ...(e.target.checked ? { authHeader: "", authPrefix: "" } : {}) }); setApiKey(""); }}
                   data-testid="ai-provider-field-keyless" />
          </Field>
          <p style={helpBlock}>{t("settings.ai.provider.keyless.help")}</p>
        </>
      )}

      {isNew ? (
        <>
          <Field label={t("settings.ai.key")}>
            <input type="password" style={input} value={apiKey} onChange={(e) => setApiKey(e.target.value)} onBlur={onKeyBlur}
                   disabled={draft.authNone} placeholder={draft.authNone ? t("settings.ai.provider.keyless.unused") : ""}
                   spellCheck={false} autoComplete="off" data-testid="ai-provider-field-apikey" />
          </Field>
          <p style={helpBlock}>{t("settings.ai.provider.key.help")}</p>
        </>
      ) : null}

      {capabilities.map((cap) => (
        <Field key={cap} label={t(`settings.ai.cap.${cap}`)}>
          <input
            style={input}
            list={`ai-model-options-${cap}`}
            value={UNSUPPORTED_BY_KIND[draft.kind]?.includes(cap) ? "" : draft.models[cap] ?? ""}
            disabled={UNSUPPORTED_BY_KIND[draft.kind]?.includes(cap)}
            onChange={(e) => set({ models: { ...draft.models, [cap]: e.target.value } })}
            placeholder={UNSUPPORTED_BY_KIND[draft.kind]?.includes(cap) ? t("settings.ai.provider.models.anthropicUnsupported") : t("settings.ai.provider.models.unused")}
            spellCheck={false}
            data-testid={`ai-provider-field-model-${cap}`}
          />
        </Field>
      ))}
      {capabilities.map((cap) => (
        <datalist key={cap} id={`ai-model-options-${cap}`}>
          {modelCandidates(modelOptions, cap).map((m) => <option key={m} value={m} />)}
        </datalist>
      ))}
      <div style={{ display: "flex", alignItems: "flex-start", gap: 8, margin: "2px 0 4px 148px", flexWrap: "wrap", minHeight: 30 }}>
        {listState === "loading" ? (
          <span style={helpInline} data-testid="ai-provider-models-loading">{t("settings.ai.models.fetching")}</span>
        ) : listState !== "idle" ? (
          <>
            <span style={{ ...helpInline, color: "#b00020" }} data-testid="ai-provider-models-error">{listState.error}</span>
            <button style={smallLink} disabled={busy} onClick={() => void fetchModels()} data-testid="ai-provider-models-retry">
              {t("settings.ai.models.retry")}
            </button>
          </>
        ) : modelOptions.length > 0 ? (
          <span style={helpInline} data-testid="ai-provider-models-count">{t("settings.ai.models.count", { n: modelOptions.length })}</span>
        ) : !listable || isNew ? (
          <span style={helpInline} data-testid="ai-provider-models-hint">{t(isNew && listable ? "settings.ai.models.hint.key" : isNew ? "settings.ai.models.hint.new" : "settings.ai.models.hint.edit")}</span>
        ) : null}
      </div>
      {modelOptions.length > 0 && Object.values(draft.models).some((m) => m.trim() && !modelOptions.includes(m.trim())) ? (
        <p style={{ ...helpBlock, color: "#8a4b00" }} data-testid="ai-provider-models-notinlist">{t("settings.ai.models.notInList")}</p>
      ) : null}
      <p style={helpBlock}>{t("settings.ai.provider.models.help")}</p>
      <p style={helpBlock}>{t("settings.ai.models.noCapability")}</p>

      <details style={{ margin: "6px 0" }}>
        <summary style={{ fontSize: 12, cursor: "pointer" }} data-testid="ai-provider-advanced">
          {t("settings.ai.provider.advanced")}
        </summary>
        <div style={{ paddingTop: 6 }}>
          <Field label={t("settings.ai.provider.auth.header")}>
            <input style={input} value={draft.authHeader} onChange={(e) => set({ authHeader: e.target.value })}
                   placeholder={hint.auth} spellCheck={false} data-testid="ai-provider-field-auth-header" />
          </Field>
          <Field label={t("settings.ai.provider.auth.prefix")}>
            <input style={input} value={draft.authPrefix} onChange={(e) => set({ authPrefix: e.target.value })}
                   placeholder={hint.prefix || t("settings.ai.provider.auth.noPrefix")}
                   spellCheck={false} data-testid="ai-provider-field-auth-prefix" />
          </Field>
          <Field label={t("settings.ai.provider.pathStyle")}>
            <select style={{ ...input, maxWidth: 240 }} value={draft.pathStyle}
                    onChange={(e) => set({ pathStyle: e.target.value })} data-testid="ai-provider-field-pathstyle">
              <option value="">{t("settings.ai.provider.pathStyle.default")}</option>
              <option value="openai">{t("settings.ai.provider.pathStyle.openai")}</option>
              <option value="azure-deployment">{t("settings.ai.provider.pathStyle.azure")}</option>
            </select>
          </Field>
          <Field label={t("settings.ai.provider.apiVersion")}>
            <input style={input} value={draft.apiVersion} onChange={(e) => set({ apiVersion: e.target.value })}
                   placeholder={hint.apiVersion || t("settings.ai.provider.apiVersion.unused")}
                   spellCheck={false} data-testid="ai-provider-field-apiversion" />
          </Field>
          {draft.kind === "gemini" ? (
            <Field label={t("settings.ai.provider.thinkingLevel")}>
              <select style={{ ...input, maxWidth: 240 }} value={draft.thinkingLevel}
                      onChange={(e) => set({ thinkingLevel: e.target.value })} data-testid="ai-provider-field-thinkinglevel">
                <option value="">{t("settings.ai.provider.thinkingLevel.default")}</option>
                {["minimal", "low", "medium", "high"].map((lv) => <option key={lv} value={lv}>{lv}</option>)}
              </select>
              <span style={{ fontSize: 11, opacity: 0.75 }}>{t("settings.ai.provider.thinkingLevel.help")}</span>
            </Field>
          ) : null}
          {capabilities.map((cap) => (
            <Field key={cap} label={t("settings.ai.provider.path", { cap: t(`settings.ai.cap.${cap}`) })}>
              <input
                style={input}
                value={draft.paths[cap] ?? ""}
                onChange={(e) => set({ paths: { ...draft.paths, [cap]: e.target.value } })}
                placeholder={hint.path[cap] ?? ""}
                spellCheck={false}
                data-testid={`ai-provider-field-path-${cap}`}
              />
            </Field>
          ))}
          <p style={helpBlock}>{t("settings.ai.provider.advanced.help")}</p>
        </div>
      </details>

      {problems.length > 0 ? (
        <ul style={errList} data-testid="ai-provider-form-error">
          {problems.map((p) => (
            <li key={p}>{describeProblem(p, t)}</li>
          ))}
        </ul>
      ) : null}

      <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
        <button style={primary} disabled={busy || !canSave} onClick={() => onSave(entry, apiKey.trim() || undefined)} data-testid="ai-provider-form-save">
          {t("common.save")}
        </button>
        <button style={btn} disabled={busy} onClick={onCancel} data-testid="ai-provider-form-cancel">
          {t("common.cancel")}
        </button>
      </div>
      </>) : (
        <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
          <button style={btn} disabled={busy} onClick={onCancel} data-testid="ai-provider-form-cancel">
            {t("common.cancel")}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * `provider:<id>:<code>` を人の言葉にする。
 *
 * <p>🔑 コードは main が返す機械可読な値。**訳が無いものは生のまま出す**——
 * 新しい検査を足したときに「何も出ない」より「読めないが手がかりはある」ほうがよい。
 */
export function describeProblem(problem: string, t: (k: string, v?: Record<string, string | number>) => string): string {
  const body = problem.replace(/^provider:[^:]*:/, "").replace(/^config:/, "");
  const code = body.split(":")[0];
  const arg = body.slice(code.length + 1);
  const key = `settings.ai.problem.${code}`;
  const translated = t(key, { arg });
  return translated === key ? problem : translated;
}

function Field({ label: text, children }: { label: string; children: React.ReactNode }) {
  return (
    <div style={row}>
      <span style={label}>{text}</span>
      {children}
    </div>
  );
}

const form: React.CSSProperties = {
  border: "1px solid #b7c7d8",
  borderRadius: 4,
  padding: "8px 10px",
  margin: "6px 0",
  background: "#f4f8fc",
};
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, margin: "3px 0", flexWrap: "wrap" };
const label: React.CSSProperties = { width: 140, fontSize: 12, color: "#42505f" };
const input: React.CSSProperties = {
  flex: "1 1 220px", minWidth: 160, maxWidth: 420, padding: "3px 6px",
  border: "1px solid #cdd5de", borderRadius: 3, fontSize: 12,
};
const mono: React.CSSProperties = { fontFamily: "monospace", fontSize: 11, color: "#42505f" };
const helpInline: React.CSSProperties = { fontSize: 11, color: "#6b7785" };
const helpBlock: React.CSSProperties = { fontSize: 11, color: "#6b7785", margin: "2px 0 8px 148px" };
const err: React.CSSProperties = { fontSize: 11, color: "#b00020", margin: "0 0 4px 148px" };
const errList: React.CSSProperties = { fontSize: 11, color: "#b00020", margin: "6px 0 0 148px", paddingLeft: 16 };
const smallLink: React.CSSProperties = {
  padding: 0, border: "none", background: "none", color: "#0b5cad", fontSize: 11, cursor: "pointer", textDecoration: "underline",
};
const btn: React.CSSProperties = {
  padding: "3px 10px", border: "1px solid #cdd5de", borderRadius: 3, background: "#fff", fontSize: 12, cursor: "pointer",
};
const primary: React.CSSProperties = { ...btn, background: "#0b5cad", color: "#fff", borderColor: "#0b5cad" };
