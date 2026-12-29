export function activate() {}
export const services = {
  run: () => { window.__alRuns = (window.__alRuns || 0) + 1; return { done: true }; },
};
