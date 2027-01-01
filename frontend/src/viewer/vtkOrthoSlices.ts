/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * Ortho モード用の 3 直交スライス（pure VTK.js）。旧 GRAPHY の Ortho（3 面を 3D シーンに表示）に相当。
 *
 * 並行 P3 作業とのコンフリクトを避けるため、Ortho の中核をこの独立モジュールに隔離する。`vtkVolumeView` の
 * `getSceneParts()`（renderer / imageData / render）を受け取り、I/J/K の `vtkImageSlice` アクターを renderer に
 * 追加して位置・W/L を制御する。Trackball で 3 面を 3D 回転できる（cornerstone を介さず実空間で整合）。
 */
import vtkImageSlice from "@kitware/vtk.js/Rendering/Core/ImageSlice";
import vtkImageMapper from "@kitware/vtk.js/Rendering/Core/ImageMapper";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkTexture from "@kitware/vtk.js/Rendering/Core/Texture";
import vtkPlaneSource from "@kitware/vtk.js/Filters/Sources/PlaneSource";
import { baseSliceRgba, composeOrthoSlice, orthoSliceGrid } from "./fusionOrtho";
import { geomFromImageData } from "./labelVolume";
import { fusionSectionImage, type SectionFusion } from "./mprFusionLayer";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface OrthoSlices {
  /** 3 スライスの表示/非表示。 */
  setVisible(on: boolean): void;
  /** 各軸のスライス位置（0..1 の割合）。 */
  setPositions(fx: number, fy: number, fz: number): void;
  /** グレースケール W/L（colorWindow/colorLevel）。 */
  setWindowLevel(center: number, width: number): void;
  /** 3 面に重ねるシリーズ（null で外す）。色関数が要る（`ctf` を渡して作った場合だけ）。 */
  setFusion(fusion: SectionFusion | null): void;
  /** 画素・色・位置が変わっていれば、重ねた画像を作り直す（描画の直前に呼ぶ）。 */
  sync(): void;
  destroy(): void;
}

const clampIdx = (v: number, n: number): number => Math.max(0, Math.min(n - 1, Math.round(v)));

/** renderer + imageData に 3 直交スライスアクターを用意する（初期は非表示）。 */
export function createOrthoSlices(
  renderer: Any,
  imageData: Any,
  render: () => void,
  opts: { center: number; width: number },
  /** volume と共有する色関数。渡すと、W/L・組み込み LUT・自作 LUT がすべてこの色関数を通して Ortho にも効く（Slab と同じ）。 */
  ctf?: Any,
): OrthoSlices {
  const dims = imageData.getDimensions() as number[];
  const mappers: Any[] = [];
  const actors: Any[] = [];

  (["I", "J", "K"] as const).forEach((axis, idx) => {
    const m = vtkImageMapper.newInstance();
    m.setInputData(imageData);
    const mid = Math.max(0, Math.floor((dims[idx] - 1) / 2));
    if (axis === "I") m.setISlice(mid);
    else if (axis === "J") m.setJSlice(mid);
    else m.setKSlice(mid);
    const a = vtkImageSlice.newInstance();
    a.setMapper(m);
    a.getProperty().setColorWindow(opts.width);
    a.getProperty().setColorLevel(opts.center);
    if (ctf) {
      a.getProperty().setRGBTransferFunction(0, ctf);
      a.getProperty().setUseLookupTableScalarRange(true);
    }
    a.setVisibility(false);
    renderer.addActor(a);
    mappers.push(m);
    actors.push(a);
  });

  // ── 重ね合わせ: 下の画像と合成した 1 枚を、同じ位置の板に貼って下の断面と入れ替える ──
  let visible = false;
  let fusion: SectionFusion | null = null;
  const indices = [0, 1, 2].map((i) => Math.max(0, Math.floor((dims[i] - 1) / 2)));
  const boards: Array<{ source: Any; texture: Any; actor: Any; key: string; fg: { key: string; image: ImageData } | null } | null> = [null, null, null];
  let generation = 0;

  const board = (i: number) => {
    let b = boards[i];
    if (!b) {
      const source = vtkPlaneSource.newInstance();
      const mapper = vtkMapper.newInstance();
      mapper.setInputConnection(source.getOutputPort());
      const texture = vtkTexture.newInstance();
      // 下の断面と同じく双一次で引く（最近傍だと、値の急な縁で 1 画素ぶんの段が出る）
      texture.setInterpolate(true);
      const actor = vtkActor.newInstance();
      actor.setMapper(mapper);
      actor.addTexture(texture);
      const property = actor.getProperty();
      property.setLighting(false);
      property.setAmbient(1);
      property.setDiffuse(0);
      property.setColor(1, 1, 1);
      actor.setVisibility(false);
      renderer.addActor(actor);
      b = boards[i] = { source, texture, actor, key: "", fg: null };
    }
    return b;
  };

  const compose = (i: number) => {
    const geom = geomFromImageData(imageData);
    const grid = geom && orthoSliceGrid(geom, i as 0 | 1 | 2, indices[i]);
    if (!geom || !grid || !fusion) return;
    const b = board(i);
    const scalars = imageData.getPointData().getScalars();
    const key = [indices[i], generation, ctf.getMTime(), imageData.getMTime(), scalars.getMTime()].join(":");
    if (b.key === key) return;
    const fgKey = `${indices[i]}:${generation}`;
    if (b.fg?.key !== fgKey) b.fg = { key: fgKey, image: fusionSectionImage(fusion, grid.section, grid.width, grid.height).image };
    const base = baseSliceRgba(grid, geom.dims, scalars.getData(), (v, rgb) => ctf.getColor(v, rgb));
    const { rgba } = composeOrthoSlice(grid, base, fusion, b.fg.image);
    b.texture.setJsImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, grid.width, grid.height));
    const { origin: o, du, dv } = grid.section;
    // テクスチャは画像の先頭行が上（t=1）になるので、板の原点は下の辺に置く
    const corner = o.map((v, k) => v + grid.height * dv[k]);
    b.source.setOrigin(corner[0], corner[1], corner[2]);
    const right = corner.map((v, k) => v + grid.width * du[k]);
    b.source.setPoint1(right[0], right[1], right[2]);
    b.source.setPoint2(o[0], o[1], o[2]);
    b.key = key;
  };

  const sync = () => {
    const over = visible && !!fusion;
    actors.forEach((a, i) => {
      if (over) compose(i);
      a.setVisibility(visible && !(over && boards[i]?.key));
      boards[i]?.actor.setVisibility(over && !!boards[i]?.key);
    });
  };

  return {
    setVisible(on) {
      visible = on;
      sync();
      render();
    },
    setFusion(next) {
      if (next === fusion) return;
      fusion = ctf ? next : null;
      generation++;
      sync();
      render();
    },
    sync,
    setPositions(fx, fy, fz) {
      const d = imageData.getDimensions() as number[];
      mappers[0].setISlice(clampIdx(fx * (d[0] - 1), d[0]));
      mappers[1].setJSlice(clampIdx(fy * (d[1] - 1), d[1]));
      mappers[2].setKSlice(clampIdx(fz * (d[2] - 1), d[2]));
      [fx, fy, fz].forEach((f, i) => (indices[i] = clampIdx(f * (d[i] - 1), d[i])));
      render();
    },
    setWindowLevel(center, width) {
      actors.forEach((a) => {
        a.getProperty().setColorWindow(width);
        a.getProperty().setColorLevel(center);
      });
      render();
    },
    destroy() {
      fusion = null;
      [...actors, ...boards.flatMap((b) => (b ? [b.actor] : []))].forEach((a) => {
        try {
          renderer.removeActor(a);
        } catch {
          /* ignore */
        }
      });
    },
  };
}
