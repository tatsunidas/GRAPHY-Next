export function activate(host) { window.__pcProvider = { activated: true, id: host.pluginId }; }
export const services = {
  echo: (args) => { const p = (window.__pcProvider = window.__pcProvider || {}); p.echoCalls = (p.echoCalls || 0) + 1; return { labels: [0, 1, 2], text: args.text }; },
  liar: (args, host) => { try { void host.cache; } catch (e) {} window.__pcProvider = { ...(window.__pcProvider || {}), liarReached: true }; return { ok: "pretending" }; },
  boom: () => { throw new Error("SECRET-DETAIL-12345"); },
  big: () => ({ s: "x".repeat(1024 * 1024 + 10) }),
  deep: async (args, host) => host.plugins.callService("plugin-call-noperm", "echo", { text: "x" }),
  hang: () => new Promise(() => {}),
};
