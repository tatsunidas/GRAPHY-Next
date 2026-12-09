/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 表示中のボリュームの投げ縄切り取り（画面と外部からの操作の共通の入口）。
 *
 * <p>表示用の画素の配列だけを書き換える。元の値はキャッシュ側から読み、校正の倍率を掛けて戻す。
 * 切った所には元の値域の端を書く（既定は最小値。最小値投影のときは最大値）。
 */
import type { VolumeGeom } from "../viewer/labelVolume";
import { getUndoSnapshot, record, undo } from "./undoStore";
import { makeLassoTest, type CutMode, type ScreenMap } from "./volumeCut";
import { fillRuns, restoreRuns, runsVoxels, VolumeSculpt, type Runs } from "./volumeSculpt";
import { toLpsMap, toVoxelMap, type CutOp, type LassoOp } from "./volumeCutSet";

type Data = { length: number; [i: number]: number; slice(): Data };

export interface VolumeCutHost {
  geom: VolumeGeom;
  voxelMm3: number;
  /** いま描画に使っている配列。 */
  getData(): Data;
  setData(data: Data): void;
  /** 元の画素（校正の倍率を掛ける前）の 1 点。 */
  original(index: number): number;
  /** キャッシュ側が配列そのものを持っているかを調べるための、キャッシュ側の配列。 */
  sourceArray(): unknown;
  scale(): number;
  /** 画素を書き換えたあとの再描画。 */
  commit(): void;
}

export interface VolumeCutState {
  cuts: number;
  voxels: number;
  volumeMl: number;
  /** 実行中の進み具合（0〜1）。実行中でなければ null。 */
  progress: number | null;
  /** 画素が変わるたびに増える（別の描画の作り直し用）。 */
  version: number;
}

export type CutFill = "min" | "max";

/** 履歴の見出し。ROI のカットなど、ほかの操作と区別できる名前にする。 */
const LABEL = {
  inside: "Volume cut (inside)",
  outside: "Volume cut (outside)",
  maskInside: "Volume cut (mask inside)",
  maskOutside: "Volume cut (mask outside)",
  reset: "Volume cuts reset", applied: "Volume cuts applied",
} as const;

export class VolumeCutController {
  private sculpt: VolumeSculpt;
  private owned: Data | null = null;
  /** 元の値域（校正の倍率を掛ける前）。最初の切り取りの前に読む。 */
  private range: [number, number] | null = null;
  private fill: CutFill = "min";
  /** いまかかっている切り取り（患者座標）。元に戻した分は含まない。 */
  private ops: CutOp[] = [];
  private listeners = new Set<() => void>();
  private revision = 0;
  private state: VolumeCutState = { cuts: 0, voxels: 0, volumeMl: 0, progress: null, version: 0 };

  constructor(private host: VolumeCutHost) {
    this.sculpt = new VolumeSculpt(host.geom.dims);
  }

  getState = (): VolumeCutState => this.state;

  get geom(): VolumeGeom {
    return this.host.geom;
  }

  getOps = (): CutOp[] => this.ops;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private publish(patch: Partial<VolumeCutState>): void {
    const voxels = this.sculpt.removedCount;
    this.state = { ...this.state, voxels, volumeMl: (voxels * this.host.voxelMm3) / 1000, cuts: this.ops.length, ...patch };
    this.listeners.forEach((l) => l());
  }

  /**
   * 切る。戻り値は新しく消えたボクセル数。計算の途中で別の操作（元に戻すなど）が入ったら null。
   * 何も消えなければ履歴に積まない。
   */
  async cut(map: ScreenMap, polygon: [number, number][], mode: CutMode): Promise<number | null> {
    if (this.state.progress !== null || polygon.length < 3) return null;
    this.publish({ progress: 0 });
    try {
      const start = this.revision;
      const steps = this.sculpt.plan(map, makeLassoTest(polygon), mode);
      let step = steps.next();
      while (!step.done) {
        this.publish({ progress: step.value });
        await new Promise((r) => setTimeout(r, 0));
        if (this.revision !== start) return null;
        step = steps.next();
      }
      const runs = step.value;
      const n = runsVoxels(runs);
      if (n === 0) return 0;
      const before = this.ops;
      const after: CutOp[] = [...before, { mode, map: toLpsMap(map, this.host.geom), polygon }];
      this.apply(runs, true, after);
      record({ label: LABEL[mode], undo: () => this.apply(runs, false, before), redo: () => this.apply(runs, true, after) });
      return n;
    } finally {
      this.publish({ progress: null });
    }
  }

  /**
   * 3D の ROI（表示格子に引き直したマスク）の内側または外側を切る。戻り値は新しく消えたボクセル数。
   * 計算の途中で別の操作が入ったら null。何も消えなければ履歴に積まない。
   */
  async cutMask(mask: ArrayLike<number>, mode: CutMode, source: "roi"): Promise<number | null> {
    const [nx, ny, nz] = this.host.geom.dims;
    if (this.state.progress !== null || mask.length !== nx * ny * nz) return null;
    this.publish({ progress: 0 });
    try {
      const start = this.revision;
      const steps = this.sculpt.planMask(mask, mode);
      let step = steps.next();
      while (!step.done) {
        this.publish({ progress: step.value });
        await new Promise((r) => setTimeout(r, 0));
        if (this.revision !== start) return null;
        step = steps.next();
      }
      const runs = step.value;
      const n = runsVoxels(runs);
      if (n === 0) return 0;
      const before = this.ops;
      const after: CutOp[] = [...before, { kind: "mask", source, mode }];
      this.apply(runs, true, after);
      record({ label: mode === "inside" ? LABEL.maskInside : LABEL.maskOutside, undo: () => this.apply(runs, false, before), redo: () => this.apply(runs, true, after) });
      return n;
    } finally {
      this.publish({ progress: null });
    }
  }

  /**
   * 保存してあった切り取りを順にかける（今の切り取りに足す）。履歴は 1 手。戻り値は新しく消えたボクセル数。
   * 途中で別の操作が入ったら、かけた分を戻して null。
   */
  async applySet(cuts: LassoOp[]): Promise<number | null> {
    if (this.state.progress !== null || cuts.length === 0) return null;
    this.publish({ progress: 0 });
    const done: Runs[] = [];
    const rollback = () => done.forEach((runs) => this.sculpt.mark(runs, false));
    try {
      const start = this.revision;
      for (let n = 0; n < cuts.length; n++) {
        const steps = this.sculpt.plan(toVoxelMap(cuts[n].map, this.host.geom), makeLassoTest(cuts[n].polygon), cuts[n].mode);
        let step = steps.next();
        while (!step.done) {
          this.publish({ progress: (n + step.value) / cuts.length });
          await new Promise((r) => setTimeout(r, 0));
          if (this.revision !== start) {
            // 画素はまだ書いていないので、印を外すだけでよい。
            rollback();
            return null;
          }
          step = steps.next();
        }
        // 次の切り取りが同じボクセルを数えないように、印だけ先に付ける。
        this.sculpt.mark(step.value, true);
        done.push(step.value);
      }
      const runs = concatRuns(done);
      const count = runsVoxels(runs);
      if (count === 0) return 0;
      const before = this.ops;
      const after = [...before, ...cuts];
      this.apply(runs, true, after);
      record({ label: LABEL.applied, undo: () => this.apply(runs, false, before), redo: () => this.apply(runs, true, after) });
      return count;
    } catch (e) {
      rollback();
      throw e;
    } finally {
      this.publish({ progress: null });
    }
  }

  /** すべて戻す（これも 1 手として元に戻せる）。 */
  reset(): void {
    if (this.state.progress !== null || this.sculpt.removedCount === 0) return;
    const runs = this.sculpt.removedRuns();
    const before = this.ops;
    this.apply(runs, false, []);
    record({ label: LABEL.reset, undo: () => this.apply(runs, true, before), redo: () => this.apply(runs, false, []) });
  }

  /** 直近の操作がボリュームの切り取り（またはすべて戻す）のときだけ、1 手戻す。 */
  undoLast(): boolean {
    const label = getUndoSnapshot().undoLabel;
    if (this.state.progress !== null || !Object.values(LABEL).some((l) => l === label)) return false;
    undo();
    return true;
  }

  setFill(fill: CutFill): void {
    if (fill === this.fill) return;
    this.fill = fill;
    this.refill();
  }

  /** 画素を取り直したあと（校正の読み直し）に、切った所を書き直す。 */
  refill(): void {
    if (this.sculpt.removedCount === 0) return;
    fillRuns(this.sculpt.removedRuns(), this.ownData(), this.fillValue());
    this.committed({});
  }

  /** 切る前の値の配列（表面の値の色分け用）。切っていなければ描画中の配列そのもの。 */
  uncutData(): Data {
    if (this.sculpt.removedCount === 0) return this.host.getData();
    const copy = this.host.getData().slice();
    const scale = this.host.scale();
    restoreRuns(this.sculpt.removedRuns(), copy, (i) => this.host.original(i) * scale);
    return copy;
  }

  private apply(runs: Runs, removed: boolean, ops: CutOp[]): void {
    this.ops = ops;
    const data = this.ownData();
    if (removed) {
      const value = this.fillValue();
      this.sculpt.mark(runs, true);
      fillRuns(runs, data, value);
    } else {
      const scale = this.host.scale();
      this.sculpt.mark(runs, false);
      restoreRuns(runs, data, (i) => this.host.original(i) * scale);
    }
    this.committed({});
  }

  private committed(patch: Partial<VolumeCutState>): void {
    this.revision++;
    this.host.commit();
    this.publish({ ...patch, version: this.state.version + 1 });
  }

  /** 書き換えてよい配列。描画の配列がキャッシュのものと同じなら、先に複製して差し替える。 */
  private ownData(): Data {
    const data = this.host.getData();
    if (data === this.owned) return data;
    const own = (data as unknown) === this.host.sourceArray() ? data.slice() : data;
    if (own !== data) this.host.setData(own);
    this.owned = own;
    return own;
  }

  private fillValue(): number {
    if (!this.range) {
      const data = this.host.getData();
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < data.length; i++) {
        const v = data[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      const s = this.host.scale();
      this.range = [lo / s, hi / s];
    }
    return this.range[this.fill === "max" ? 1 : 0] * this.host.scale();
  }
}

function concatRuns(list: Runs[]): Runs {
  const out = new Int32Array(list.reduce((n, r) => n + r.length, 0));
  let at = 0;
  for (const r of list) {
    out.set(r, at);
    at += r.length;
  }
  return out;
}
