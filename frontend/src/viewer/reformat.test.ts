import { beforeAll, describe, expect, it, vi } from "vitest";

// Cornerstone に触る口だけ差し替える。ローダとメタデータプロバイダは登録された関数を取り出して直接呼ぶ。
type Loader = (imageId: string) => { promise: Promise<Record<string, unknown>> };
type Provider = (type: string, ...q: string[]) => unknown;
const captured: { loader: Loader | null; provider: Provider | null } = { loader: null, provider: null };
const nativeMeta: Record<string, Record<string, unknown>> = {
  "native:0": {
    voiLutModule: { windowCenter: [40], windowWidth: [400] },
    imagePlaneModule: { frameOfReferenceUID: "1.2.3" },
    modalityLutModule: { rescaleSlope: 2, rescaleIntercept: -1024, rescaleType: "HU" },
    generalSeriesModule: { modality: "CT" },
  },
};
vi.mock("@cornerstonejs/core", () => ({
  cache: { getImageLoadObject: () => undefined, removeImageLoadObject: () => undefined },
  metaData: {
    get: (type: string, id: string) => nativeMeta[id]?.[type],
    addProvider: (p: Provider) => {
      captured.provider = p;
    },
  },
  registerImageLoader: (_scheme: string, l: Loader) => {
    captured.loader = l;
  },
  utilities: {
    VoxelManager: { createImageVoxelManager: (a: { scalarData: Float32Array }) => ({ getScalarData: () => a.scalarData }) },
  },
}));

import {
  depthToK,
  isReformatImageId,
  kForPoint,
  kToDepth,
  makeReformatGeom,
  nativeSliceCenter,
  nearestNativeZ,
  nextVolumeSerial,
  parseReformatImageId,
  pointWithDepth,
  reformatAvailability,
  reformatImageId,
  reformatSourceImageIds,
  reformatPlaneAt,
  registerReformatLoader,
  registerReformatSession,
  renderReformatPlane,
  REFORMAT_MAX_SIDE_PX,
  type ReformatAvailabilityInput,
} from "./reformat";
import type { ResliceVolume, Vec3 } from "./reslice";

// ── 可否 ────────────────────────────────────────────────────────────

const OK: ReformatAvailabilityInput = {
  mode: "standalone",
  display: "image",
  axes: null,
  stackAxis: "z",
  nC: 1,
  nT: 1,
  realSliceCount: 40,
  blankCount: 0,
  loaderFrames: false,
  modality: "CT",
  photometric: "MONOCHROME2",
  hasGeometry: true,
  concat: false,
  range: false,
  virtualLayout: false,
  thickSlab: false,
  grid: false,
  fusion: false,
};
const reason = (o: Partial<ReformatAvailabilityInput>) => {
  const r = reformatAvailability({ ...OK, ...o });
  return r.ok ? null : r.reason;
};

describe("reformatAvailability（許可リスト方式）", () => {
  it("CT / MR の通常スタックは有効", () => {
    expect(reformatAvailability(OK)).toEqual({ ok: true });
    expect(reformatAvailability({ ...OK, modality: "MR" })).toEqual({ ok: true });
  });

  it("動画・SR など画像でない表示器は無効（PDF・SR は 2D で開かない）", () => {
    expect(reason({ display: "video" })).toBe("notImage");
    expect(reason({ display: "videoUnavailable" })).toBe("notImage");
    expect(reason({ display: "sr" })).toBe("notImage");
  });

  it("XA・US・IVUS・CR/DX（Shot/Frame/Pullback）は空間の並びでないので無効", () => {
    for (const kind of ["shot", "frame", "pullback"]) {
      expect(reason({ axes: { z: { kind } } })).toBe("notSpatial");
    }
    expect(reason({ stackAxis: "t" })).toBe("notSpatial");
  });

  it("T・C 次元があるシリーズは段 1 では無効", () => {
    expect(reason({ nT: 4 })).toBe("multiPhase");
    expect(reason({ nC: 2 })).toBe("multiChannel");
  });

  it("先頭 1 枚に落ちたもの・欠けた位置があるものは無効", () => {
    expect(reason({ realSliceCount: 1 })).toBe("singleSlice");
    expect(reason({ realSliceCount: 0 })).toBe("singleSlice");
    expect(reason({ blankCount: 3 })).toBe("gaps");
  });

  it("Enhanced の &frame= ローダー切り出し（段 3）は無効", () => {
    expect(reason({ loaderFrames: true })).toBe("loaderFrames");
  });

  it("モダリティ・画素の形式が未取得（null）は不明＝無効。許可リスト外も無効", () => {
    expect(reason({ modality: null })).toBe("unknownFormat");
    expect(reason({ photometric: null })).toBe("unknownFormat");
    expect(reason({ hasGeometry: null })).toBe("unknownFormat");
    // 向き・位置が読めない形式（Enhanced の機能グループの中にだけ幾何がある 1 フレーム SOP など）は、押す前に理由つきで無効。
    expect(reason({ hasGeometry: false })).toBe("noGeometry");
    expect(reason({ modality: "PT" })).toBe("modality");
    expect(reason({ modality: "XA" })).toBe("modality");
    expect(reason({ photometric: "RGB" })).toBe("modality");
    expect(reason({ photometric: "MONOCHROME1" })).toBe("modality");
  });

  it("web・連結・範囲・一時シリーズ・ThickSlab・Grid・Fusion は無効", () => {
    expect(reason({ mode: "web" })).toBe("web");
    expect(reason({ concat: true })).toBe("concat");
    expect(reason({ range: true })).toBe("range");
    expect(reason({ virtualLayout: true })).toBe("virtual");
    expect(reason({ thickSlab: true })).toBe("thickSlab");
    expect(reason({ grid: true })).toBe("grid");
    expect(reason({ fusion: true })).toBe("fusion");
  });

  it("VSRAD 型（Enhanced IOD でも 1 SOP = 1 スライス）: 可否は軸の提示で決まり、SOP クラス・フレーム数の入力が無い", () => {
    // 入力に SOP クラスも NumberOfFrames も含まれない＝それらでは決まらない（型で担保）。
    // 軸の提示（slice・stackAxis z）と実枚数が通常スタックと同じなら、同じ結果になる。
    const vsrad: ReformatAvailabilityInput = { ...OK, modality: "MR", axes: { z: { kind: "slice" } }, stackAxis: "z", realSliceCount: 160 };
    expect(reformatAvailability(vsrad)).toEqual(reformatAvailability({ ...OK, modality: "MR", realSliceCount: 160 }));
    expect(reformatAvailability(vsrad)).toEqual({ ok: true });
    expect(Object.keys(vsrad)).not.toContain("numberOfFrames");
    expect(Object.keys(vsrad)).not.toContain("sopClassUid");
  });
});

// ── 面の幾何 ─────────────────────────────────────────────────────────

/** 軸位（IOP = [1 0 0 0 1 0]）で取った体積。値は world の一次式（トリリニアで厳密に再現できる）。 */
function linearVolume(dims: Vec3, spacing: Vec3, origin: Vec3, fn: (w: Vec3) => number): ResliceVolume {
  const [W, H, D] = dims;
  const data = new Float32Array(W * H * D);
  for (let k = 0; k < D; k++)
    for (let j = 0; j < H; j++)
      for (let i = 0; i < W; i++)
        data[k * W * H + j * W + i] = fn([origin[0] + i * spacing[0], origin[1] + j * spacing[1], origin[2] + k * spacing[2]]);
  return { data, dimensions: dims, spacing, origin, direction: [1, 0, 0, 0, 1, 0, 0, 0, 1], airValue: -1000 };
}
const lin = (w: Vec3) => 100 * w[0] + 10 * w[1] + w[2];
const dotV = (a: ArrayLike<number>, b: ArrayLike<number>) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

describe("makeReformatGeom / reformatPlaneAt / renderReformatPlane", () => {
  const vol = linearVolume([10, 8, 6], [1, 1, 3], [-4, 20, 100], lin);

  for (const o of ["axial", "coronal", "sagittal"] as const) {
    it(`${o}: IOP は単位・直交、IPP は法線方向に等間隔、法線 = row × col`, () => {
      const g = makeReformatGeom(vol, o);
      const p0 = reformatPlaneAt(g, 0);
      const p1 = reformatPlaneAt(g, 1);
      const row: Vec3 = [p0.iop[0], p0.iop[1], p0.iop[2]];
      const col: Vec3 = [p0.iop[3], p0.iop[4], p0.iop[5]];
      expect(Math.hypot(...row)).toBeCloseTo(1, 12);
      expect(Math.hypot(...col)).toBeCloseTo(1, 12);
      expect(dotV(row, col)).toBeCloseTo(0, 12);
      const n = cross(row, col);
      for (let a = 0; a < 3; a++) expect(n[a]).toBeCloseTo(g.layout.normal[a], 12); // 右手系の法線と一致
      // IPP の差は法線方向に step（面内成分は 0）。
      const d: Vec3 = [p1.ipp[0] - p0.ipp[0], p1.ipp[1] - p0.ipp[1], p1.ipp[2] - p0.ipp[2]];
      expect(dotV(d, n)).toBeCloseTo(g.step, 9);
      expect(Math.hypot(...d)).toBeCloseTo(g.step, 9);
      expect(p0.pixelSpacing[0]).toBe(g.layout.pxSpacing);
      expect(p0.rows).toBe(g.layout.heightPx);
      expect(p0.columns).toBe(g.layout.widthPx);
    });

    it(`${o}: 描いた画素の値は、その画素の world 位置の値（IPP・IOP・PixelSpacing と整合）`, () => {
      const g = makeReformatGeom(vol, o);
      for (const k of [0, Math.floor(g.count / 2), g.count - 1]) {
        const img = renderReformatPlane(vol, g, k);
        const p = reformatPlaneAt(g, k);
        for (const [px, py] of [[0, 0], [p.columns - 1, 0], [0, p.rows - 1], [Math.floor(p.columns / 2), Math.floor(p.rows / 2)]]) {
          const w: Vec3 = [
            p.ipp[0] + p.iop[0] * px * p.pixelSpacing[1] + p.iop[3] * py * p.pixelSpacing[0],
            p.ipp[1] + p.iop[1] * px * p.pixelSpacing[1] + p.iop[4] * py * p.pixelSpacing[0],
            p.ipp[2] + p.iop[2] * px * p.pixelSpacing[1] + p.iop[5] * py * p.pixelSpacing[0],
          ];
          const inside =
            w[0] >= -4 - 1e-6 && w[0] <= 5 + 1e-6 && w[1] >= 20 - 1e-6 && w[1] <= 27 + 1e-6 && w[2] >= 100 - 1e-6 && w[2] <= 115 + 1e-6;
          if (inside) expect(img[py * p.columns + px]).toBeCloseTo(lin(w), 3);
        }
      }
    });
  }

  it("向き: 冠状・矢状は頭側（+Z）が上、軸位は後方（+Y）が下、右は患者の左（+X）", () => {
    const cor = makeReformatGeom(vol, "coronal");
    expect(cor.layout.colDir).toEqual([0, 0, -1]); // 下へ進むと足側 = 上が頭
    expect(cor.layout.rowDir).toEqual([1, 0, 0]);
    const sag = makeReformatGeom(vol, "sagittal");
    expect(sag.layout.colDir).toEqual([0, 0, -1]);
    expect(sag.layout.rowDir).toEqual([0, 1, 0]); // 右 = 後方
    const ax = makeReformatGeom(vol, "axial");
    expect(ax.layout.rowDir).toEqual([1, 0, 0]);
    expect(ax.layout.colDir).toEqual([0, 1, 0]);
    // 冠状の最上行（py=0）は最も頭側（z 最大）。
    const img = renderReformatPlane(vol, cor, 0);
    const p = reformatPlaneAt(cor, 0);
    expect(p.ipp[2]).toBeCloseTo(100 + 5 * 3, 9);
    expect(img[0]).toBeCloseTo(lin([p.ipp[0], p.ipp[1], p.ipp[2]]), 3);
  });

  it("軸位の k 枚目は、原画像の同じ位置の値と一致する（補間の要らない位置）", () => {
    // 一次式でない値（再現性のある疑似乱数）で、校正の二重適用などによるずれを捕まえる。
    let s = 12345;
    const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) % 2000) - 1000;
    const dims: Vec3 = [16, 12, 7];
    const v = linearVolume(dims, [0.7, 0.7, 5], [-30, 40, 200], () => rnd());
    const g = makeReformatGeom(v, "axial");
    expect(g.count).toBe(7);
    expect(g.step).toBe(5);
    expect(g.layout.pxSpacing).toBeCloseTo(0.7, 12);
    expect(g.layout.widthPx).toBe(16);
    expect(g.layout.heightPx).toBe(12);
    for (let k = 0; k < 7; k++) {
      const img = renderReformatPlane(v, g, k);
      const native = (v.data as Float32Array).subarray(k * 16 * 12, (k + 1) * 16 * 12);
      let maxErr = 0;
      for (let i = 0; i < native.length; i++) maxErr = Math.max(maxErr, Math.abs(img[i] - native[i]));
      expect(maxErr).toBeLessThan(1e-3);
    }
  });

  it("負例: 値に校正（傾き 2・切片 -1024）を二重に当てると一致しなくなる", () => {
    const dims: Vec3 = [8, 8, 4];
    const raw = linearVolume(dims, [1, 1, 2], [0, 0, 0], (w) => w[0] + 8 * w[1] + 64 * w[2]);
    const g = makeReformatGeom(raw, "axial");
    const twice: ResliceVolume = { ...raw, data: Array.from(raw.data as Float32Array, (x) => x * 2 - 1024) };
    const a = renderReformatPlane(raw, g, 1);
    const b = renderReformatPlane(twice, g, 1);
    const native = (raw.data as Float32Array).subarray(64, 128);
    expect(Math.abs(a[10] - native[10])).toBeLessThan(1e-3);
    expect(Math.abs(b[10] - native[10])).toBeGreaterThan(100);
  });

  it("1 辺が上限（1,024 画素）を超えるときは画素間隔を粗くして収める（細かくはしない）", () => {
    const big = linearVolume([2, 2, 2], [0.1, 0.1, 0.1], [0, 0, 0], lin);
    big.dimensions = [4000, 3, 3];
    big.data = new Float32Array(1);
    const g = makeReformatGeom(big, "axial");
    expect(Math.max(g.layout.widthPx, g.layout.heightPx)).toBeLessThanOrEqual(REFORMAT_MAX_SIDE_PX + 1);
    expect(g.layout.pxSpacing).toBeGreaterThan(0.1);
    const small = makeReformatGeom(vol, "axial");
    expect(small.layout.pxSpacing).toBe(1); // 小さいボリュームは粗くしない
  });

  it("斜めに取ったボリュームでも、面は患者軸のままで IOP が直交する", () => {
    const th = (20 * Math.PI) / 180;
    const tilted: ResliceVolume = {
      ...linearVolume([6, 6, 6], [1, 1, 1], [0, 0, 0], lin),
      direction: [1, 0, 0, 0, Math.cos(th), Math.sin(th), 0, -Math.sin(th), Math.cos(th)],
    };
    const g = makeReformatGeom(tilted, "coronal");
    const p = reformatPlaneAt(g, 0);
    expect(dotV(p.iop.slice(0, 3), p.iop.slice(3))).toBeCloseTo(0, 12);
    expect(g.count).toBeGreaterThan(1);
  });
});

describe("深さ（mm）の写像", () => {
  const vol = linearVolume([10, 8, 6], [1, 1, 3], [-4, 20, 100], lin);
  const g = makeReformatGeom(vol, "coronal");

  it("k → 深さ → k が往復する・範囲外は端に丸める", () => {
    for (let k = 0; k < g.count; k++) expect(depthToK(g, kToDepth(g, k))).toBe(k);
    expect(depthToK(g, -1e6)).toBe(0);
    expect(depthToK(g, 1e6)).toBe(g.count - 1);
  });

  it("面を選んでも、面内の位置は動かさず法線成分だけ置き換える", () => {
    const p: Vec3 = [1, 22, 105];
    const q = pointWithDepth(p, g.layout.normal, kToDepth(g, 3));
    expect(dotV(q, g.layout.normal)).toBeCloseTo(kToDepth(g, 3), 9);
    // 冠状の法線は +Y なので x・z は変わらない。
    expect(q[0]).toBe(1);
    expect(q[2]).toBe(105);
    expect(kForPoint(g, q)).toBe(3);
  });

  it("向きを替えても同じ点 P を保つ（軸位 → 冠状 → 軸位で同じスライスに戻る）", () => {
    const ax = makeReformatGeom(vol, "axial");
    let p: Vec3 = [0, 24, 100 + 3 * 4]; // 軸位 k=4 の面上
    expect(kForPoint(ax, p)).toBe(4);
    p = pointWithDepth(p, g.layout.normal, kToDepth(g, 2)); // 冠状 k=2 へ
    expect(kForPoint(ax, p)).toBe(4); // 軸位の深さは動かない
  });

  it("nativeSliceCenter はスライスの面内中心（IPP は角）", () => {
    const c = nativeSliceCenter([0, 0, 10], [1, 0, 0, 0, 1, 0], 5, 9, [2, 3]); // rows=5, cols=9, [row,col] 間隔
    expect(c).toEqual([12, 4, 10]); // x: (9-1)/2*3 = 12, y: (5-1)/2*2 = 4
    expect(nativeSliceCenter([1, 2, 3], null, 5, 9, [1, 1])).toEqual([1, 2, 3]);
  });

  it("nearestNativeZ は法線方向の位置が最も近い Z（位置が読めないものは飛ばす）", () => {
    const ipps: (Vec3 | null)[] = [[0, 0, 0], null, [0, 0, 10], [0, 0, 20]];
    expect(nearestNativeZ(ipps, [0, 0, 1], [5, 5, 14])).toBe(2);
    expect(nearestNativeZ(ipps, [0, 0, 1], [5, 5, 4])).toBe(0);
    expect(nearestNativeZ([null, null], [0, 0, 1], [0, 0, 0])).toBeNull();
  });
});

// ── imageId・セッション・ローダ・メタデータ ─────────────────────────────────

describe("imageId・セッション", () => {
  const vol = linearVolume([4, 4, 4], [1, 1, 1], [0, 0, 0], lin);
  const g = makeReformatGeom(vol, "coronal");

  it("imageId の組み立てと分解が往復する・他のスキームは null", () => {
    const id = reformatImageId("abc%7Cdef", 12);
    expect(isReformatImageId(id)).toBe(true);
    expect(parseReformatImageId(id)).toEqual({ token: "abc%7Cdef", k: 12 });
    expect(parseReformatImageId("graphy-thickslab:x#1")).toBeNull();
    expect(parseReformatImageId("graphy-reformat:x#-1")).toBeNull();
    expect(parseReformatImageId("graphy-reformat:x#1.5")).toBeNull();
    expect(isReformatImageId("wadouri:http://x")).toBe(false);
    // 断面でない画像は null、セッションの無い断面は空（元の画像を引けない）
    expect(reformatSourceImageIds("wadouri:http://x")).toBeNull();
    expect(reformatSourceImageIds("graphy-reformat:gone#0")).toEqual([]);
  });

  it("同じボリューム・向きは同じトークン（imageId 配列が安定）、作り直すと別トークン", () => {
    const base = { seriesUid: "S", c: 0, t: 0, vol, geom: g, metaSourceId: "native:0", sourceImageIds: ["native:0"] };
    const s = nextVolumeSerial();
    const a = registerReformatSession({ ...base, volumeSerial: s });
    const b = registerReformatSession({ ...base, volumeSerial: s });
    const c = registerReformatSession({ ...base, volumeSerial: nextVolumeSerial() });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
    expect(a).not.toMatch(/[:#]/);
  });
});

describe("ローダとメタデータプロバイダ", () => {
  const vol = linearVolume([6, 5, 4], [1, 1, 2], [0, 0, 0], lin);
  const g = makeReformatGeom(vol, "coronal");
  let token = "";
  beforeAll(() => {
    registerReformatLoader();
    registerReformatLoader(); // 冪等
    token = registerReformatSession({ seriesUid: "S2", c: 0, t: 0, volumeSerial: nextVolumeSerial(), vol, geom: g, metaSourceId: "native:0", sourceImageIds: ["native:0"] });
  });

  it("登録されたローダが断面の IImage を返す（Float32・恒等 slope/intercept・断面の大きさ）", async () => {
    expect(captured.loader).not.toBeNull();
    const img = await captured.loader!(reformatImageId(token, 1)).promise;
    expect(img.dataType).toBe("Float32Array");
    expect(img.slope).toBe(1);
    expect(img.intercept).toBe(0);
    expect(img.columns).toBe(g.layout.widthPx);
    expect(img.rows).toBe(g.layout.heightPx);
    expect(img.columnPixelSpacing).toBe(g.layout.pxSpacing);
    expect(img.windowCenter).toBe(40);
    expect(img.windowWidth).toBe(400);
    expect(img.FrameOfReferenceUID).toBe("1.2.3");
    const px = (img.getPixelData as () => Float32Array)();
    expect(px.length).toBe(g.layout.widthPx * g.layout.heightPx);
    expect(Array.from(px)).toEqual(Array.from(renderReformatPlane(vol, g, 1)));
  });

  it("範囲外の k・未登録のセッションは失敗（黙って空画像を返さない）", async () => {
    await expect(captured.loader!(reformatImageId(token, g.count)).promise).rejects.toThrow();
    await expect(captured.loader!(reformatImageId("none", 0)).promise).rejects.toThrow();
  });

  it("imagePlaneModule は断面自身の幾何、modalityLutModule は恒等、他は原画像へ委譲", () => {
    const p = captured.provider!;
    const id = reformatImageId(token, 2);
    const plane = p("imagePlaneModule", id) as Record<string, unknown>;
    const expected = reformatPlaneAt(g, 2);
    expect(plane.imagePositionPatient).toEqual([...expected.ipp]);
    expect(plane.imageOrientationPatient).toEqual([...expected.iop]);
    expect(plane.pixelSpacing).toEqual([...expected.pixelSpacing]);
    expect(plane.rows).toBe(expected.rows);
    expect(plane.columns).toBe(expected.columns);
    expect(plane.frameOfReferenceUID).toBe("1.2.3");
    expect(p("modalityLutModule", id)).toEqual({ rescaleSlope: 1, rescaleIntercept: 0, rescaleType: "HU" });
    expect(p("generalSeriesModule", id)).toEqual({ modality: "CT" });
    expect(p("voiLutModule", id)).toEqual({ windowCenter: [40], windowWidth: [400] });
    // 他のスキームには答えない（他のプロバイダに委ねる）。
    expect(p("imagePlaneModule", "wadouri:x")).toBeUndefined();
    expect(p("imagePlaneModule", reformatImageId(token, 99))).toBeUndefined();
  });
});
