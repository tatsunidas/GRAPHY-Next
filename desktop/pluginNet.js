// プラグインの外部通信（host.net）の、Electron main 側の役目。
//
//   1. 通信先の同意: プラグインが宣言した通信先（plugin.json の network.hosts）を利用者に見せ、
//      許されたら backend の内部の口（/api/internal/plugin-net/consent）へ記録する。
//      レンダラ（同じ場所で動くプラグインも）からは、この記録を書けない。
//   2. 秘密（API キー）: OS の保護領域（secretStore）に置き、**値をレンダラへ返さない**。
//      使うときは main が backend の内部の口へ預け、引き換えの札（grantId）だけをレンダラへ返す。
//      backend は、プラグインが宣言した相手のホストへの要求にだけ値を付ける。
//
// ⚠ 限界: プラグインの画面は本体の画面と同じ場所で動くので、あるプラグインが別のプラグインの id を名乗って
//   この口を呼ぶことは止められない（host API は信頼境界ではない。防御は署名と導入時の同意）。それでも、
//   秘密の値そのものは返らず、付く相手は「その秘密を宣言したプラグインが宣言したホスト」に限られる。
//
// main.js からは create() に依存を渡して使う（素の Node でテストできるように electron に触らない）。

const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SECRET_NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
/** secretStore のキーの形。🔴 緩めない（secretStore の allowlist と同じ形）。 */
const SECRET_KEY_RE = /^plugin\.[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.secret\.[a-z][a-z0-9_-]{0,31}$/;

function isPluginSecretKey(key) {
  return typeof key === "string" && SECRET_KEY_RE.test(key);
}

function secretKeyFor(pluginId, name) {
  if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) return null;
  if (typeof name !== "string" || !SECRET_NAME_RE.test(name)) return null;
  return `plugin.${pluginId}.secret.${name}`;
}

/**
 * @param deps.call        computeBridge.call（内部の口へ Bearer 付きで送る）
 * @param deps.secretStore { setSecret, getSecret, statusOf, clearSecret }
 * @param deps.confirm     ({ id, name, hosts }) => boolean。利用者に通信先を見せて、許されたら true
 */
function create({ call, secretStore, confirm }) {
  /** backend が検査して配信している宣言（network）を読む。無ければ null。 */
  async function manifestOf(pluginId) {
    if (typeof pluginId !== "string" || !PLUGIN_ID_RE.test(pluginId)) return null;
    const r = await call("GET", "/api/plugins");
    if (!r.ok || !Array.isArray(r.body)) return null;
    return r.body.find((m) => m && m.id === pluginId) || null;
  }

  async function declaredSecret(pluginId, name) {
    const m = await manifestOf(pluginId);
    const list = m && m.network && Array.isArray(m.network.secrets) ? m.network.secrets : [];
    return list.find((s) => s && s.name === name) || null;
  }

  /** 通信先を見せて同意を取る。 */
  async function consent(pluginId) {
    const m = await manifestOf(pluginId);
    const hosts = m && m.network && Array.isArray(m.network.hosts) ? m.network.hosts.filter((h) => typeof h === "string") : [];
    if (!m || hosts.length === 0) return { ok: false, reason: "network-not-declared" };
    const allowed = (await confirm({ id: m.id, name: String(m.name || m.id), hosts })) === true;
    if (!allowed) return { ok: false, canceled: true };
    const r = await call("PUT", "/api/internal/plugin-net/consent", { pluginId, hosts, allowed: true });
    return r.ok ? { ok: true } : { ok: false, reason: (r.body && r.body.error) || r.error || `backend-${r.status}` };
  }

  /** 同意を取り消す。 */
  async function revoke(pluginId) {
    const r = await call("PUT", "/api/internal/plugin-net/consent", { pluginId, allowed: false });
    return { ok: r.ok };
  }

  async function secretSet(pluginId, name, value) {
    const key = secretKeyFor(pluginId, name);
    if (!key) return { ok: false, persisted: false, reason: "bad-name" };
    if (!(await declaredSecret(pluginId, name))) return { ok: false, persisted: false, reason: "secret-not-declared" };
    return secretStore.setSecret(key, String(value == null ? "" : value));
  }

  function secretStatus(pluginId, name) {
    const key = secretKeyFor(pluginId, name);
    if (!key) return { hasValue: false, persisted: false };
    const s = secretStore.statusOf(key);
    return { hasValue: s.hasValue === true, persisted: s.persisted === true, encryptionAvailable: s.encryptionAvailable === true };
  }

  function secretClear(pluginId, name) {
    const key = secretKeyFor(pluginId, name);
    return key ? secretStore.clearSecret(key) === true : false;
  }

  /** 保存してある秘密を backend に預け、引き換えの札を返す（値は返さない）。 */
  async function grant(pluginId, name) {
    const key = secretKeyFor(pluginId, name);
    if (!key) return { ok: false, reason: "bad-name" };
    const value = secretStore.getSecret(key);
    if (!value) return { ok: false, reason: "secret-not-set" };
    const r = await call("POST", "/api/internal/plugin-net/grants", { pluginId, secret: name, value });
    if (!r.ok || !r.body || typeof r.body.grantId !== "string") {
      return { ok: false, reason: (r.body && r.body.error) || r.error || `backend-${r.status}` };
    }
    return { ok: true, grantId: r.body.grantId };
  }

  return { consent, revoke, secretSet, secretStatus, secretClear, grant };
}

module.exports = { create, isPluginSecretKey, secretKeyFor };
