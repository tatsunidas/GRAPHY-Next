export function activate(host) {
  window.__alList = () => host.plugins.listServices();
  window.__alCall = () => host.plugins.callService("ai-ledger-provider", "run", {});
}
