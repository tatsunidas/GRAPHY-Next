/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 環境設定 ＞ 自動化（レシピ）。「PACS から自局へ取り寄せ → 登録済みの別の宛先へ送る」を、レシピとして作って繰り返し使う。
 * 実行は［実行］で、まず照会だけで検査の一覧を出し、確かめてから始める。取り寄せ・送信は backend（standalone のみ）。
 * 外部 AI クライアントからは、レシピの一覧の取得と起動だけができる（作成・変更はこの画面だけ）。
 */
import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { fetchRemoteAes, type RemoteAe } from "../api";
import { formatDicomDate, useDateFormat } from "../i18n/dateFormat";
import { useI18n } from "../i18n/i18n";
import { cancelRecipeRun, fetchRecipeRun, fetchRecipes, previewRecipe, runRecipe, saveRecipes } from "./recipeApi";
import {
  DATE_KINDS,
  MAX_DAYS,
  MAX_NAME,
  MODALITIES,
  MAX_STUDIES,
  canSaveRecipe,
  dateRangeKey,
  emptyRecipe,
  errorCodeOf,
  errorKey,
  isTerminal,
  needsSkipAck,
  normalizeRecipe,
  previewUids,
  progressPercent,
  recipeErrors,
  stateColor,
  stateKey,
  type DateKind,
  type Recipe,
  type RecipePreview,
  type RunStatus,
} from "./recipeView";

const POLL_MS = 1500;

export function RecipePanel() {
  const { t } = useI18n();
  useDateFormat(); // 書式の設定が変わったら再描画する
  const [list, setList] = useState<Recipe[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [aes, setAes] = useState<RemoteAe[]>([]);
  const [draft, setDraft] = useState<Recipe | null>(null);
  const [ack, setAck] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ text: string; error: boolean } | null>(null);
  const [target, setTarget] = useState<Recipe | null>(null);
  const [preview, setPreview] = useState<RecipePreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<RunStatus | null>(null);
  const alive = useRef(true);
  const runId = run && !isTerminal(run.state) ? run.runId : null;

  useEffect(() => {
    alive.current = true;
    fetchRecipes()
      .then((l) => alive.current && setList(l))
      .catch(() => alive.current && setUnavailable(true)); // web モード（404）または backend に届かない
    fetchRemoteAes()
      .then((a) => alive.current && setAes(a))
      .catch(() => undefined);
    return () => {
      alive.current = false;
    };
  }, []);

  const poll = useCallback(async (id: string) => {
    try {
      const s = await fetchRecipeRun(id);
      if (alive.current) setRun(s);
    } catch {
      /* 一時的な失敗は次の周期で取り直す */
    }
  }, []);
  useEffect(() => {
    if (!runId) return;
    const h = setInterval(() => void poll(runId), POLL_MS);
    return () => clearInterval(h);
  }, [runId, poll]);

  if (unavailable) return <p style={muted}>{t("recipe.unavailable")}</p>;
  if (!list) return <p style={muted}>…</p>;

  const say = (text: string, error = false) => setMsg({ text, error });
  const aeLabel = (a: RemoteAe) => `${a.aeTitle} (${a.host}:${a.port})`;
  const editing = draft ? list.find((r) => r.id === draft.id && draft.id !== "") : undefined;

  const startEdit = (r: Recipe) => {
    setDraft({ ...r, dateRange: { ...r.dateRange } });
    setAck(false);
    setMsg(null);
  };

  const persist = async (next: Recipe[], okText: string) => {
    setSaving(true);
    setMsg(null);
    try {
      setList(await saveRecipes(next));
      say(okText);
      return true;
    } catch (e) {
      const code = errorCodeOf(e);
      say(t("recipe.saveFail", { error: code ?? (e instanceof Error ? e.message : String(e)) }), true);
      return false;
    } finally {
      setSaving(false);
    }
  };

  const save = async () => {
    if (!draft) return;
    const r = normalizeRecipe(draft);
    const next = draft.id ? list.map((x) => (x.id === draft.id ? r : x)) : [...list, r];
    if (await persist(next, t("recipe.saved"))) setDraft(null);
  };

  const remove = async (id: string) => {
    setConfirmDelete(null);
    await persist(list.filter((r) => r.id !== id), t("recipe.deleted"));
  };

  const openPreview = async (r: Recipe) => {
    setTarget(r);
    setPreview(null);
    setRun(null);
    setMsg(null);
    setBusy(true);
    try {
      const p = await previewRecipe(r.id);
      if (alive.current) setPreview(p);
    } catch (e) {
      say(t(errorKey(errorCodeOf(e))), true);
      setTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (!target || !preview) return;
    setBusy(true);
    setMsg(null);
    try {
      setRun(await runRecipe(target.id, previewUids(preview)));
      setPreview(null);
    } catch (e) {
      say(t(errorKey(errorCodeOf(e))), true);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!run) return;
    try {
      setRun(await cancelRecipeRun(run.runId));
    } catch (e) {
      say(t(errorKey(errorCodeOf(e))), true);
    }
  };

  const errs = draft ? recipeErrors(draft, list) : [];
  const setDate = (kind: DateKind) =>
    draft && setDraft({ ...draft, dateRange: kind === "pastDays" ? { kind, days: draft.dateRange.days ?? 7 } : { kind } });
  const summary = (r: Recipe) =>
    t("recipe.summary", {
      source: r.sourceAet,
      dest: r.destAet,
      modality: r.modality ?? t("recipe.modality.any"),
      date: r.dateRange.kind === "pastDays" ? t("recipe.date.pastDaysN", { n: String(r.dateRange.days ?? "") }) : t(dateRangeKey(r.dateRange.kind)),
    });
  const aeSelect = (testid: string, value: string, other: string, onChange: (v: string) => void) => {
    const known = value === "" || aes.some((a) => a.aeTitle === value);
    return (
      <select data-testid={testid} style={input} value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{t("recipe.choose")}</option>
        {!known && <option value={value}>{value}</option>}
        {aes.map((a) => (
          <option key={a.aeTitle} value={a.aeTitle} disabled={a.aeTitle === other}>
            {aeLabel(a)}
          </option>
        ))}
      </select>
    );
  };

  return (
    <div data-testid="recipe-panel">
      <p style={note}>{t("recipe.intro")}</p>

      {list.length === 0 && !draft && (
        <p style={muted} data-testid="recipe-empty">
          {t("recipe.empty")}
        </p>
      )}
      {list.map((r) => (
        <div key={r.id} data-testid={`recipe-row-${r.id}`} style={card}>
          <div style={{ fontWeight: 600, fontSize: 13.5 }}>{r.name}</div>
          <div style={{ fontSize: 12, color: "#556" }}>{summary(r)}</div>
          {r.skipMcpConfirm && (
            <div style={{ fontSize: 12, color: "#8a5a00" }} data-testid={`recipe-skip-flag-${r.id}`}>
              {t("recipe.skipFlag")}
            </div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 6, flexWrap: "wrap" }}>
            <button data-testid={`recipe-run-${r.id}`} style={btn} disabled={busy || !!runId} onClick={() => void openPreview(r)}>
              {t("recipe.run")}
            </button>
            <button data-testid={`recipe-edit-${r.id}`} style={btn} disabled={!!draft} onClick={() => startEdit(r)}>
              {t("recipe.edit")}
            </button>
            {confirmDelete === r.id ? (
              <span style={{ fontSize: 12.5 }}>
                {t("recipe.delete.ask", { name: r.name })}{" "}
                <button data-testid={`recipe-delete-ok-${r.id}`} style={btn} onClick={() => void remove(r.id)}>
                  {t("recipe.delete.ok")}
                </button>{" "}
                <button style={btn} onClick={() => setConfirmDelete(null)}>
                  {t("common.cancel")}
                </button>
              </span>
            ) : (
              <button data-testid={`recipe-delete-${r.id}`} style={btn} disabled={!!draft || !!runId} onClick={() => setConfirmDelete(r.id)}>
                {t("recipe.delete")}
              </button>
            )}
          </div>
        </div>
      ))}

      {!draft && (
        <button data-testid="recipe-add" style={{ ...btn, marginTop: 8 }} onClick={() => startEdit(emptyRecipe())}>
          {t("recipe.add")}
        </button>
      )}

      {draft && (
        <div data-testid="recipe-form" style={{ ...card, background: "#f8fafc" }}>
          <div style={fieldRow}>
            <span style={lbl}>{t("recipe.f.name")}</span>
            <input data-testid="recipe-name" style={{ ...input, width: 260 }} maxLength={MAX_NAME} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>
          <div style={fieldRow}>
            <span style={lbl}>{t("recipe.f.source")}</span>
            {aeSelect("recipe-source", draft.sourceAet, draft.destAet, (v) => setDraft({ ...draft, sourceAet: v }))}
          </div>
          <div style={fieldRow}>
            <span style={lbl}>{t("recipe.f.dest")}</span>
            {aeSelect("recipe-dest", draft.destAet, draft.sourceAet, (v) => setDraft({ ...draft, destAet: v }))}
          </div>
          {aes.length === 0 && <p style={muted}>{t("recipe.noAe")}</p>}
          <div style={fieldRow}>
            <span style={lbl}>{t("recipe.f.modality")}</span>
            <select data-testid="recipe-modality" style={input} value={draft.modality ?? ""} onChange={(e) => setDraft({ ...draft, modality: e.target.value || null })}>
              <option value="">{t("recipe.modality.any")}</option>
              {MODALITIES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div style={fieldRow}>
            <span style={lbl}>{t("recipe.f.date")}</span>
            <select data-testid="recipe-date" style={input} value={draft.dateRange.kind} onChange={(e) => setDate(e.target.value as DateKind)}>
              {DATE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(dateRangeKey(k))}
                </option>
              ))}
            </select>
            {draft.dateRange.kind === "pastDays" && (
              <>
                <input
                  data-testid="recipe-days"
                  type="number"
                  min={1}
                  max={MAX_DAYS}
                  style={{ ...input, width: 70 }}
                  value={draft.dateRange.days ?? ""}
                  onChange={(e) => setDraft({ ...draft, dateRange: { kind: "pastDays", days: e.target.value === "" ? undefined : Number(e.target.value) } })}
                />
                <span style={{ fontSize: 12.5 }}>{t("recipe.f.daysUnit", { max: String(MAX_DAYS) })}</span>
              </>
            )}
          </div>
          <p style={muted}>{t("recipe.limitNote", { n: String(MAX_STUDIES) })}</p>

          <div style={{ marginTop: 10 }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
              <input data-testid="recipe-skip" type="checkbox" checked={draft.skipMcpConfirm} onChange={(e) => { setDraft({ ...draft, skipMcpConfirm: e.target.checked }); setAck(false); }} />
              {t("recipe.f.skip")}
            </label>
            {needsSkipAck(editing, draft) && (
              <div style={warnBox} data-testid="recipe-skip-warn">
                <div>{t("recipe.skip.text")}</div>
                <label style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, marginTop: 6, cursor: "pointer" }}>
                  <input data-testid="recipe-skip-ack" type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                  {t("recipe.skip.ack")}
                </label>
              </div>
            )}
          </div>

          {errs.length > 0 && (
            <ul data-testid="recipe-errors" style={{ fontSize: 12, color: "#b00020", margin: "8px 0 0", paddingLeft: 18 }}>
              {errs.map((c) => (
                <li key={c}>{t(`recipe.formErr.${c}`)}</li>
              ))}
            </ul>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
            <button data-testid="recipe-save" style={primary(!canSaveRecipe(draft, list, editing, ack) || saving)} disabled={!canSaveRecipe(draft, list, editing, ack) || saving} onClick={() => void save()}>
              {saving ? t("common.saving") : t("common.save")}
            </button>
            <button data-testid="recipe-form-cancel" style={btn} onClick={() => setDraft(null)}>
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}

      {target && busy && !preview && !run && <p style={muted}>{t("recipe.previewing")}</p>}
      {target && preview && (
        <div data-testid="recipe-preview" style={{ ...card, borderColor: "#ecd9a6" }}>
          <div style={{ fontWeight: 600, fontSize: 13.5 }}>{t("recipe.preview.title", { name: target.name })}</div>
          <p style={{ fontSize: 12.5, margin: "4px 0" }}>{t("recipe.preview.route", { source: target.sourceAet, dest: target.destAet })}</p>
          <p style={{ fontSize: 12.5, margin: "4px 0", color: "#8a5a00" }}>{t("recipe.preview.warn")}</p>
          <table style={{ borderCollapse: "collapse", fontSize: 12.5, width: "100%" }}>
            <thead>
              <tr>
                {["patient", "date", "modality", "images"].map((c) => (
                  <th key={c} style={th}>
                    {t(`recipe.preview.col.${c}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.studies.map((s) => (
                <tr key={s.studyUid} data-testid="recipe-preview-row">
                  <td style={td}>{`${s.patientName} (${s.patientId})`}</td>
                  <td style={td}>{formatDicomDate(s.studyDate)}</td>
                  <td style={td}>{s.modalities.join(", ")}</td>
                  <td style={td}>{s.instances ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p style={{ fontSize: 12.5 }} data-testid="recipe-preview-total">
            {t("recipe.preview.total", { n: String(preview.total) })}
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button data-testid="recipe-preview-start" style={primary(busy)} disabled={busy} onClick={() => void start()}>
              {t("recipe.preview.start")}
            </button>
            <button data-testid="recipe-preview-close" style={btn} onClick={() => { setTarget(null); setPreview(null); }}>
              {t("recipe.preview.close")}
            </button>
          </div>
        </div>
      )}

      {run && (
        <div data-testid="recipe-run-status" data-state={run.state} style={card}>
          <div style={{ fontSize: 13, fontWeight: 600, color: stateColor(run.state) }}>{t(stateKey(run.state))}</div>
          <progress value={progressPercent(run)} max={100} style={{ width: "100%" }} data-testid="recipe-progress" />
          <div style={{ fontSize: 12.5 }}>
            {t("recipe.run.counts", { total: String(run.total), retrieved: String(run.retrieved), sent: String(run.sent), failed: String(run.failed) })}
          </div>
          {run.error && (
            <div style={{ fontSize: 12.5, color: "#b00020" }} data-testid="recipe-run-error">
              {t(errorKey(run.error))}
            </div>
          )}
          {!isTerminal(run.state) && (
            <button data-testid="recipe-cancel" style={{ ...btn, marginTop: 6 }} onClick={() => void cancel()}>
              {t("recipe.cancel")}
            </button>
          )}
        </div>
      )}

      {msg && (
        <p data-testid="recipe-msg" style={{ fontSize: 12.5, color: msg.error ? "#b00020" : "#2e5d27" }}>
          {msg.text}
        </p>
      )}
    </div>
  );
}

const note: CSSProperties = { fontSize: 13, color: "#445", margin: "0 0 10px" };
const muted: CSSProperties = { color: "#889", fontSize: 12, margin: "4px 0" };
const card: CSSProperties = { border: "1px solid #dde3ea", borderRadius: 8, padding: "10px 12px", margin: "8px 0" };
const fieldRow: CSSProperties = { display: "flex", alignItems: "center", gap: 8, margin: "6px 0", flexWrap: "wrap" };
const lbl: CSSProperties = { width: 130, fontSize: 12.5, color: "#33404d" };
const input: CSSProperties = { padding: "4px 8px", border: "1px solid #cdd5de", borderRadius: 5, fontSize: 13 };
const btn: CSSProperties = { padding: "5px 14px", border: "1px solid #cdd5de", borderRadius: 6, background: "#fff", fontSize: 13, cursor: "pointer" };
const primary = (off: boolean): CSSProperties => ({ padding: "6px 16px", border: "none", borderRadius: 6, color: "#fff", fontSize: 13, background: off ? "#9fb6cf" : "#0b5cad", cursor: off ? "default" : "pointer" });
const warnBox: CSSProperties = { marginTop: 8, padding: "8px 10px", background: "#fff6e0", border: "1px solid #ecd9a6", borderRadius: 6, fontSize: 12.5, color: "#5c4300" };
const th: CSSProperties = { textAlign: "left", borderBottom: "1px solid #dde3ea", padding: "3px 6px", color: "#556" };
const td: CSSProperties = { padding: "3px 6px", borderBottom: "1px solid #f0f2f5" };
