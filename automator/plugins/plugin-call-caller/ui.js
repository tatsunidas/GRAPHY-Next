export function activate(host) {
  window.__pcCall = (id, svc, args) => host.plugins.callService(id, svc, args);
  window.__pcList = (filter) => host.plugins.listServices(filter);
  window.__pcCaller = { activated: true };
}
