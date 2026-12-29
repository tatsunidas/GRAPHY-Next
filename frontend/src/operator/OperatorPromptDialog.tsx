/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { useState } from "react";
import type { StaffRole } from "../api";
import { useI18n } from "../i18n/i18n";
import { useModalEscape } from "../ui/useModalEscape";
import { saveOperator, STAFF_ROLES, type Operator } from "./operator";
import * as s from "../aireview/styles";

/** 名前が空のまま記録しようとしたときに出す。名前を保存できるまで {@code onSaved} を呼ばない。 */
export function OperatorPromptDialog({
  initial,
  onSaved,
  onCancel,
}: {
  initial: Operator;
  onSaved: (o: Operator) => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const [o, setO] = useState<Operator>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useModalEscape(() => { if (!busy) onCancel(); });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await saveOperator(o);
      onSaved({ ...o, name: o.name.trim(), affiliation: o.affiliation.trim() });
    } catch (e) {
      setError(t("operator.prompt.saveError", { error: String(e) }));
      setBusy(false);
    }
  };
  return (
    <div style={{ ...s.overlay, zIndex: 1200 }}>
      <div data-testid="operator-prompt" style={{ ...s.dialog, width: 440 }}>
        <div style={s.header}>
          <span style={{ fontWeight: 700 }}>{t("operator.prompt.title")}</span>
        </div>
        <div style={s.content}>
          <div style={s.muted}>{t("operator.prompt.lead")}</div>
          <label style={s.formRow}>
            <span>{t("operator.name")}</span>
            <input data-testid="operator-prompt-name" style={s.input} autoFocus maxLength={64} value={o.name}
              onChange={(e) => setO({ ...o, name: e.target.value })} />
          </label>
          <label style={s.formRow}>
            <span>{t("operator.prompt.affiliation")}</span>
            <input data-testid="operator-prompt-affiliation" style={s.input} maxLength={128} value={o.affiliation}
              onChange={(e) => setO({ ...o, affiliation: e.target.value })} />
          </label>
          <label style={s.formRow}>
            <span>{t("operator.prompt.role")}</span>
            <select data-testid="operator-prompt-role" style={s.input} value={o.role}
              onChange={(e) => setO({ ...o, role: e.target.value as StaffRole | "" })}>
              <option value="">{t("operator.role.unspecified")}</option>
              {STAFF_ROLES.map((r) => <option key={r} value={r}>{t(`report.role.${r}`)}</option>)}
            </select>
          </label>
          {error && <div role="alert" style={s.errorText}>{error}</div>}
          <div style={s.actions}>
            <button data-testid="operator-prompt-cancel" style={s.btn} disabled={busy} onClick={onCancel}>
              {t("operator.prompt.cancel")}
            </button>
            <button data-testid="operator-prompt-save" style={s.primaryBtn(!o.name.trim() || busy)}
              disabled={!o.name.trim() || busy} onClick={() => void save()}>
              {t("operator.prompt.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
