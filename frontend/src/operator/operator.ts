/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * この PC の利用者（操作者）。認証はせず、利用者が自分で入れた値を設定の KV に置く。
 * backend の {@code OperatorProfile} と同じキーを使う。
 */
import { useEffect, useState } from "react";
import { fetchSettings, saveSettings, type SettingsMap } from "../settings/settingsApi";
import type { StaffRole } from "../api";

export const OPERATOR_NAME_KEY = "operator.name";
export const OPERATOR_AFFILIATION_KEY = "operator.affiliation";
export const OPERATOR_ROLE_KEY = "operator.role";

export const STAFF_ROLES: StaffRole[] = [
  "PHYSICIAN",
  "RADIOLOGIC_TECHNOLOGIST",
  "MEDICAL_ASSISTANT",
  "CLERICAL_WORKER",
  "SCIENTIST",
];

export interface Operator {
  name: string;
  affiliation: string;
  /** 空は未指定。 */
  role: StaffRole | "";
}

export function operatorFrom(m: SettingsMap): Operator {
  const clean = (v: string | undefined) => (v ?? "").replace(/\p{Cc}/gu, " ").trim();
  const role = clean(m[OPERATOR_ROLE_KEY]);
  return {
    name: clean(m[OPERATOR_NAME_KEY]),
    affiliation: clean(m[OPERATOR_AFFILIATION_KEY]),
    role: (STAFF_ROLES as string[]).includes(role) ? (role as StaffRole) : "",
  };
}

export const fetchOperator = async (): Promise<Operator> => operatorFrom(await fetchSettings());

const EVENT = "graphy:operator-changed";

/** 画面の中の別の場所（状態バーなど）に、利用者の欄が変わったことを伝える。 */
export function notifyOperatorChanged(patch: SettingsMap): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail: patch }));
}

export async function saveOperator(o: Operator): Promise<void> {
  const patch: SettingsMap = {
    [OPERATOR_NAME_KEY]: o.name.trim(),
    [OPERATOR_AFFILIATION_KEY]: o.affiliation.trim(),
    [OPERATOR_ROLE_KEY]: o.role,
  };
  await saveSettings(patch);
  notifyOperatorChanged(patch);
}

/** 今の利用者。読めるまでは null（「未設定」と区別する）。 */
export function useOperator(): Operator | null {
  const [map, setMap] = useState<SettingsMap | null>(null);
  useEffect(() => {
    let cancelled = false;
    // 読み込み中に届いた変更は、読んだ値より新しい
    let pending: SettingsMap = {};
    const on = (e: Event) => {
      const patch = (e as CustomEvent<SettingsMap>).detail;
      pending = { ...pending, ...patch };
      setMap((prev) => (prev ? { ...prev, ...patch } : prev));
    };
    window.addEventListener(EVENT, on);
    fetchSettings()
      .then((m) => !cancelled && setMap({ ...m, ...pending }))
      .catch(() => undefined);
    return () => {
      cancelled = true;
      window.removeEventListener(EVENT, on);
    };
  }, []);
  return map ? operatorFrom(map) : null;
}
