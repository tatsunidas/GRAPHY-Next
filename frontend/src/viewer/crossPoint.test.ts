import { afterEach, describe, expect, it } from "vitest";
import type { SliceSyncState } from "./sliceSync";
import {
  clearCrossPoint,
  getCrossPoint,
  nearestSliceForPoint,
  pickCrossPoint,
  projectOntoSlice,
  registerCrossPointTile,
  bindCrossPointViewport,
  resetCrossPointForTest,
  tileStatusFor,
  type Vec3,
} from "./crossPoint";

/** 軸位（法線 +z）n 枚。z = z0 + i*dz。 */
function axial(n: number, z0 = 0, dz = 2, index = 0): SliceSyncState {
  return { index, nZ: n, ipps: Array.from({ length: n }, (_, i) => [0, 0, z0 + i * dz] as Vec3), normal: [0, 0, 1] };
}
/** 冠状（法線 +y）n 枚。y = y0 + i*dy。 */
function coronal(n: number, y0 = 0, dy = 2, index = 0): SliceSyncState {
  return { index, nZ: n, ipps: Array.from({ length: n }, (_, i) => [0, y0 + i * dy, 0] as Vec3), normal: [0, 1, 0] };
}
/** 矢状（法線 +x）n 枚。 */
function sagittal(n: number, x0 = 0, dx = 2, index = 0): SliceSyncState {
  return { index, nZ: n, ipps: Array.from({ length: n }, (_, i) => [x0 + i * dx, 0, 0] as Vec3), normal: [1, 0, 0] };
}

/** 素朴な全探索（実装と別の経路）: 各スライス面までの距離を測って最小を取る。 */
function bruteNearest(st: SliceSyncState, p: Vec3): number {
  const n = st.normal as Vec3;
  let best = -1;
  let bd = Infinity;
  st.ipps.forEach((q, z) => {
    if (!q) return;
    const d = Math.abs((p[0] - q[0]) * n[0] + (p[1] - q[1]) * n[1] + (p[2] - q[2]) * n[2]);
    if (d < bd) {
      bd = d;
      best = z;
    }
  });
  return best;
}

afterEach(() => resetCrossPointForTest());

describe("nearestSliceForPoint", () => {
  it("AX・COR・SAG のどれでも、自分の法線で最近傍を選ぶ（全探索と一致）", () => {
    const p: Vec3 = [7.2, 13.9, 5.1];
    for (const st of [axial(20), coronal(20), sagittal(20)]) {
      const r = nearestSliceForPoint(st, p)!;
      expect(r.z).toBe(bruteNearest(st, p));
      expect(r.inRange).toBe(true);
    }
    // 具体値: AX z=5.1 → 2mm 間隔で z=4 または 6 のうち近い方 = 6（距離 0.9）。
    expect(nearestSliceForPoint(axial(20), p)!.z).toBe(3); // z=6 → 添字 3
    expect(nearestSliceForPoint(axial(20), p)!.distMm).toBeCloseTo(0.9, 9);
    // COR y=13.9 → 14 → 添字 7。SAG x=7.2 → 8 → 添字 4（距離 0.8）。
    expect(nearestSliceForPoint(coronal(20), p)!.z).toBe(7);
    expect(nearestSliceForPoint(sagittal(20), p)!.z).toBe(4);
  });

  it("斜位（45°傾いた法線）でも法線方向の距離で選ぶ", () => {
    const s = Math.SQRT1_2;
    const n: Vec3 = [0, s, s];
    const st: SliceSyncState = { index: 0, nZ: 5, ipps: Array.from({ length: 5 }, (_, i) => [0, i * 3 * s, i * 3 * s] as Vec3), normal: n };
    // 法線方向の位置は 0,3,6,9,12。点の法線成分 = 6.4 → 添字 2（距離 0.4）。
    const p: Vec3 = [50, 3.2 / s, 3.2 / s]; // dot = 6.4
    const r = nearestSliceForPoint(st, p)!;
    expect(r.z).toBe(2);
    expect(r.distMm).toBeCloseTo(0.4, 9);
  });

  it("範囲: 端から間隔の半分以内は範囲内、超えれば範囲外（負例）", () => {
    const st = axial(5, 0, 2); // z = 0..8
    expect(nearestSliceForPoint(st, [0, 0, -0.9])!.inRange).toBe(true);
    expect(nearestSliceForPoint(st, [0, 0, -1.1])!.inRange).toBe(false);
    expect(nearestSliceForPoint(st, [0, 0, 9.0])!.inRange).toBe(true);
    expect(nearestSliceForPoint(st, [0, 0, 9.5])!.inRange).toBe(false);
    expect(nearestSliceForPoint(st, [0, 0, 9.5])!.z).toBe(4);
  });

  it("不等間隔でも、間の点は範囲内で最近傍を選ぶ", () => {
    const zs = [0, 1, 5, 6, 12];
    const st: SliceSyncState = { index: 0, nZ: 5, ipps: zs.map((z) => [0, 0, z] as Vec3), normal: [0, 0, 1] };
    expect(nearestSliceForPoint(st, [0, 0, 3.4])!.z).toBe(2); // 5 が 1.6、1 が 2.4
    expect(nearestSliceForPoint(st, [0, 0, 3.4])!.inRange).toBe(true);
    expect(nearestSliceForPoint(st, [0, 0, 9.5])!.inRange).toBe(true); // 6 と 12 の間
    expect(nearestSliceForPoint(st, [0, 0, 14.9])!.inRange).toBe(true); // 端 12 から 2.9 ≤ 6/2
    expect(nearestSliceForPoint(st, [0, 0, 15.1])!.inRange).toBe(false);
  });

  it("IPP が一部欠けていても、ある方から選ぶ。全部無い・法線が無いなら null", () => {
    const st: SliceSyncState = { index: 0, nZ: 4, ipps: [null, [0, 0, 2], null, [0, 0, 6]], normal: [0, 0, 1] };
    expect(nearestSliceForPoint(st, [0, 0, 5])!.z).toBe(3);
    expect(nearestSliceForPoint({ ...st, ipps: [null, null] }, [0, 0, 0])).toBeNull();
    expect(nearestSliceForPoint({ ...st, normal: null }, [0, 0, 0])).toBeNull();
  });

  it("スライスが 1 枚だけのシリーズは、面の上にある点だけ範囲内", () => {
    const st = axial(1, 10);
    expect(nearestSliceForPoint(st, [3, 4, 10])!.inRange).toBe(true);
    expect(nearestSliceForPoint(st, [3, 4, 10.5])!.inRange).toBe(false);
  });
});

describe("projectOntoSlice", () => {
  it("点を表示中のスライスの面へ垂直に落とす（面内成分は変えない）", () => {
    const st = axial(10, 0, 2, 3); // 表示は z=6
    expect(projectOntoSlice(st, [1.5, -2.5, 9.9])).toEqual([1.5, -2.5, 6]);
  });
  it("IPP か法線が無ければ null", () => {
    expect(projectOntoSlice({ ...axial(3), normal: null }, [0, 0, 0])).toBeNull();
    expect(projectOntoSlice({ index: 0, nZ: 1, ipps: [null], normal: [0, 0, 1] }, [0, 0, 0])).toBeNull();
  });
});

/** 参加者を作る。applied に「動かされた z」が積まれる。 */
function tile(id: string, group: string, forUid: string, st: SliceSyncState, syncOn: boolean) {
  const state = { ...st };
  const applied: number[] = [];
  const unregister = registerCrossPointTile({
    id,
    group,
    forUid,
    getState: () => ({ ...state }),
    applyIndex: (z) => {
      state.index = z;
      applied.push(z);
    },
    syncOn: () => syncOn,
  });
  bindCrossPointViewport(`vp-${id}`, id);
  return { state, applied, unregister };
}

describe("pickCrossPoint（点の確定と他タイルへの伝播）", () => {
  it("AX で指すと、同じ患者・同じ座標系の COR・SAG が点を含むスライスへ移り、印は on になる", () => {
    const ax = tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true); // 表示は z=8
    const cor = tile("cor", "P1", "FOR1", coronal(20, 0, 2, 0), true);
    const sag = tile("sag", "P1", "FOR1", sagittal(20, 0, 2, 0), true);
    expect(pickCrossPoint("vp-ax", [7.2, 13.9, 123])).toBe(true); // 面外の z は表示中の面へ落ちる
    expect(getCrossPoint()!.p).toEqual([7.2, 13.9, 8]);
    expect(cor.applied).toEqual([7]); // y=13.9 → 14
    expect(sag.applied).toEqual([4]); // x=7.2 → 8
    expect(ax.applied).toEqual([]); // 指したタイル自身は動かさない
    expect(tileStatusFor("ax")).toEqual({ kind: "on" });
    expect(tileStatusFor("cor")).toEqual({ kind: "on" });
    expect(tileStatusFor("sag")).toEqual({ kind: "on" });
  });

  it("Sync OFF のタイルは、印の状態は出るがスライスは動かない（面外の距離つき）", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const cor = tile("cor", "P1", "FOR1", coronal(20, 0, 2, 0), false); // 表示は y=0
    pickCrossPoint("vp-ax", [7, 14, 8]);
    expect(cor.applied).toEqual([]);
    const s = tileStatusFor("cor");
    expect(s.kind).toBe("off");
    expect(s.kind === "off" && s.distMm).toBeCloseTo(14, 9);
  });

  it("範囲外の点では動かず、印は out（負例）", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const cor = tile("cor", "P1", "FOR1", coronal(10, 0, 2, 3), true); // y = 0..18
    pickCrossPoint("vp-ax", [0, 40, 8]);
    expect(cor.applied).toEqual([]);
    expect(tileStatusFor("cor")).toEqual({ kind: "out" });
  });

  it("別の患者のタイルは動かず、印も出ない（負例）", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const other = tile("cor", "P2", "FOR1", coronal(20, 0, 2, 0), true);
    pickCrossPoint("vp-ax", [7, 14, 8]);
    expect(other.applied).toEqual([]);
    expect(tileStatusFor("cor")).toEqual({ kind: "foreign", samePatient: false });
  });

  it("同じ患者でも FrameOfReference が違う・不明なら動かず、理由つき（負例）", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const diff = tile("cor", "P1", "FOR2", coronal(20, 0, 2, 0), true);
    const unknown = tile("sag", "P1", "", sagittal(20, 0, 2, 0), true);
    pickCrossPoint("vp-ax", [7, 14, 8]);
    expect(diff.applied).toEqual([]);
    expect(unknown.applied).toEqual([]);
    expect(tileStatusFor("cor")).toEqual({ kind: "foreign", samePatient: true });
    expect(tileStatusFor("sag")).toEqual({ kind: "foreign", samePatient: true });
  });

  it("指したタイルの FrameOfReference が不明なら、点を作らない", () => {
    tile("ax", "P1", "", axial(20, 0, 2, 4), true);
    expect(pickCrossPoint("vp-ax", [1, 2, 3])).toBe(false);
    expect(getCrossPoint()).toBeNull();
  });

  it("幾何の無いタイルは nogeom", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    tile("x", "P1", "FOR1", { index: 0, nZ: 3, ipps: [null, null, null], normal: null }, true);
    pickCrossPoint("vp-ax", [1, 2, 3]);
    expect(tileStatusFor("x")).toEqual({ kind: "nogeom" });
  });

  it("スライスを動かしたあと（面外へ出たとき）は off、戻せば on。消すと none", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const cor = tile("cor", "P1", "FOR1", coronal(20, 0, 2, 0), true);
    pickCrossPoint("vp-ax", [7, 14, 8]);
    expect(tileStatusFor("cor")).toEqual({ kind: "on" });
    cor.state.index = 2; // 利用者がスライスを送った（y=4）
    const off = tileStatusFor("cor");
    expect(off.kind === "off" && off.distMm).toBeCloseTo(10, 9);
    cor.state.index = 7;
    expect(tileStatusFor("cor")).toEqual({ kind: "on" });
    clearCrossPoint();
    expect(tileStatusFor("cor")).toEqual({ kind: "none" });
  });

  it("ドラッグ中に同じスライスのままなら applyIndex を繰り返し呼ばない", () => {
    tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    const cor = tile("cor", "P1", "FOR1", coronal(20, 0, 2, 0), true);
    pickCrossPoint("vp-ax", [7, 14.1, 8]);
    pickCrossPoint("vp-ax", [7.5, 14.4, 8]);
    pickCrossPoint("vp-ax", [8, 13.6, 8]);
    expect(cor.applied).toEqual([7]);
  });

  it("タイルの登録を解除すると、その点を指していたタイルなら点も消える", () => {
    const ax = tile("ax", "P1", "FOR1", axial(20, 0, 2, 4), true);
    pickCrossPoint("vp-ax", [7, 14, 8]);
    ax.unregister();
    expect(getCrossPoint()).toBeNull();
  });
});
