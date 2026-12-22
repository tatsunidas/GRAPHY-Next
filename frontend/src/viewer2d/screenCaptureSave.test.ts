import { describe, expect, it } from "vitest";
import { pngBlob, screenCaptureMeta } from "./screenCaptureSave";

const base = {
  studyInstanceUid: "1",
  seriesInstanceUid: "1.1",
  description: "  ",
  instances: [{ sopInstanceUid: "1.1.5", sopClassUid: "1.2.840.10008.5.1.4.1.1.2" }, { sopInstanceUid: "1.1.6", sopClassUid: null }],
};

describe("screenCaptureMeta", () => {
  it("参照は、表示中の画像と SOP Class が分かるときだけ付ける", () => {
    const m = screenCaptureMeta({ ...base, ref: { sopInstanceUid: "1.1.5", seriesInstanceUid: "1.1", frame0: 2 } });
    expect(m).toMatchObject({ sourceSopInstanceUid: "1.1.5", sourceSopClassUid: "1.2.840.10008.5.1.4.1.1.2", sourceFrameNumber: 3, containsPatientText: false, seriesDescription: "GRAPHY SC" });
    for (const ref of [
      null,
      { sopInstanceUid: "1.1.6", seriesInstanceUid: "1.1", frame0: null },
      { sopInstanceUid: "1.1.5", seriesInstanceUid: "9.9", frame0: null },
    ]) {
      expect(screenCaptureMeta({ ...base, ref })).not.toHaveProperty("sourceSopInstanceUid");
    }
  });

  it("四隅の文字を入れたときだけ患者情報ありにし、画素間隔は渡されたときだけ付ける", () => {
    expect(screenCaptureMeta({ ...base, ref: null })).toMatchObject({ containsPatientText: false });
    expect(screenCaptureMeta({ ...base, ref: null })).not.toHaveProperty("pixelSpacing");
    expect(screenCaptureMeta({ ...base, ref: null, containsPatientText: true, pixelSpacing: [0.5, 0.5] })).toMatchObject({ containsPatientText: true, pixelSpacing: [0.5, 0.5] });
  });

  it("入力した説明を使う", () => {
    expect(screenCaptureMeta({ ...base, description: " 計測 ", ref: null }).seriesDescription).toBe("計測");
  });
});

describe("pngBlob", () => {
  it("base64 の中身をそのままのバイトにする", async () => {
    const blob = pngBlob(`data:image/png;base64,${btoa("\x89PNG\x00\xff")}`);
    expect([...new Uint8Array(await blob.arrayBuffer())]).toEqual([0x89, 80, 78, 71, 0, 255]);
    expect(blob.type).toBe("image/png");
  });
});
