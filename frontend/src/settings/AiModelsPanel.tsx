/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * プラグインが申告したモデルの台帳。申告は本体が確かめていない。「確認済み」にできるのは、
 * 利用者が条文を読んで場所を書いた操作だけ。
 */
import { Fragment, useCallback, useEffect, useState } from "react";
import { useI18n } from "../i18n/i18n";
import { formatDateTime, useDateFormat } from "../i18n/dateFormat";
import { fetchOperator, type Operator } from "../operator/operator";
import { OperatorPromptDialog } from "../operator/OperatorPromptDialog";
import { useModalEscape } from "../ui/useModalEscape";
import { fetchLedger, setConfirmation, setConfirmedOnly, type Ledger, type LedgerModel, type ModelStatus } from "../aireview/api";
import * as s from "../aireview/styles";

const rowKey = (m: LedgerModel) => `${m.pluginId}/${m.modelId}/${m.version}`;
const tone = (x: ModelStatus) => (x === "CONFIRMED" ? "ok" : x === "NONCOMMERCIAL" ? "ng" : "plain");

export function AiModelsPanel() {
  const { t } = useI18n();
  useDateFormat();
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirming, setConfirming] = useState<{ model: LedgerModel; operator: Operator } | null>(null);
  const [naming, setNaming] = useState<{ model: LedgerModel; operator: Operator } | null>(null);

  const load = useCallback(() => {
    fetchLedger()
      .then((l) => { setLedger(l); setError(null); })
      .catch((e: unknown) => setError(t("aiModels.loadError", { error: String(e) })));
  }, [t]);
  useEffect(load, [load]);

  const apply = async (run: () => Promise<Ledger>): Promise<boolean> => {
    try {
      setLedger(await run());
      setError(null);
      return true;
    } catch (e) {
      setError(t("aiModels.saveError", { error: String(e) }));
      return false;
    }
  };

  const startConfirm = async (model: LedgerModel) => {
    try {
      const operator = await fetchOperator();
      if (operator.name) setConfirming({ model, operator });
      else setNaming({ model, operator });
    } catch (e) {
      setError(t("aiModels.saveError", { error: String(e) }));
    }
  };

  const value = (v: string | null | undefined) => v || t("aiModels.unknown");
  const list = (v: string[] | null | undefined) => value(v?.join(", "));

  return (
    <div data-testid="ai-models-panel" style={{ fontSize: 13 }}>
      {error && <div data-testid="ai-models-error" role="alert" style={s.errorText}>{error}</div>}
      {!ledger && !error && <div style={s.muted}>{t("aiModels.loading")}</div>}
      {ledger && (
        <>
          <label style={{ display: "flex", alignItems: "center", gap: 8, paddingBottom: 8 }}>
            <input data-testid="ai-models-confirmed-only" type="checkbox" checked={ledger.confirmedOnly}
              onChange={(e) => void apply(() => setConfirmedOnly(e.target.checked))} />
            {t("aiModels.confirmedOnly")}
            <span style={s.muted}>{t("aiModels.confirmedOnly.default")}</span>
          </label>
          {ledger.models.length === 0 ? (
            <div data-testid="ai-models-empty" style={s.muted}>{t("aiModels.empty")}</div>
          ) : (
            <table style={{ width: "100%", borderCollapse: "collapse" }}>
              <thead>
                <tr>
                  {["model", "license", "commercial", "modalities", "gpu"].map((k) => <th key={k} style={s.th}>{t(`aiModels.col.${k}`)}</th>)}
                </tr>
              </thead>
              <tbody>
                {ledger.models.map((m) => {
                  const key = rowKey(m);
                  return (
                    <Fragment key={key}>
                      <tr data-testid="ai-models-row" data-model={m.modelId} data-status={m.status}>
                        <td style={s.td}>
                          <button data-testid={`ai-models-expand-${m.modelId}`} aria-expanded={open === key}
                            onClick={() => setOpen(open === key ? null : key)}
                            style={{ border: "none", background: "none", padding: 0, cursor: "pointer", textAlign: "left", fontSize: 13, fontWeight: 700 }}>
                            {open === key ? "▾" : "▸"} {m.name}
                          </button>
                          <div style={s.muted}>{m.version}</div>
                        </td>
                        <td style={{ ...s.td, wordBreak: "break-word" }}>{value(m.weightsLicense)}</td>
                        <td style={s.td}>
                          <span style={s.pill(tone(m.status))}>{t(`aiModels.status.${m.status}`)}</span>
                          {m.changedSinceConfirmation && <div style={{ color: "#8a5a00", fontSize: 11 }}>{t("aiModels.changed")}</div>}
                          <div style={{ paddingTop: 4 }}>
                          {m.status === "UNCONFIRMED" && !m.nonCommercial && (
                            <button data-testid={`ai-models-confirm-${m.modelId}`} style={s.btn} onClick={() => void startConfirm(m)}>
                              {t("aiModels.confirmButton")}
                            </button>
                          )}
                          {m.status === "CONFIRMED" && (
                            <button data-testid={`ai-models-withdraw-${m.modelId}`} style={{ ...s.btn, whiteSpace: "nowrap" }}
                              onClick={() => void apply(() => setConfirmation({ pluginId: m.pluginId, modelId: m.modelId, version: m.version, weightsSha256: m.weightsSha256, status: "UNCONFIRMED", termsLocation: null }))}>
                              {t("aiModels.withdraw")}
                            </button>
                          )}
                          </div>
                        </td>
                        <td style={s.td}>{list(m.modalities)}</td>
                        <td style={{ ...s.td, wordBreak: "break-word" }}>{value(m.gpu)}</td>
                      </tr>
                      {open === key && (
                        <tr data-testid="ai-models-detail">
                          <td style={{ ...s.td, background: "#f7f9fb" }} colSpan={5}>
                            <dl style={{ display: "grid", gridTemplateColumns: "150px 1fr", gap: "2px 10px", margin: 0, wordBreak: "break-word" }}>
                              {([
                                ["plugin", `${m.pluginName} (${m.pluginId})`],
                                ["modelId", m.modelId],
                                ["capabilities", list(m.capabilities)],
                                ["codeLicense", value(m.codeLicense)],
                                ["inputs", value(m.inputs)],
                                ["outputs", list(m.outputs)],
                                ["trainingData", value(m.trainingData)],
                                ["weightsSha256", value(m.weightsSha256)],
                                ["terms", value(m.termsLocation)],
                                ["confirmed", m.confirmedAt ? `${m.confirmedBy ?? ""} ${formatDateTime(new Date(m.confirmedAt))}` : t("aiModels.unknown")],
                              ] as const).map(([k, v]) => (
                                <Fragment key={k}>
                                  <dt style={{ color: "#667" }}>{t(`aiModels.detail.${k}`)}</dt>
                                  <dd style={{ margin: 0 }}>{v}</dd>
                                </Fragment>
                              ))}
                            </dl>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
          <p style={s.muted}>{t("aiModels.note")}</p>
        </>
      )}
      {naming && (
        <OperatorPromptDialog initial={naming.operator} onCancel={() => setNaming(null)}
          onSaved={(operator) => { setConfirming({ model: naming.model, operator }); setNaming(null); }} />
      )}
      {confirming && (
        <ConfirmDialog model={confirming.model} operator={confirming.operator} onClose={() => setConfirming(null)}
          onConfirm={async (terms) => {
            const m = confirming.model;
            if (await apply(() => setConfirmation({ pluginId: m.pluginId, modelId: m.modelId, version: m.version, weightsSha256: m.weightsSha256, status: "CONFIRMED", termsLocation: terms }))) {
              setConfirming(null);
            }
          }} />
      )}
    </div>
  );
}

function ConfirmDialog({ model, operator, onClose, onConfirm }: {
  model: LedgerModel;
  operator: Operator;
  onClose: () => void;
  onConfirm: (termsLocation: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [terms, setTerms] = useState("");
  const [busy, setBusy] = useState(false);
  useModalEscape(onClose);
  const disabled = !terms.trim() || busy;
  return (
    <div style={{ ...s.overlay, zIndex: 1100 }}>
      <div data-testid="ai-models-confirm-dialog" style={{ ...s.dialog, width: 520 }}>
        <div style={s.header}><b>{t("aiModels.confirm.title")}</b></div>
        <div style={s.content}>
          <div><b>{model.name}</b> {model.version}</div>
          <label style={s.formRow}>
            <span>{t("aiModels.confirm.terms")}</span>
            <input data-testid="ai-models-confirm-terms" style={s.input} autoFocus maxLength={1000} value={terms} onChange={(e) => setTerms(e.target.value)} />
          </label>
          <div style={s.formRow}>
            <span>{t("aiModels.confirm.date")}</span>
            <span>{formatDateTime(new Date())}</span>
          </div>
          <div style={s.formRow}>
            <span>{t("aiModels.confirm.by")}</span>
            <span data-testid="ai-models-confirm-by">{operator.name}</span>
          </div>
          <div style={{ color: "#8a5a00", fontSize: 12 }}>{t("aiModels.confirm.note")}</div>
          <div style={s.actions}>
            <button data-testid="ai-models-confirm-cancel" style={s.btn} onClick={onClose}>{t("aiReview.cancel")}</button>
            <button data-testid="ai-models-confirm-ok" style={s.primaryBtn(disabled)} disabled={disabled}
              onClick={() => { setBusy(true); void onConfirm(terms.trim()).finally(() => setBusy(false)); }}>
              {t("aiModels.confirm.ok")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
