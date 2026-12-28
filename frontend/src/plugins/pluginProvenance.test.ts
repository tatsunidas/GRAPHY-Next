import { describe, expect, it } from "vitest";

import { withAlgorithm } from "./pluginProvenance";

describe("withAlgorithm", () => {
  const producer = { id: "p", name: "P", version: "1" };

  it("申告が無ければ出所はそのまま", () => {
    expect(withAlgorithm(producer, {})).toBe(producer);
  });

  it("決めた項目だけを足し、id・名前・版は本体の値のまま", () => {
    const algorithm = { type: "AUTOMATIC" as const, name: "m", version: "2", extra: "x" };
    expect(withAlgorithm(producer, { algorithm })).toEqual({
      ...producer,
      algorithm: { type: "AUTOMATIC", name: "m", version: "2" },
    });
  });
});
