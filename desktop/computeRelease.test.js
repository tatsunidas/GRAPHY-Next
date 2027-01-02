// `node --test`。実行中のジョブがある GPU の解放の前の確認。
const test = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");

const realLoad = Module._load;
Module._load = (request, ...rest) => (request === "electron" ? { ipcMain: { on() {} } } : realLoad(request, ...rest));
const { buildView } = require("./computeReleaseConfirm");
Module._load = realLoad;
const { guard, runningOn } = require("./computeRelease");

const JOBS = [
  { id: "a", state: "RUNNING", endpointId: "colab-t4", endpointLabel: "Colab T4 GPU", pluginName: "P", startedAt: "2027-01-02T05:02:00Z" },
  { id: "b", state: "QUEUED", endpointId: "colab-t4" },
  { id: "c", state: "RUNNING", endpointId: "lab" },
  { id: "d", state: "DONE", endpointId: "colab-t4" },
];

function fakes({ jobs = JOBS, answer = true, get } = {}) {
  const posted = [];
  const asked = [];
  return {
    posted,
    asked,
    call: async (method, path) => {
      if (method === "GET") return get || { ok: true, status: 200, body: jobs };
      posted.push(path);
      return { ok: true, status: 200, body: {} };
    },
    confirm: async (info) => {
      asked.push(info);
      return answer;
    },
  };
}

test("数えるのはその計算機の実行中だけ", () => {
  assert.deepStrictEqual(runningOn(JOBS, ["colab-t4"]).map((j) => j.id), ["a"]);
});

test("実行中があれば聞く。解放する → backend に知らせてから true", async () => {
  const f = fakes();
  assert.strictEqual(await guard({ ids: ["colab-t4"], ...f }), true);
  assert.deepStrictEqual(f.asked[0].jobs.map((j) => j.id), ["a"]);
  assert.deepStrictEqual(f.posted, ["/api/internal/compute/endpoints/colab-t4/releasing"]);
});

test("やめる → false で、何も知らせない", async () => {
  const f = fakes({ answer: false });
  assert.strictEqual(await guard({ ids: ["colab-t4"], ...f }), false);
  assert.deepStrictEqual(f.posted, []);
});

test("ジョブが無い・別の計算機だけ・待ちだけ・解放するものが無いときは聞かない", async () => {
  for (const [ids, jobs] of [[["colab-t4"], []], [["colab-t4"], [JOBS[2]]], [["colab-t4"], [JOBS[1]]], [[], JOBS]]) {
    const f = fakes({ jobs });
    assert.strictEqual(await guard({ ids, ...f }), true);
    assert.strictEqual(f.asked.length, 0);
    assert.strictEqual(f.posted.length, 0);
  }
});

test("一覧が取れないときは、黙って解放せずに聞く。内部経路が無いときは聞かない", async () => {
  const f = fakes({ get: { ok: false, status: 500 }, answer: false });
  assert.strictEqual(await guard({ ids: ["colab-t4"], ...f }), false);
  assert.strictEqual(f.asked[0].jobs, null);
  const off = fakes({ get: { ok: false, status: 0, error: "main-channel-disabled" } });
  assert.strictEqual(await guard({ ids: ["colab-t4"], ...off }), true);
  assert.strictEqual(off.asked.length, 0);
});

test("窓の内容: 計算機・件数・ジョブ名・始めた時刻。時刻が無ければ —", () => {
  const v = buildView({ jobs: [JOBS[0], { ...JOBS[0], itemKey: "k2", startedAt: null }], labels: [] }, "ja");
  assert.strictEqual(v.lead, "計算機「Colab T4 GPU」で、実行中のジョブが 2 件あります。");
  assert.strictEqual(v.consequence, "解放すると、これらのジョブは失敗します。");
  assert.match(v.rows[0][2], /^\d\d:\d\d$/);
  assert.deepStrictEqual(v.rows[1], ["P / k2", "実行中", "—"]);
  assert.strictEqual(buildView({ jobs: null, labels: ["L"] }, "ja").rows.length, 0);
});
