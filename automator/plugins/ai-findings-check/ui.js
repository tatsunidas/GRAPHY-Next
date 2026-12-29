/* 実機検証用: host の口を automator へ渡すだけ（操作は aiFindingsCheck.ts が行う）。 */
export function activate(host) {
  window.__inferenceHost = host;
}
