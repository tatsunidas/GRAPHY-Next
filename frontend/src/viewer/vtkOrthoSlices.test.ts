// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";
import { createOrthoSlices } from "./vtkOrthoSlices";
import { imageDataFromGeom } from "./labelVolume";
import { prepareSectionVolume, type SectionFusion } from "./mprFusionLayer";

(globalThis as { ImageData?: unknown }).ImageData ??= class {
  constructor(public data: Uint8ClampedArray, public width: number, public height: number) {}
};

describe("createOrthoSlices の重ね合わせ", () => {
  it("重ねると下の断面と板を入れ替え、位置を動かすと作り直し、外すと戻る", () => {
    // 描画はしない（本物の vtk の部品と、受け取るだけの renderer）
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const actors: any[] = [];
    const renderer = { addActor: (a: unknown) => actors.push(a), removeActor: vi.fn() };
    const imageData = imageDataFromGeom(
      { dims: [4, 4, 4], spacing: [1, 1, 1], origin: [0, 0, 0], direction: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      new Float32Array(64).fill(10),
    );
    const ctf = vtkColorTransferFunction.newInstance();
    ctf.addRGBPoint(0, 0, 0, 0);
    ctf.addRGBPoint(100, 1, 1, 1);
    const ortho = createOrthoSlices(renderer, imageData, () => {}, { center: 50, width: 100 }, ctf);
    const visible = () => actors.map((a) => !!a.getVisibility());
    const source = prepareSectionVolume({
      iop: [1, 0, 0, 0, 1, 0], pixelSpacingCol: 1, pixelSpacingRow: 1, cols: 4, rows: 4,
      slices: [0, 1, 2, 3].map((z) => ({ ipp: [0, 0, z] as [number, number, number], pixels: new Int16Array(16).fill(100), slope: 1, intercept: 0 })),
    })!;
    const fusion: SectionFusion = { source, xf: null, scale: 1, window: { center: 50, width: 100 }, lut: null, tone: null, opacity: 0.5, blend: "normal" };

    ortho.setVisible(true);
    expect(visible()).toEqual([true, true, true]);
    ortho.setFusion(fusion);
    expect(visible()).toEqual([false, false, false, true, true, true]);
    const board = actors[5].getTextures()[0];
    const center = () => actors[5].getBounds()[4];
    expect(center()).toBe(1);
    const first = board.getJsImageData();
    ortho.sync();
    expect(board.getJsImageData()).toBe(first);

    ortho.setPositions(0.5, 0.5, 1);
    ortho.sync();
    expect(board.getJsImageData()).not.toBe(first);
    expect(center()).toBe(3);

    ortho.setVisible(false);
    expect(visible()).toEqual([false, false, false, false, false, false]);
    ortho.setVisible(true);
    ortho.setFusion(null);
    expect(visible()).toEqual([true, true, true, false, false, false]);
  });
});
