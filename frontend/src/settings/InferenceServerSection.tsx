/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 院内の推論サーバーの登録（環境設定 ＞ 計算機）。追加・変更の確認は main が出す。トークンは OS の暗号化で預ける。
import { useCallback, useEffect, useState } from "react";
import { desktop, type InferenceServerInput, type InferenceServersConfig, type InferenceTestResult } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";

const EMPTY: InferenceServerInput = { id: "", label: "", kind: "nninteractive", url: "" };

export function InferenceServerSection() {
  const { t } = useI18n();
  const d = desktop();
  const [config, setConfig] = useState<InferenceServersConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [tests, setTests] = useState<Record<string, InferenceTestResult | "running">>({});
  const [editing, setEditing] = useState<{ draft: InferenceServerInput; isNew: boolean; problems: string[] } | null>(null);

  const refresh = useCallback(async () => {
    if (!d?.inferenceServersGet) return;
    try {
      setConfig(await d.inferenceServersGet());
    } catch (e) {
      setError(t("common.fetchError", { error: String(e) }));
    }
  }, [d, t]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!d?.inferenceServersGet || !d.inferenceServersSet || !d.secretSet) return null;

  const describe = (p: string) => {
    const i = p.indexOf(":");
    const reason = i < 0 ? p : p.slice(i + 1);
    const own = t(`inference.settings.err.${reason}`);
    const shared = t(`settings.compute.err.${reason}`);
    const msg = own !== `inference.settings.err.${reason}` ? own : shared !== `settings.compute.err.${reason}` ? shared : reason;
    return i < 0 ? msg : `${p.slice(0, i)}: ${msg}`;
  };

  const asInput = (s: InferenceServerInput): InferenceServerInput => ({ id: s.id, label: s.label, kind: s.kind, url: s.url });

  const run = async (f: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await f();
      await refresh();
    } catch (e) {
      setError(t("common.fetchError", { error: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const servers = config?.servers ?? [];

  const submit = () =>
    run(async () => {
      if (!editing) return;
      const draft = editing.draft;
      if (editing.isNew && servers.some((s) => s.id === draft.id)) {
        setEditing({ ...editing, problems: [`${draft.id}:duplicate`] });
        return;
      }
      const rest = servers.filter((s) => s.id !== draft.id).map(asInput);
      const r = await d.inferenceServersSet!({ servers: [...rest, draft] });
      if (r.ok) setEditing(null);
      else if (!r.canceled) setEditing({ ...editing, problems: r.problems });
    });

  const remove = (id: string) =>
    run(async () => {
      await d.inferenceServersSet!({ servers: servers.filter((s) => s.id !== id).map(asInput) });
    });

  const test = async (id: string) => {
    setTests((s) => ({ ...s, [id]: "running" }));
    try {
      const r = await d.inferenceTest!(id);
      setTests((s) => ({ ...s, [id]: r }));
    } catch (e) {
      setTests((s) => ({ ...s, [id]: { ok: false, state: "unreachable", error: String(e) } }));
    }
  };

  return (
    <section style={{ marginTop: 18 }} data-testid="inference-section">
      <h3 style={{ fontSize: 13, margin: "0 0 4px", color: "#334" }}>{t("inference.settings.title")}</h3>
      <p style={help}>{t("inference.settings.intro")}</p>
      {!config ? <p style={notice}>{t("app.connecting")}</p> : null}
      {config && config.problems.length > 0 ? (
        <ul style={problems}>{config.problems.map((p) => <li key={p}>{describe(p)}</li>)}</ul>
      ) : null}
      {config && servers.length === 0 ? <p style={notice}>{t("inference.settings.none")}</p> : null}
      {servers.map((s) => {
        const r = tests[s.id];
        return (
          <div key={s.id} style={box} data-testid={`inference-server-${s.id}`}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <b style={{ fontSize: 12 }}>{s.label}</b>
              <span style={mono}>{s.url}</span>
              <span style={{ fontSize: 11, color: "#6b7785" }}>{t(`inference.settings.kind.${s.kind}`)}</span>
              {s.plaintext ? (
                <span style={warnBadge} title={t("settings.compute.plaintext.help")}>{t("settings.ai.plaintext")}</span>
              ) : null}
              <span style={{ flex: 1 }} />
              <button style={btn} disabled={busy} onClick={() => setEditing({ draft: asInput(s), isNew: false, problems: [] })}>
                {t("settings.ai.provider.edit")}
              </button>
              <button style={{ ...btn, color: "#b00020" }} disabled={busy} title={t("common.delete")} onClick={() => void remove(s.id)}>
                ✕
              </button>
            </div>
            <div style={row}>
              <span style={label}>{t("settings.compute.token")}</span>
              <span style={{ fontSize: 11, color: s.hasToken ? "#1b7a3a" : "#6b7785" }}>
                {s.hasToken ? t("settings.compute.token.set") : t("settings.compute.token.unset")}
              </span>
              <input
                type="password"
                autoComplete="off"
                style={{ ...input, maxWidth: 240 }}
                value={tokens[s.id] ?? ""}
                onChange={(e) => setTokens((v) => ({ ...v, [s.id]: e.target.value }))}
                data-testid={`inference-token-${s.id}`}
              />
              <button
                style={btn}
                disabled={busy || !(tokens[s.id] ?? "").trim()}
                onClick={() =>
                  void run(async () => {
                    const saved = await d.secretSet!(s.secretKey, tokens[s.id].trim());
                    if (!saved.ok) throw new Error(saved.reason ?? "secret");
                    setTokens((v) => ({ ...v, [s.id]: "" }));
                  })
                }
              >
                {t("common.save")}
              </button>
              {s.hasToken ? (
                <button style={btn} disabled={busy} onClick={() => void run(async () => void (await d.secretClear?.(s.secretKey)))}>
                  {t("settings.compute.token.clear")}
                </button>
              ) : null}
            </div>
            <div style={row}>
              <button style={btn} disabled={busy || r === "running"} onClick={() => void test(s.id)} data-testid={`inference-test-${s.id}`}>
                {r === "running" ? t("settings.compute.test.running") : t("settings.compute.test")}
              </button>
              <span style={{ fontSize: 11, color: "#6b7785" }}>{t("inference.settings.test.help")}</span>
            </div>
            {r && r !== "running" ? <TestResult r={r} /> : null}
          </div>
        );
      })}

      {editing ? (
        <div style={box} data-testid="inference-form">
          {(["id", "label", "url"] as const).map((k) => (
            <div key={k} style={row}>
              <span style={label}>{t(`settings.compute.field.${k}`)}</span>
              <input
                style={{ ...input, maxWidth: k === "url" ? 360 : 220 }}
                value={editing.draft[k]}
                disabled={k === "id" && !editing.isNew}
                placeholder={k === "id" ? "lab-gpu" : k === "url" ? "http://192.168.1.20:8000/" : ""}
                onChange={(e) =>
                  setEditing({ ...editing, draft: { ...editing.draft, [k]: k === "label" ? e.target.value : e.target.value.trim() } })
                }
                data-testid={`inference-field-${k}`}
              />
            </div>
          ))}
          <div style={row}>
            <span style={label}>{t("inference.settings.kind")}</span>
            <select
              style={{ fontSize: 12 }}
              value={editing.draft.kind}
              onChange={(e) =>
                setEditing({ ...editing, draft: { ...editing.draft, kind: e.target.value as InferenceServerInput["kind"] } })
              }
              data-testid="inference-field-kind"
            >
              <option value="nninteractive">{t("inference.settings.kind.nninteractive")}</option>
              <option value="monailabel">{t("inference.settings.kind.monailabel")}</option>
            </select>
          </div>
          {editing.problems.length > 0 ? (
            <ul style={problems}>{editing.problems.map((p) => <li key={p}>{describe(p)}</li>)}</ul>
          ) : null}
          <div style={{ display: "flex", gap: 8 }}>
            <button style={btn} disabled={busy} onClick={() => void submit()} data-testid="inference-form-save">{t("common.save")}</button>
            <button style={btn} disabled={busy} onClick={() => setEditing(null)}>{t("common.cancel")}</button>
          </div>
        </div>
      ) : (
        <button
          style={{ ...btn, borderStyle: "dashed", color: "#0b5cad", padding: "4px 10px", fontSize: 12 }}
          disabled={busy}
          onClick={() => setEditing({ draft: { ...EMPTY }, isNew: true, problems: [] })}
          data-testid="inference-add"
        >
          {t("inference.settings.add")}
        </button>
      )}
      {error ? <p style={{ fontSize: 12, color: "#b00020" }}>{error}</p> : null}
    </section>
  );
}

function TestResult({ r }: { r: InferenceTestResult }) {
  const { t } = useI18n();
  if (!r.ok) {
    const key = `inference.settings.test.fail.${r.state}`;
    const msg = t(key);
    return (
      <p style={{ fontSize: 12, color: "#b00020", margin: "4px 0" }} data-testid="inference-test-result">
        {msg === key ? t("inference.settings.test.fail.unreachable") : msg}
      </p>
    );
  }
  const gpu = r.gpu
    ? `${r.gpu.name}（${Math.round(r.gpu.memoryTotalMiB / 1024)} GB）`
    : t("inference.status.noInfo");
  return (
    <div style={{ fontSize: 12, color: "#1b7a3a", margin: "4px 0" }} data-testid="inference-test-result">
      <div>{t("inference.settings.test.ok", { ms: r.elapsedMs ?? 0 })}</div>
      <div style={{ color: "#42505f" }}>
        {t("inference.settings.test.detail", {
          models: r.models && r.models.length > 0 ? r.models.join(", ") : t("inference.status.noInfo"),
          gpu,
        })}
      </div>
      {r.license ? <div style={{ color: "#8a4b00" }}>{t("inference.settings.test.license", { license: r.license })}</div> : null}
    </div>
  );
}

const help: React.CSSProperties = { fontSize: 11, color: "#6b7785", margin: "4px 0 8px", lineHeight: 1.6 };
const notice: React.CSSProperties = { fontSize: 12, color: "#6b7785" };
const problems: React.CSSProperties = { fontSize: 12, color: "#8a4b00", margin: "6px 0", paddingLeft: 18 };
const box: React.CSSProperties = { border: "1px solid #dfe6ee", borderRadius: 4, padding: "8px 10px", marginBottom: 10 };
const row: React.CSSProperties = { display: "flex", alignItems: "center", gap: 8, margin: "6px 0", flexWrap: "wrap" };
const label: React.CSSProperties = { width: 110, fontSize: 12, color: "#42505f" };
const input: React.CSSProperties = { flex: 1, padding: "3px 6px", border: "1px solid #cdd5de", borderRadius: 3, fontSize: 12 };
const mono: React.CSSProperties = { fontFamily: "monospace", fontSize: 11, color: "#42505f" };
const btn: React.CSSProperties = {
  padding: "1px 8px", border: "1px solid #cdd5de", borderRadius: 3, background: "#fff", fontSize: 11, cursor: "pointer",
};
const warnBadge: React.CSSProperties = {
  fontSize: 10, padding: "1px 6px", borderRadius: 8, background: "#fdf0e3", border: "1px solid #e0b884", color: "#8a4b00",
};
