export function activate(host) {}
export const services = {
  relay_any: async (args, host) => host.plugins.callService(args.target, args.service, args.text === undefined ? {} : { text: args.text }),
};
