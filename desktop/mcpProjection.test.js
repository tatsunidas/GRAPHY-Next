const test = require("node:test");
const assert = require("node:assert");
const { createProjector } = require("./mcpProjection");

const U225 = "2.25.329800735698586629295641978511506172918";
const USUAL = "1.2.840.113619.2.55.3.604688119";

test("伏せる側: 2.25 形式も通常の UID も札になる。名前が UID の項目は短い形でも札になる", () => {
  const P = createProjector({ includePhi: false });
  const out = P.deep({ anything: U225, other: USUAL, sopInstanceUid: "1.2.3", frameOfReferenceUID: U225, referencedUids: ["1.9"], cells: [[{ sopInstanceUid: U225 }]] });
  const text = JSON.stringify(out);
  for (const raw of [U225, USUAL, '"1.2.3"', '"1.9"']) assert.ok(!text.includes(raw), raw);
  assert.match(out.anything, /^ui_[0-9a-f]{16}$/);
  assert.match(out.sopInstanceUid, /^ui_/);
  assert.match(out.referencedUids[0], /^ui_/);
});

test("版番号・日付・数値の文字列は変えない", () => {
  const P = createProjector({ includePhi: false });
  const v = { version: "0.8.1", date: "20261209", value: "1.25", spacing: "0.7", uidCount: "1.5" };
  assert.deepStrictEqual(P.deep(v), v);
});

test("患者情報を返す側: 2.25 形式も受け付ける。UID でない文字列は受け付けない", () => {
  const P = createProjector({ includePhi: true });
  assert.strictEqual(P.resolve("series", U225), U225);
  assert.strictEqual(P.resolve("series", USUAL), USUAL);
  for (const bad of ["0.8.1", "2.25.", "2.25.1/..", "abc"]) assert.strictEqual(P.resolve("series", bad), null, bad);
});
