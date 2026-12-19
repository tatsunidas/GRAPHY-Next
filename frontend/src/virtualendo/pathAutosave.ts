/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/**
 * 経路の一式の自動保存と、開いたときの読み込み（シリーズごと。standalone）。
 * 編集が止まって 1 秒で保存する。版が違う（別の窓が先に保存した）ときは保存せず、利用者に選ばせる（読み直す／この窓の内容で上書き）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { HttpError } from "../http";
import { fetchEndoPaths, saveEndoPaths } from "./pathApi";
import { buildPathDoc, parsePathDoc, refuseReason, type PathDocTarget } from "./pathFile";
import { getPaths, loadPaths, subscribePaths, toSeeds, updatePaths, type PathSeed } from "./pathStore";

export type SaveStatus = "off" | "loading" | "idle" | "saved" | "saving" | "conflict" | "error" | "unreadable";
export interface PathAutosave {
  status: SaveStatus;
  /** 失敗の中身（サーバの文）。 */
  detail: string;
  /** 保存してある内容で、この窓を置き換える。 */
  reload: () => void;
  /** この窓の内容で、保存してある内容を置き換える。 */
  overwrite: () => void;
  /** 失敗した読み込み・保存を、もう一度試す。 */
  retry: () => void;
}
export const AUTOSAVE_DELAY_MS = 1000;
const key = (seeds: PathSeed[]): string => JSON.stringify(seeds);
const EMPTY_KEY = key(toSeeds(loadPaths([])));

export function usePathAutosave(target: PathDocTarget | null, enabled: boolean): PathAutosave {
  const [status, setStatus] = useState<SaveStatus>(enabled ? "loading" : "off");
  const [detail, setDetail] = useState("");
  const version = useRef<number | null>(null);
  /** 保存してある内容（これと同じなら送らない）。null は、まだ読めていない。 */
  const savedKey = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const busy = useRef(false);
  /** 版の食い違い・読めない保存のあいだは、自動では送らない。 */
  const held = useRef(false);
  const scheduleRef = useRef<() => void>(() => undefined);
  /** 読み込みに失敗したまま（再試行は、読み込みからやり直す）。 */
  const loadFailed = useRef(false);
  const targetRef = useRef(target);
  targetRef.current = target;
  const seriesUid = target?.seriesUid ?? null;

  const send = useCallback(async (keepalive = false): Promise<void> => {
    const tg = targetRef.current;
    if (!tg || savedKey.current === null || busy.current || held.current) return;
    const seeds = toSeeds(getPaths());
    const k = key(seeds);
    if (k === savedKey.current) return;
    busy.current = true;
    let failed = false;
    setStatus("saving");
    try {
      const dto = await saveEndoPaths(tg.seriesUid, JSON.stringify(buildPathDoc(seeds, tg)), seeds.length, version.current, keepalive);
      version.current = dto.version;
      savedKey.current = k;
      setStatus("saved");
      setDetail("");
    } catch (e) {
      const conflict = e instanceof HttpError && e.status === 409;
      failed = true;
      held.current = conflict;
      setStatus(conflict ? "conflict" : "error");
      setDetail(e instanceof Error ? e.message : String(e));
    } finally {
      busy.current = false;
    }
    // 送っている間に変わっていたら、続けて送る（失敗のあとは、次の編集か「再試行」まで送らない）
    if (!failed && key(toSeeds(getPaths())) !== savedKey.current) scheduleRef.current();
  }, []);
  const schedule = useCallback(() => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void send(), AUTOSAVE_DELAY_MS);
  }, [send]);
  scheduleRef.current = schedule;

  const read = useCallback(async (): Promise<void> => {
    const tg = targetRef.current;
    if (!tg) return;
    window.clearTimeout(timer.current);
    setStatus("loading");
    try {
      const dto = await fetchEndoPaths(tg.seriesUid);
      loadFailed.current = false;
      version.current = dto.version;
      if (dto.json === null) {
        held.current = false;
        savedKey.current = EMPTY_KEY; // まだ何も保存していない（空のままなら送らない）
        setStatus("idle");
        if (key(toSeeds(getPaths())) !== EMPTY_KEY) schedule();
        return;
      }
      const parsed = parsePathDoc(dto.json);
      if (!parsed.ok || refuseReason(parsed.doc, tg) !== null) {
        // 読めない保存を、空の経路で黙って上書きしない
        held.current = true;
        savedKey.current = "";
        setStatus("unreadable");
        setDetail(parsed.ok ? "frame" : parsed.reason);
        return;
      }
      held.current = false;
      updatePaths(() => loadPaths(parsed.doc.paths));
      savedKey.current = key(toSeeds(getPaths()));
      setStatus("saved");
      setDetail("");
    } catch (e) {
      held.current = true;
      loadFailed.current = true;
      setStatus("error");
      setDetail(e instanceof Error ? e.message : String(e));
    }
  }, [schedule]);

  const overwrite = useCallback(() => {
    const tg = targetRef.current;
    if (!tg) return;
    void (async () => {
      try {
        version.current = (await fetchEndoPaths(tg.seriesUid)).version;
        held.current = false;
        savedKey.current = "";
        await send();
      } catch (e) {
        setStatus("error");
        setDetail(e instanceof Error ? e.message : String(e));
      }
    })();
  }, [send]);

  useEffect(() => {
    if (!enabled || !seriesUid) {
      setStatus("off");
      return;
    }
    void read();
    const off = subscribePaths(() => {
      if (savedKey.current !== null && !held.current) schedule();
    });
    const flush = () => {
      window.clearTimeout(timer.current);
      void send(true);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      off();
      window.removeEventListener("pagehide", flush);
      window.clearTimeout(timer.current);
    };
  }, [enabled, seriesUid, read, schedule, send]);

  return { status, detail, reload: () => void read(), overwrite, retry: () => void (loadFailed.current ? read() : send()) };
}
