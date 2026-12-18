export function activate(host) {
  window.__pcNoperm = { call: (id, svc, args) => host.plugins.callService(id, svc, args) };
}
