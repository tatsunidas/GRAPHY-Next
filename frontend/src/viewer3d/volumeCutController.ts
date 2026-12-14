/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 表示中のボリュームの切り取り（投げ縄・ROI・骨の除去。画面と外部からの操作の共通の入口）。
 *
 * <p>表示用の画素の配列だけを書き換える。元の値はキャッシュ側から読み、校正の倍率を掛けて戻す。
 * 切った所には元の値域の端を書く（既定は最小値。最小値投影のときは最大値）。
 */
import type { VolumeGeom } from "../viewer/labelVolume";
import { getUndoSnapshot, record, undo } from "./undoStore";
import { makeLassoTest, type CutMode, type ScreenMap } from "./volumeCut";
import { fillRuns, restoreRuns, runsVoxels, VolumeSculpt, type Runs } from "./volumeSculpt";
import { isBoneOp, toLpsMap, toVoxelMap, type BoneOp, type CutOp, type LassoOp, type MaskOp } from "./volumeCutSet";

type Data = { length: number; [i: number]: number; slice(): Data };

/** かけた切り取り。どれも、かけた範囲を持つ（残す操作を合わせ直せるように）。 */
export type AppliedOp = CutOp & { runs: Runs };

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
  seg: "Volume cut (DICOM SEG)",
  maskOutside: "Volume cut (mask outside)",
  reset: "Volume cuts reset", applied: "Volume cuts applied",
  bone: "Volume cut (bone)", boneRestore: "Volume cut (bone restored)", boneProtect: "Volume cut (bone protect)",
} as const;

export class VolumeCutController {
  private sculpt: VolumeSculpt;
  private owned: Data | null = null;
  /** 元の値域（校正の倍率を掛ける前）。最初の切り取りの前に読む。 */
  private range: [number, number] | null = null;
  private fill: CutFill = "min";
  /** いまかかっている切り取り（患者座標）。元に戻した分は含まない。 */
  private ops: AppliedOp[] = [];
  /** 比較のために、切った所へ一時的に元の値を書いている。 */
  private preview = false;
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

  getOps = (): AppliedOp[] => this.ops;
  getOpsCount = (): number => this.ops.length;

  /**
   * スライス k で消えているボクセルの面（rows×cols。1＝消えている）。全体の配列は作らない。
   * 投げ縄・ROI・骨の全操作の和集合。前景が 1 つも無ければ null。
   */
  removedSlice(k: number): Uint8Array | null {
    const [nx, ny, nz] = this.host.geom.dims;
    if (k < 0 || k >= nz) return null;
    const out = new Uint8Array(nx * ny);
    const base = k * nx * ny;
    let any = false;
    for (let i = 0; i < out.length; i++) {
      if (this.sculpt.isRemoved(base + i)) {
        out[i] = 1;
        any = true;
      }
    }
    return any ? out : null;
  }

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
      // かけた範囲の全体を求める（切り済みを除くのは後で）。
      const steps = new VolumeSculpt(this.host.geom.dims).plan(map, makeLassoTest(polygon), mode);
      let step = steps.next();
      while (!step.done) {
        this.publish({ progress: step.value });
        await new Promise((r) => setTimeout(r, 0));
        if (this.revision !== start) return null;
        step = steps.next();
      }
      const runs = this.sculpt.pending(step.value);
      const n = runsVoxels(runs);
      if (n === 0) return 0;
      const before = this.ops;
      const after: AppliedOp[] = [...before, { mode, map: toLpsMap(map, this.host.geom), polygon, runs: step.value }];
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
  async cutMask(mask: ArrayLike<number>, mode: CutMode, source: "roi" | "seg"): Promise<number | null> {
    const [nx, ny, nz] = this.host.geom.dims;
    if (this.state.progress !== null || mask.length !== nx * ny * nz) return null;
    this.publish({ progress: 0 });
    try {
      const start = this.revision;
      const steps = new VolumeSculpt(this.host.geom.dims).planMask(mask, mode);
      let step = steps.next();
      while (!step.done) {
        this.publish({ progress: step.value });
        await new Promise((r) => setTimeout(r, 0));
        if (this.revision !== start) return null;
        step = steps.next();
      }
      const runs = this.sculpt.pending(step.value);
      const n = runsVoxels(runs);
      if (n === 0) return 0;
      const before = this.ops;
      const after: AppliedOp[] = [...before, { kind: "mask", source, mode, runs: step.value }];
      this.apply(runs, true, after);
      record({ label: source === "seg" ? LABEL.seg : mode === "inside" ? LABEL.maskInside : LABEL.maskOutside, undo: () => this.apply(runs, false, before), redo: () => this.apply(runs, true, after) });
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
    const applied: AppliedOp[] = [];
    const rollback = () => done.forEach((runs) => this.sculpt.mark(runs, false));
    try {
      const start = this.revision;
      for (let n = 0; n < cuts.length; n++) {
        const steps = new VolumeSculpt(this.host.geom.dims).plan(toVoxelMap(cuts[n].map, this.host.geom), makeLassoTest(cuts[n].polygon), cuts[n].mode);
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
        const fresh = this.sculpt.pending(step.value);
        this.sculpt.mark(fresh, true);
        done.push(fresh);
        applied.push({ ...cuts[n], runs: step.value });
      }
      const runs = concatRuns(done);
      const count = runsVoxels(runs);
      if (count === 0) return 0;
      const before = this.ops;
      const after = [...before, ...applied];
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

  /**
   * 求めてある区間を切る（骨の除去）。まだ切っていない分だけを消す。履歴は 1 手。
   * 新しく消えたボクセル数（0 なら何もしない）。ほかの操作の実行中は null。
   */
  cutRuns(op: BoneOp | MaskOp): number | null {
    if (this.state.progress !== null) return null;
    const runs = this.sculpt.pending(op.runs);
    const n = runsVoxels(runs);
    if (n === 0) return 0;
    const before = this.ops;
    const after: AppliedOp[] = [...before, op];
    this.apply(runs, true, after);
    record({ label: op.kind === "bone" ? LABEL.bone : LABEL.maskInside, undo: () => this.apply(runs, false, before), redo: () => this.apply(runs, true, after) });
    return n;
  }

  /**
   * 切り取りの列を差し替える（1 件だけ戻す・守る血管の分を戻す）。残る操作の範囲を合わせ直し、
   * 変わった所だけを書き換える。履歴は 1 手。`side` は同じ 1 手で一緒に戻す・やり直す状態。
   * ほかの操作の実行中は null。
   */
  replaceOps(
    next: AppliedOp[],
    kind: "boneRestore" | "boneProtect",
    side?: { redo: () => void; undo: () => void },
  ): { removed: number; restored: number } | null {
    if (this.state.progress !== null) return null;
    const wanted = new VolumeSculpt(this.host.geom.dims);
    for (const op of next) wanted.mark(op.runs, true);
    const remove = this.sculpt.pending(wanted.removedRuns());
    const restore = wanted.pending(this.sculpt.removedRuns());
    const before = this.ops;
    const redo = () => {
      side?.redo();
      this.swap(remove, restore, next);
    };
    redo();
    record({
      label: LABEL[kind],
      redo,
      undo: () => {
        side?.undo();
        this.swap(restore, remove, before);
      },
    });
    return { removed: runsVoxels(remove), restored: runsVoxels(restore) };
  }

  /** 押している間だけ元の値を見せる（切った印と履歴は変えない）。 */
  setPreview(on: boolean): void {
    if (on === this.preview || (on && this.sculpt.removedCount === 0)) return;
    this.preview = on;
    if (this.sculpt.removedCount === 0) return;
    const data = this.ownData();
    const runs = this.sculpt.removedRuns();
    if (on) {
      const scale = this.host.scale();
      restoreRuns(runs, data, (i) => this.host.original(i) * scale);
    } else {
      fillRuns(runs, data, this.fillValue());
    }
    this.committed({});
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
    if (this.sculpt.removedCount === 0 || this.preview) return;
    fillRuns(this.sculpt.removedRuns(), this.ownData(), this.fillValue());
    this.committed({});
  }

  /**
   * 時相が変わって、描画の配列が別の時相の画素に入れ替わったあとに呼ぶ（格子は同じ）。
   * 切り取りは患者座標の範囲なので新しい画素にそのまま掛け直し、骨の除去（元の画素から作った物）は外す。
   * 戻り値は外した骨の操作の数。外したときは、履歴が古い操作を指すので、呼び出し側で履歴を消す。
   * 実行中（`progress` が null でない）は何もせず 0 を返す。
   */
  rebase(): number {
    if (this.state.progress !== null) return 0;
    const keep = this.ops.filter((op) => !isBoneOp(op));
    const dropped = this.ops.length - keep.length;
    this.owned = null;
    this.range = null;
    this.preview = false;
    this.sculpt = new VolumeSculpt(this.host.geom.dims);
    for (const op of keep) this.sculpt.mark(op.runs, true);
    this.ops = keep;
    if (this.sculpt.removedCount > 0) fillRuns(this.sculpt.removedRuns(), this.ownData(), this.fillValue());
    this.committed({});
    return dropped;
  }

  /** 切る前の値の配列（表面の値の色分け用）。切っていなければ描画中の配列そのもの。 */
  uncutData(): Data {
    if (this.sculpt.removedCount === 0) return this.host.getData();
    const copy = this.host.getData().slice();
    const scale = this.host.scale();
    restoreRuns(this.sculpt.removedRuns(), copy, (i) => this.host.original(i) * scale);
    return copy;
  }

  private apply(runs: Runs, removed: boolean, ops: AppliedOp[]): void {
    const none = new Int32Array(0);
    this.swap(removed ? runs : none, removed ? none : runs, ops);
  }

  /** `remove` を切り、`restore` を戻して、列を `ops` にする。比較中は切った印だけを付け、画素は元のままにする。 */
  private swap(remove: Runs, restore: Runs, ops: AppliedOp[]): void {
    this.ops = ops;
    const data = this.ownData();
    if (remove.length) {
      const value = this.fillValue();
      this.sculpt.mark(remove, true);
      if (!this.preview) fillRuns(remove, data, value);
    }
    if (restore.length) {
      const scale = this.host.scale();
      this.sculpt.mark(restore, false);
      restoreRuns(restore, data, (i) => this.host.original(i) * scale);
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
