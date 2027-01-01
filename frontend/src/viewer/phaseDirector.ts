/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 時相の切替と再生の進行役（3D ビューア・MPR・Slicer で共通）（描画・キャッシュは `deps` を通して触る）。
 *
 * <p>切り替えは、次の時相のボリュームを用意し、格子が今の時相と厳密に一致するのを確かめてから、画素だけを入れ替える。
 * 一致しなければ入れ替えない（補間しない）。画素から作った物（シーンの物体・計測・内視鏡の経路・骨除去）があるときは、
 * 利用者が破棄に同意した（`discard`）ときだけ変える。全時相を保持できるときだけ再生できる。
 */
import type { VolumeGeom } from "./labelVolume";
import { nextDelayMs, PlaybackMeter } from "./playbackMeter";
import { gridDiff, nextPhase, type GridDiff, type PhaseSource } from "./phaseVolumes";

export interface PhaseBlockers {
  /** 件数の合計（0 なら破棄は要らない）。 */
  total: number;
  objects: number;
  measurements: number;
  bone: boolean;
}

export interface PhaseDirectorDeps {
  sources: PhaseSource[];
  startIndex: number;
  /** 全時相を保持するか（`phaseHoldPlan` の結果）。 */
  hold: boolean;
  /** その時相のボリュームを（無ければ）作ってキャッシュに置く。ボリューム ID を返す。 */
  ensure(index: number): Promise<string>;
  /** キャッシュのボリュームから、描画用の画素と格子を読む。読めなければ null。 */
  read(volumeId: string): { values: ArrayLike<number>; geom: VolumeGeom } | null;
  /** いま表示している格子。 */
  currentGeom(): VolumeGeom | null;
  /** 画素を入れ替え、切り取りを掛け直し、表示の参照（ボリューム ID・見出し・深さの対応）を更新する。 */
  /** 非同期でもよい（切替の完了として待つ）。 */
  apply(index: number, volumeId: string, values: ArrayLike<number>): unknown;
  /** 保持しないとき、使い終わったボリュームをキャッシュから外す。 */
  release(volumeId: string): void;
  blockers(): PhaseBlockers;
  /** 画素から作った物を捨てる。 */
  discard(): void;
  /** 時計（ms）。再生の周期と実際の速さの測定に使う。既定は performance.now。 */
  now?(): number;
}

export type PhaseFailure =
  | { ok: false; reason: "busy" | "range" | "failed" }
  | { ok: false; reason: "blocked"; blockers: PhaseBlockers }
  | { ok: false; reason: "grid-mismatch"; diff: GridDiff[] };

export type PhaseResult = { ok: true; index: number } | PhaseFailure;

export interface PhaseState {
  index: number;
  count: number;
  busy: boolean;
  playing: boolean;
  /** 全時相を保持する設定か。 */
  hold: boolean;
  /** 先読みで作り終えた数（保持するときだけ増える）。 */
  loaded: number;
  preloading: boolean;
  /** 再生中の実際の速さ（fps）。測れていない間と停止中は null。 */
  actualFps: number | null;
  /** 最後に失敗した理由（成功で消える）。 */
  failure: PhaseFailure["reason"] | null;
}

export class PhaseDirector {
  private state: PhaseState;
  private ids = new Map<number, string>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private preloadStarted = false;
  private fps = 8;
  private meter = new PlaybackMeter();
  private now = (): number => (this.deps.now ? this.deps.now() : performance.now());

  constructor(private deps: PhaseDirectorDeps) {
    this.state = { index: deps.startIndex, count: deps.sources.length, busy: false, playing: false, hold: deps.hold, loaded: 0, preloading: false, actualFps: null, failure: null };
  }

  getState = (): PhaseState => this.state;
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  private set(patch: Partial<PhaseState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** 起動時の時相のボリューム ID を知らせる（保持しないとき、起動時の時相は外さない）。 */
  setStartVolume(volumeId: string): void {
    this.ids.set(this.deps.startIndex, volumeId);
  }

  /** 時相を変える。`discard` が偽で、画素から作った物があれば変えずに `blocked` を返す。 */
  async goTo(index: number, opts: { discard?: boolean; keepPlaying?: boolean } = {}): Promise<PhaseResult> {
    if (!opts.keepPlaying) this.stop();
    if (!Number.isInteger(index) || index < 0 || index >= this.state.count) return this.fail({ ok: false, reason: "range" });
    if (this.state.busy) return { ok: false, reason: "busy" };
    if (index === this.state.index) return { ok: true, index };
    const blockers = this.deps.blockers();
    if (blockers.total > 0 && !opts.discard) return this.fail({ ok: false, reason: "blocked", blockers });
    this.set({ busy: true });
    try {
      let volumeId: string;
      try {
        volumeId = await this.deps.ensure(index);
      } catch {
        return this.fail({ ok: false, reason: "failed" });
      }
      const next = this.deps.read(volumeId);
      const cur = this.deps.currentGeom();
      if (!next || !cur) return this.fail({ ok: false, reason: "failed" });
      const diff = gridDiff(cur, next.geom);
      if (diff.length > 0) {
        if (!this.state.hold) this.deps.release(volumeId);
        return this.fail({ ok: false, reason: "grid-mismatch", diff });
      }
      if (blockers.total > 0) this.deps.discard();
      const previous = this.state.index;
      this.ids.set(index, volumeId);
      try {
        await this.deps.apply(index, volumeId, next.values);
      } catch {
        return this.fail({ ok: false, reason: "failed" });
      }
      if (!this.state.hold && previous !== this.deps.startIndex) {
        const old = this.ids.get(previous);
        if (old) this.deps.release(old);
        this.ids.delete(previous);
      }
      this.set({ index, failure: null });
      return { ok: true, index };
    } finally {
      this.set({ busy: false });
    }
  }

  private fail<T extends PhaseFailure>(f: T): T {
    this.set({ failure: f.reason });
    return f;
  }

  /** 全時相を順に作ってキャッシュに置く（保持するときだけ）。利用者が最初に時相を操作したときに始める。 */
  async preload(): Promise<void> {
    if (!this.state.hold || this.preloadStarted) return;
    this.preloadStarted = true;
    this.set({ preloading: true, loaded: 0 });
    let loaded = 0;
    try {
      for (let i = 0; i < this.state.count; i++) {
        if (i !== this.deps.startIndex) {
          const id = await this.deps.ensure(i);
          this.ids.set(i, id);
        }
        loaded++;
        this.set({ loaded });
      }
    } catch {
      this.set({ failure: "failed" });
    } finally {
      this.set({ preloading: false });
    }
  }

  /** 画素から作った物の件数（再生の可否の表示用）。 */
  blockersTotal(): number {
    return this.deps.blockers().total;
  }

  get canPlay(): boolean {
    return this.state.hold && !this.state.preloading && this.state.loaded >= this.state.count && this.state.count >= 2;
  }

  /** 再生。保持していない・先読み前・破棄が要る物があるときは始めない。 */
  play(fps: number): boolean {
    if (!this.canPlay || this.state.playing || this.deps.blockers().total > 0 || !(fps > 0)) return false;
    this.fps = fps;
    this.meter = new PlaybackMeter();
    this.set({ playing: true, actualFps: null });
    this.schedule();
    return true;
  }

  setFps(fps: number): void {
    if (fps > 0) this.fps = fps;
  }

  private schedule(delayMs: number = 1000 / this.fps): void {
    this.timer = setTimeout(() => void this.tick(), delayMs);
  }

  private async tick(): Promise<void> {
    this.timer = null;
    if (!this.state.playing) return;
    const next = nextPhase(this.state.index, this.state.count, true);
    if (next === null) return this.stop();
    const started = this.now();
    const r = await this.goTo(next, { keepPlaying: true });
    if (!this.state.playing) return;
    if (!r.ok && r.reason !== "busy") return this.stop();
    const done = this.now();
    if (r.ok) {
      this.meter.record(done);
      this.set({ actualFps: this.meter.fps() });
    }
    // 切替の開始から 1 周期にそろえる（切替が終わってから待つと、設定より必ず遅くなる）。
    this.schedule(nextDelayMs(this.fps, done - started));
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.state.playing) this.set({ playing: false, actualFps: null });
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }
}
