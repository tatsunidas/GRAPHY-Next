/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 3D ビューアの「骨を除く」の状態と操作（画面と外部からの操作の共通の入口）。
 *
 * <p>内腔の標本としきい値・守る血管を持ち、塊の計算（`boneRemoval.ts`）を画面に制御を返しながら回して、
 * 切り取り（{@link VolumeCutController}）に区間を渡す。座標の入出力は患者 LPS mm で、添字はここと下の層だけ。
 * 表示だけで、元の画像・キャッシュは変えない。
 */
import { worldToVoxel, type LabelVolume } from "../viewer/labelVolume";
import {
  BitMask,
  checkLumen,
  collectLumen,
  LUMEN_FLOOR_HU,
  LUMEN_NOISE_FACTOR,
  softTissueNoise,
  defaultLMaxMm,
  estimateBoneRemovalBytes,
  findInteriorAlongRay,
  planBoneRemoval,
  protectRegion,
  thresholdFromLumen,
  toRuns,
  withManualThreshold,
  type BoneThreshold,
  type Box,
} from "./boneRemoval";
import type { AppliedOp, VolumeCutController } from "./volumeCutController";
import { filterRuns, runsVoxels, type Runs } from "./volumeSculpt";
import { isBoneOp, type BoneOp } from "./volumeCutSet";

type V3 = [number, number, number];

/** 画面で拾った点と、視線の向き（どちらも患者座標）。 */
export interface BonePick {
  lps: V3;
  dir: V3;
}

export interface BoneHighlight {
  /** `sample` は血管の標本の場所（直交断面に断面が出る物体にする）、`removed` は除いた所。 */
  add(lv: LabelVolume, name: string, kind: "removed" | "sample"): string | null;
  remove(id: string): void;
  exists(id: string): boolean;
}

export interface BoneRemovalHost {
  cut: VolumeCutController;
  /** 表示値が HU そのものか。 */
  usable(): "ok" | "not-ct" | "calibrated";
  /** 作業に使ってよいメモリ（バイト）。 */
  budgetBytes(): number;
  highlight: BoneHighlight;
  highlightName(): string;
  sampleName(): string;
}

export interface BoneMessage {
  /** i18n のキー。 */
  key: string;
  vars?: Record<string, string | number>;
}

export interface BoneRemovalState {
  lumen: BoneThreshold | null;
  protects: number;
  /** 実行中の進み具合（0〜1）。実行中でなければ null。 */
  progress: number | null;
  message: BoneMessage | null;
  /** 除いた所を色で表示している物体の id。 */
  highlightId: string | null;
  /** 受け付けた血管の標本。`id` は色で表示している物体（外したら null）、`at` は直交断面の位置（各軸 0〜1）。 */
  sample: { id: string | null; at: V3 } | null;
}

/** 色の表示のメッシュ 1 面あたりのメモリ（`slabMesh` の実測 150〜600 バイトの上側）。 */
const HIGHLIGHT_BYTES_PER_FACE = 600;
const MB = 1024 * 1024;
const mb = (bytes: number) => Math.ceil(bytes / MB);

export class BoneRemovalController {
  private state: BoneRemovalState = { lumen: null, protects: 0, progress: null, message: null, highlightId: null, sample: null };
  private listeners = new Set<() => void>();
  private protectRuns: Runs[] = [];
  private nextId = 1;
  private cancelled = false;
  private highlightedOps: readonly AppliedOp[] | null = null;
  private sampleVolume: LabelVolume | null = null;

  constructor(private host: BoneRemovalHost) {
    // 元に戻す・やり直す・すべて戻すで除去が変わったら、色の表示も作り直す。
    host.cut.subscribe(() => this.syncHighlight());
  }

  get cut(): VolumeCutController {
    return this.host.cut;
  }

  getState = (): BoneRemovalState => this.state;

  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };

  private publish(patch: Partial<BoneRemovalState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  report(key: string, vars?: BoneMessage["vars"]): void {
    this.publish({ message: { key, vars } });
  }

  usable(): "ok" | "not-ct" | "calibrated" {
    return this.host.usable();
  }

  /** 作業メモリの見積もり（ボリューム全体を外接箱とした上限と、切る前の値の複製）とバジェット。 */
  memory(): { needMb: number; budgetMb: number; ok: boolean } {
    const need = estimateBoneRemovalBytes(this.cut.geom.dims, this.fullBox()) + this.copyBytes();
    const budget = this.host.budgetBytes();
    return { needMb: mb(need), budgetMb: Math.floor(budget / MB), ok: need <= budget };
  }

  removals(): (BoneOp & { voxels: number; volumeMl: number })[] {
    const voxelMl = this.voxelMl();
    return this.cut
      .getOps()
      .filter(isBoneOp)
      .map((op) => {
        const voxels = runsVoxels(op.runs);
        return { ...op, voxels, volumeMl: voxels * voxelMl };
      });
  }

  private voxelMl(): number {
    const s = this.cut.geom.spacing;
    return (s[0] * s[1] * s[2]) / 1000;
  }

  private fullBox(): Box {
    const [x1, y1, z1] = this.cut.geom.dims;
    return { x0: 0, x1, y0: 0, y1, z0: 0, z1 };
  }

  private copyBytes(): number {
    const [nx, ny, nz] = this.cut.geom.dims;
    return nx * ny * nz * 4;
  }

  /** 拾った点の添字座標（小数）と、視線の向き（添字の各軸の mm 成分）。ボリュームの外なら null。 */
  private toVoxel(pick: BonePick): { at: V3; dirMm: V3; index: number } | null {
    const geom = this.cut.geom;
    const [nx, ny, nz] = geom.dims;
    const at = worldToVoxel(geom, pick.lps) as V3;
    const [i, j, k] = at.map(Math.round);
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return null;
    const tip = worldToVoxel(geom, [pick.lps[0] + pick.dir[0], pick.lps[1] + pick.dir[1], pick.lps[2] + pick.dir[2]]);
    const dirMm = [0, 1, 2].map((a) => (tip[a] - at[a]) * geom.spacing[a]) as V3;
    return { at, dirMm, index: i + nx * (j + ny * k) };
  }

  private busy(): boolean {
    return this.state.progress !== null || this.cut.getState().progress !== null;
  }

  /** 画面が「処理中」を描けるように、重い同期処理の前に 1 回制御を返す。 */
  private async begin(): Promise<void> {
    this.cancelled = false;
    this.publish({ progress: 0, message: null });
    await new Promise((r) => setTimeout(r, 0));
  }

  /** generator を、画面に制御を返しながら最後まで回す。中止・別の操作の割り込みは null。 */
  private async drive<T>(steps: Generator<number, T>, version: number): Promise<T | null> {
    let step = steps.next();
    while (!step.done) {
      if (step.value > (this.state.progress ?? 0)) this.publish({ progress: step.value });
      await new Promise((r) => setTimeout(r, 0));
      if (this.cancelled) return null;
      if (this.cut.getState().version !== version) return null;
      step = steps.next();
    }
    return step.value;
  }

  private aborted(): void {
    this.report(this.cancelled ? "bone.msg.cancelled" : "bone.msg.interrupted");
  }

  cancel(): void {
    if (this.state.progress !== null) this.cancelled = true;
  }

  /** 血管の標本を取り、しきい値を決める。決められたら true。 */
  async setLumen(pick: BonePick): Promise<boolean> {
    if (this.busy() || this.usable() !== "ok") return false;
    const v = this.toVoxel(pick);
    if (!v) {
      this.report("bone.msg.outside");
      return false;
    }
    await this.begin();
    try {
      const { dims, spacing } = this.cut.geom;
      const data = this.cut.uncutData();
      this.dropSample();
      this.publish({ lumen: null });
      // 造影された内腔は縁の部分容積より明るいので、内側は拾った点の値以上の所だけから探す
      // （拾った点自身が必ず候補に残る。より明るい所が無ければ、拾った点から始まる）。
      const picked = data[v.index];
      const seed = findInteriorAlongRay(data, dims, spacing, v.at, v.dirMm, defaultLMaxMm(spacing), (x) => x >= picked) ?? v.index;
      const sample = collectLumen(data, dims, seed);
      if (!sample.ok) {
        this.report(sample.reason === "zero-variance" ? "bone.msg.zeroVariance" : "bone.msg.insufficient", { n: sample.n });
        return false;
      }
      const lumen = thresholdFromLumen(sample.values, data);
      const noise = softTissueNoise(data, dims);
      const rejected = checkLumen(lumen, noise);
      if (rejected) {
        const vars = { mean: Math.round(lumen.mean), sd: Math.round(lumen.sd) };
        if (rejected === "dim") this.report("bone.msg.lumenDim", { ...vars, lo: Math.round(lumen.mean - 3 * lumen.sd), floor: LUMEN_FLOOR_HU });
        else this.report("bone.msg.lumenUneven", { ...vars, noise: Math.round(noise!), k: LUMEN_NOISE_FACTOR });
        return false;
      }
      this.publish({ lumen });
      this.keepSample(sample.indices, seed);
      this.report("bone.msg.lumen");
      return true;
    } catch {
      this.report("bone.msg.failed");
      return false;
    } finally {
      this.publish({ progress: null });
    }
  }

  /** 標本のボクセルを外接箱のラベルにして色で出し、直交断面の位置を標本の中（起点に最も近い所）に合わせる。 */
  private keepSample(indices: Int32Array, seed: number): void {
    const { dims, spacing, origin, direction: d } = this.cut.geom;
    const [nx, ny] = dims;
    const ijk = (p: number): V3 => [p % nx, Math.floor(p / nx) % ny, Math.floor(p / (nx * ny))];
    const lo: V3 = [Infinity, Infinity, Infinity];
    const hi: V3 = [-Infinity, -Infinity, -Infinity];
    const s = ijk(seed);
    let nearest = s;
    let best = Infinity;
    for (const p of indices) {
      const q = ijk(p);
      let dist = 0;
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], q[a]);
        hi[a] = Math.max(hi[a], q[a]);
        dist += ((q[a] - s[a]) * spacing[a]) ** 2;
      }
      if (dist < best) {
        best = dist;
        nearest = q;
      }
    }
    const box = [0, 1, 2].map((a) => hi[a] - lo[a] + 1) as V3;
    const mask = new Uint8Array(box[0] * box[1] * box[2]);
    for (const p of indices) {
      const q = ijk(p);
      mask[q[0] - lo[0] + box[0] * (q[1] - lo[1] + box[1] * (q[2] - lo[2]))] = 1;
    }
    const corner = [0, 1, 2].map((a) => origin[a] + lo.reduce((sum, n, b) => sum + d[a * 3 + b] * n * spacing[b], 0)) as V3;
    this.sampleVolume = { geom: { ...this.cut.geom, dims: box, origin: corner }, data: mask, voxelMm3: this.voxelMl() * 1000 };
    const at = nearest.map((n, a) => (dims[a] > 1 ? n / (dims[a] - 1) : 0)) as V3;
    this.publish({ sample: { id: this.host.highlight.add(this.sampleVolume, this.host.sampleName(), "sample"), at } });
  }

  private dropSample(): void {
    const id = this.state.sample?.id;
    if (id && this.host.highlight.exists(id)) this.host.highlight.remove(id);
    this.sampleVolume = null;
    this.publish({ sample: null });
  }

  /** 標本の色の表示を出し入れする。 */
  setSampleShown(on: boolean): void {
    const sample = this.state.sample;
    if (!sample || !this.sampleVolume) return;
    if (sample.id && this.host.highlight.exists(sample.id)) this.host.highlight.remove(sample.id);
    this.publish({ sample: { ...sample, id: on ? this.host.highlight.add(this.sampleVolume, this.host.sampleName(), "sample") : null } });
  }

  setThreshold(T: number): void {
    if (this.busy() || !this.state.lumen || !Number.isFinite(T)) return;
    this.publish({ lumen: withManualThreshold(this.state.lumen, T), message: null });
  }

  private protectMask(): BitMask | null {
    if (this.protectRuns.length === 0) return null;
    const [nx, ny, nz] = this.cut.geom.dims;
    const mask = new BitMask(nx * ny * nz);
    for (const runs of this.protectRuns) {
      for (let r = 0; r < runs.length; r += 2) for (let i = runs[r]; i < runs[r] + runs[r + 1]; i++) mask.set(i);
    }
    return mask;
  }

  /**
   * 現在の T 以下で除いた所に含まれるか。T を下げた後は塊が広がり得るので、より高い T の除去は数えない。
   */
  private removedAt(T: number): (idx: number) => boolean {
    const lists = this.cut
      .getOps()
      .filter(isBoneOp)
      .filter((op) => op.bone.T <= T)
      .map((op) => op.runs);
    return (idx) => lists.some((runs) => {
      for (let r = 0; r < runs.length; r += 2) if (idx >= runs[r] && idx < runs[r] + runs[r + 1]) return true;
      return false;
    });
  }

  /** 拾った点の骨の塊を除く。新しく消えたボクセル数。除かなかったときは null（理由は message）、すでに除いていれば 0。 */
  async removeBone(pick: BonePick): Promise<number | null> {
    const lumen = this.state.lumen;
    if (this.busy() || !lumen || this.usable() !== "ok") return null;
    const v = this.toVoxel(pick);
    if (!v) {
      this.report("bone.msg.outside");
      return null;
    }
    if (!this.memory().ok) return null;
    await this.begin();
    try {
      const { dims, spacing } = this.cut.geom;
      const version = this.cut.getState().version;
      const data = this.cut.uncutData();
      const budgetBytes = this.host.budgetBytes() - this.copyBytes();
      const plan = await this.drive(
        planBoneRemoval(data, dims, spacing, { pickIdx: v.index, stats: lumen, protect: this.protectMask(), removed: this.removedAt(lumen.T), budgetBytes }),
        version,
      );
      if (!plan) {
        this.aborted();
        return null;
      }
      if (!plan.ok) {
        if (plan.reason === "already") {
          this.report("bone.msg.already");
          return 0;
        }
        if (plan.reason === "no-seed") this.report("bone.msg.noSeed", { v: Math.round(data[v.index]), T: lumen.T.toFixed(1) });
        else if (plan.reason === "edge-insufficient") this.report("bone.msg.edge", { n: plan.valid });
        else this.report("bone.msg.overBudget", { need: mb(plan.bytes + this.copyBytes()), budget: Math.floor(this.host.budgetBytes() / MB) });
        return null;
      }
      const { origin, direction: d } = this.cut.geom;
      const [nx, ny] = dims;
      const ijk = [plan.seedIdx % nx, Math.floor(plan.seedIdx / nx) % ny, Math.floor(plan.seedIdx / (nx * ny))];
      const seedMm = [0, 1, 2].map((a) => origin[a] + ijk.reduce((s, n, b) => s + d[a * 3 + b] * n * spacing[b], 0)) as V3;
      const n = this.cut.cutRuns({
        kind: "bone",
        runs: plan.runs,
        bone: {
          id: this.nextId,
          seedMm,
          T: lumen.T,
          rMm: plan.rMm,
          filledMl: plan.filledMl,
          protectedKept: plan.protectedKept,
          excludedRays: plan.excludedRays,
        },
      });
      if (n === null) {
        this.aborted();
        return null;
      }
      if (n === 0) {
        this.report("bone.msg.already");
        return 0;
      }
      this.nextId++;
      this.report("bone.msg.removed", { n: n.toLocaleString() });
      return n;
    } catch {
      this.report("bone.msg.failed");
      return null;
    } finally {
      this.publish({ progress: null });
    }
  }

  /** 血管を守る。すでに除いた所と重なれば、その分を戻す（この 1 回が元に戻す 1 手）。 */
  async protect(pick: BonePick): Promise<boolean> {
    const lumen = this.state.lumen;
    if (this.busy() || !lumen || this.usable() !== "ok") return false;
    const v = this.toVoxel(pick);
    if (!v) {
      this.report("bone.msg.outside");
      return false;
    }
    if (!this.memory().ok) return false;
    await this.begin();
    try {
      const { dims, spacing } = this.cut.geom;
      const version = this.cut.getState().version;
      const data = this.cut.uncutData();
      const lo = lumen.mean - 3 * lumen.sd;
      const inRange = (x: number) => x >= lo && x < lumen.T;
      const seed = findInteriorAlongRay(data, dims, spacing, v.at, v.dirMm, defaultLMaxMm(spacing), inRange);
      const region = seed === null ? null : await this.drive(protectRegion(data, dims, seed, lo, lumen.T), version);
      if (seed !== null && (this.cancelled || this.cut.getState().version !== version)) {
        this.aborted();
        return false;
      }
      if (!region) {
        this.report("bone.msg.notVessel", { v: Math.round(data[v.index]), lo: lo.toFixed(1), T: lumen.T.toFixed(1) });
        return false;
      }
      const runs = await this.drive(toRuns(region.mask, dims, this.fullBox()), version);
      if (!runs) {
        this.aborted();
        return false;
      }
      const next: AppliedOp[] = [];
      for (const op of this.cut.getOps()) {
        if (!isBoneOp(op)) {
          next.push(op);
          continue;
        }
        const kept = filterRuns(op.runs, (i) => !region.mask.get(i));
        const taken = runsVoxels(op.runs) - runsVoxels(kept);
        if (taken === 0) next.push(op);
        else if (kept.length) next.push({ ...op, runs: kept, bone: { ...op.bone, protectedKept: op.bone.protectedKept + taken } });
      }
      const before = this.protectRuns;
      const after = [...before, runs];
      const set = (list: Runs[]) => {
        this.protectRuns = list;
        this.publish({ protects: list.length });
      };
      const changed = this.cut.replaceOps(next, "boneProtect", { redo: () => set(after), undo: () => set(before) });
      if (!changed) {
        this.aborted();
        return false;
      }
      this.report("bone.msg.protected", { n: region.count.toLocaleString(), restored: changed.restored.toLocaleString() });
      return true;
    } catch {
      this.report("bone.msg.failed");
      return false;
    } finally {
      this.publish({ progress: null });
    }
  }

  /** 1 件だけ戻す。 */
  restore(id: number): void {
    if (this.busy()) return;
    const next = this.cut.getOps().filter((op) => !(isBoneOp(op) && op.bone.id === id));
    if (next.length !== this.cut.getOps().length) this.cut.replaceOps(next, "boneRestore");
    this.publish({ message: null });
  }

  /** 骨の除去をすべて戻す（投げ縄・ROI の切り取りは残す）。 */
  restoreAll(): void {
    if (this.busy()) return;
    const next = this.cut.getOps().filter((op) => !isBoneOp(op));
    if (next.length !== this.cut.getOps().length) this.cut.replaceOps(next, "boneRestore");
    this.publish({ message: null });
  }

  setHighlight(on: boolean): void {
    this.dropHighlight();
    if (!on) return;
    const ops = this.cut.getOps();
    const bone = ops.filter(isBoneOp);
    if (bone.length === 0) return;
    const geom = this.cut.geom;
    const [nx, ny, nz] = geom.dims;
    const budget = this.host.budgetBytes();
    const fail = (need: number) => this.report("bone.msg.highlightTooLarge", { need: mb(need), budget: Math.floor(budget / MB) });
    if (nx * ny * nz > budget) return fail(nx * ny * nz);
    const data = new Uint8Array(nx * ny * nz);
    for (const { runs } of bone) for (let r = 0; r < runs.length; r += 2) data.fill(1, runs[r], runs[r] + runs[r + 1]);
    const need = data.length + exposedFaces(data, geom.dims) * HIGHLIGHT_BYTES_PER_FACE;
    if (need > budget) return fail(need);
    const id = this.host.highlight.add({ geom, data, voxelMm3: this.voxelMl() * 1000 }, this.host.highlightName(), "removed");
    if (!id) return;
    this.highlightedOps = ops;
    this.publish({ highlightId: id });
  }

  private dropHighlight(): void {
    const id = this.state.highlightId;
    if (!id) return;
    if (this.host.highlight.exists(id)) this.host.highlight.remove(id);
    this.highlightedOps = null;
    this.publish({ highlightId: null });
  }

  private syncHighlight(): void {
    const id = this.state.highlightId;
    if (!id || this.cut.getOps() === this.highlightedOps) return;
    // 物体の一覧で消されていたら、作り直さずに切る。
    this.setHighlight(this.host.highlight.exists(id));
  }
}

/** 前景の、背景（またはボリュームの外）に面した面の数。 */
function exposedFaces(data: Uint8Array, [nx, ny, nz]: readonly [number, number, number]): number {
  let faces = 0;
  const nxy = nx * ny;
  for (let k = 0, n = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, n++) {
        if (!data[n]) continue;
        if (i === 0 || !data[n - 1]) faces++;
        if (i === nx - 1 || !data[n + 1]) faces++;
        if (j === 0 || !data[n - nx]) faces++;
        if (j === ny - 1 || !data[n + nx]) faces++;
        if (k === 0 || !data[n - nxy]) faces++;
        if (k === nz - 1 || !data[n + nxy]) faces++;
      }
  return faces;
}
