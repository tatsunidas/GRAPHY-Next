/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 自動返送（GRAPHY が作った DICOM を、決めた送信先へ自動で送る）の状態の判定。純関数。

export interface AutoSendStatus {
  aeTitle: string;
  enabled: boolean;
  pending: number;
  rejected: number;
  /** 5 分以上送れていない待ちがある（backend が判定。積んだ直後の正常な待ちは含まない）。 */
  stalled: boolean;
  lastError: string | null;
  lastSentAt: number;
}

/** 知らせを出すか: 滞っている、または相手に拒否されたものがある。 */
export function needsNotice(st: AutoSendStatus | null | undefined): boolean {
  return !!st && st.enabled && (st.stalled || st.rejected > 0);
}

/** 利用者が閉じたあと、状態が変わったら（件数・送信先）もう一度出すための署名。 */
export function noticeSignature(st: AutoSendStatus): string {
  return `${st.aeTitle}|${st.pending}|${st.rejected}`;
}
