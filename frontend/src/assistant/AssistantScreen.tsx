/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// アシスタント窓（#assistant）。会話の口 aiChat は main が #assistant の窓にしか許さない（desktop/assistantSender.js）。
// 2D ビューアの表示操作の道具は、操作できる状態（canOperate）のときだけ渡す。
import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { useFacilityConfig } from "../mainscreen/useFacilityConfig";
import { sanitizeFacilityConfig } from "../mainscreen/resourcePanelView";
import { answerFacility } from "./facilityAnswer";
import { facilityChunks } from "./facilityDocs";
import { allowedUrlsOf, FacilityAnswerCards, FacilitySummary, toUiFacilityAnswer } from "./FacilityAnswerCards";
import { desktop, type AiChatMessage, type AiResolveResult } from "../desktopBridge";
import { useI18n } from "../i18n/i18n";
import { MarkdownPreviewBoundary } from "../report/MarkdownEditor";
import { chatReducer, initialChatState, type UiAction, type UiImage, type UiMessage } from "./chatState";
import { buildGuideTools, buildTools } from "./actions/registry";
import { pickProfile } from "./intent";
import { runToolLoop } from "./toolLoop";
import { RobotPanel, type RobotPlan } from "./robot/RobotPanel";
import { buildRobotTools } from "./robot/planModel";
import { MacroPanel, type MacroApi } from "./macros/MacroPanel";
import type { Macro } from "./macros/macroModel";
import { SkillPanel, type SkillApi, type SkillDraft, type SkillSuggestion } from "./skills/SkillPanel";
import { mergeSkills } from "./skills/skillView";
import { buildSkillTools, promptSkills } from "./skills/skillTools";
import { macroToSkill } from "./skills/macroToSkill";
import type { PluginSkillEntry, Skill } from "./skills/skillModel";
import { PluginToolPanel } from "./PluginToolPanel";
import { RequestLogPanel, type RequestLogApi } from "./RequestLogPanel";
import type { EvalApi } from "./EvalSection";
import { runEval } from "./eval/runEval";
import { planEligible, toToolDef, type PluginToolEntry, type PluginToolResult } from "./pluginTools";
import { candidatesFromActions } from "./macros/macroModel";
import { DOC_CHUNKS } from "./docsBundle";
import { DOCS_K, DOCS_MAX_CHARS, DOCS_MIN_SCORE, searchDocs } from "./docsIndex";
import { buildFacilityPrompt, buildSystemPrompt } from "./systemPrompt";
import { AttachError, MAX_ATTACHMENTS, classify } from "./attachments/limits";
import { composeUserText, ingest, type Attachment, type IngestDeps } from "./attachments";
import { loadPdfjs } from "./attachments/pdfLoader";
import { extractVideoFrames } from "./attachments/video";
import { downscaleDataUrl } from "../viewer/tileCapture";
import { AudioFileChip, type AudioPick } from "./AudioFileChip";
import { ImageGenPanel } from "./ImageGenPanel";
import { MAX_RECORD_SEC, appendText } from "./voice/voiceFlow";
import { useVoiceInput } from "./voice/useVoiceInput";

const INGEST_DEPS: IngestDeps = { loadPdfjs, extractVideo: extractVideoFrames };

/** main の画像 1 枚の上限（desktop/aiGateway.js MAX_IMAGE_BYTES）と同じ。base64 文字数で数える。 */
const MAX_IMAGE_B64 = 8 * 1024 * 1024;
/** 1 メッセージの画像枚数。main の本文上限（20 MiB）に収めるための目安。 */
const MAX_IMAGES = 3;
/** 貼り付け・ファイルの画像を描き直すときの長辺の上限（これより大きい画像は縮める）。 */
const FILE_IMAGE_MAX_EDGE = 4096;
/** main が送る前に止めた理由（それ以外はコードのまま出す）。 */
const EGRESS_ERRORS = ["egress-canceled", "unsupported-image", "egress-gate-failed", "egress-gate-missing", "keyless-not-approved"];
/** ストリーム表示の更新間隔。1 トークンごとに Markdown を組み直さない。 */
const FLUSH_MS = 80;

function newSessionId(): string {
  return `as-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function readImage(file: File): Promise<UiImage | { error: "tooLarge" | "notImage" | "read" }> {
  if (!file.type.startsWith("image/")) return Promise.resolve({ error: "notImage" });
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onerror = () => resolve({ error: "read" });
    r.onload = () => {
      const url = String(r.result);
      const base64 = url.slice(url.indexOf(",") + 1);
      if (base64.length > MAX_IMAGE_B64) resolve({ error: "tooLarge" });
      else resolve({ base64, mimeType: file.type, url });
    };
    r.readAsDataURL(file);
  });
}

export function AssistantScreen() {
  const { t, locale } = useI18n();
  const [state, dispatch] = useReducer(chatReducer, initialChatState);
  const [input, setInput] = useState("");
  const [images, setImages] = useState<UiImage[]>([]);
  const [withRoi, setWithRoi] = useState(true);
  const [cropRoi, setCropRoi] = useState(false);
  const [capturing, setCapturing] = useState(false);
  /** 表示中のタイルから取った画像の数（焼き込み文字の注意を出す）。 */
  const [viewShots, setViewShots] = useState(0);
  const [audio, setAudio] = useState<AudioPick | null>(null);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [ingesting, setIngesting] = useState(0);
  const [askConfirm, setAskConfirm] = useState(false);
  const confirmedRef = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  const [macroOpen, setMacroOpen] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [userSkills, setUserSkills] = useState<Skill[]>([]);
  const [skillsVersion, setSkillsVersion] = useState(0);
  const [pluginSkills, setPluginSkills] = useState<PluginSkillEntry[]>([]);
  const [skillSuggest, setSkillSuggest] = useState<SkillSuggestion | null>(null);
  const [skillDraft, setSkillDraft] = useState<SkillDraft | null>(null);
  const [robot, setRobot] = useState(false);
  /** 「施設の資料」モード。モデルを呼ばず、設定の資料から項目を探して出す（既定は製品の使い方）。 */
  const [facilityMode, setFacilityMode] = useState(false);
  /** 施設の資料モードで、AI に要約させる（既定オフ。オフなら何も送らない）。 */
  const [summarize, setSummarize] = useState(false);
  const [askFacilityConfirm, setAskFacilityConfirm] = useState(false);
  const facilityConfirmedRef = useRef(false);
  const [pluginToolOpen, setPluginToolOpen] = useState(false);
  const [requestLogOpen, setRequestLogOpen] = useState(false);
  const [pluginTools, setPluginTools] = useState<PluginToolEntry[]>([]);
  const [plan, setPlan] = useState<RobotPlan | null>(null);
  const [resolved, setResolved] = useState<AiResolveResult | null>(null);
  const sessionId = useMemo(newSessionId, []);
  const bufRef = useRef("");
  const timerRef = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const abortedRef = useRef(false);

  const facilityRes = useFacilityConfig(true);
  const facilityConfig = useMemo(() => (facilityRes?.state === "ok" ? sanitizeFacilityConfig(facilityRes.config) : null), [facilityRes]);
  const facilityChunkList = useMemo(() => facilityChunks(facilityConfig), [facilityConfig]);
  const facilityAvailable = facilityConfig !== null;
  const facility = facilityMode && facilityAvailable;

  const bridge = desktop();
  const available = !!bridge?.aiChat;
  const voice = useVoiceInput({ t, setInput, setNote });

  useEffect(() => {
    document.title = t("assistant.title");
  }, [t]);

  useEffect(() => {
    void bridge?.aiResolve?.("text-to-text").then(setResolved);
  }, [bridge]);

  // プラグインが宣言した AI ツール（main が backend から組み直した一覧）。窓を開いたとき・パネルを開いたときに取り直す。
  const reloadPluginTools = useCallback(async () => {
    const r = await bridge?.assistantPluginToolsList?.();
    setPluginTools(r?.ok && r.tools ? r.tools : []);
  }, [bridge]);
  useEffect(() => {
    void reloadPluginTools();
  }, [reloadPluginTools]);
  const togglePlugin = useCallback(
    async (pluginId: string, on: boolean) => {
      const r = await bridge?.assistantPluginToolsSet?.(pluginId, on);
      if (r?.ok && r.tools) setPluginTools(r.tools);
    },
    [bridge],
  );
  const enabledPluginTools = useMemo(() => pluginTools.filter((e) => e.enabled), [pluginTools]);

  const flush = useCallback(() => {
    timerRef.current = null;
    if (bufRef.current) {
      dispatch({ type: "delta", text: bufRef.current });
      bufRef.current = "";
    }
  }, []);

  useEffect(() => {
    const off = bridge?.onAiChatEvent?.((ev) => {
      if (ev.sessionId !== sessionId || ev.type !== "delta") return;
      bufRef.current += ev.text;
      if (timerRef.current === null) timerRef.current = window.setTimeout(flush, FLUSH_MS);
    });
    return () => {
      off?.();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [bridge, sessionId, flush]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [state.messages]);

  /** 2D ビューアで表示中のタイルの画像を添付する。外部宛ての確認は main が出す。 */
  const attachView = useCallback(async () => {
    setNote(null);
    if (images.length >= MAX_IMAGES) {
      setNote(t("assistant.tooManyImages", { n: MAX_IMAGES }));
      return;
    }
    setCapturing(true);
    try {
      const r = await bridge?.assistantViewerCmd?.(sessionId, { kind: "captureView", withRoi, crop: cropRoi });
      if (!r || !("ok" in r) || r.ok !== true || !("image" in r) || !r.image?.base64) {
        const code = r && "error" in r && typeof r.error === "string" ? r.error : "failed";
        const known = ["no-viewer", "no-tile", "image-model-not-set", "declined", "timeout", "capture-failed", "no-selected-roi", "roi-not-visible"];
        setNote(t(`assistant.viewImage.err.${known.includes(code) ? code : "failed"}`));
        return;
      }
      // 取り込んだバイト列のまま持つ（main が同じものかを確かめる）
      const { base64, mimeType, source } = r.image;
      setImages((cur) => (cur.length >= MAX_IMAGES ? cur : [...cur, { base64, mimeType, url: `data:${mimeType};base64,${base64}`, origin: "display", source }]));
      setViewShots((n) => n + 1);
    } finally {
      setCapturing(false);
    }
  }, [bridge, sessionId, withRoi, cropRoi, images.length, t]);

  const addFiles = useCallback(
    async (files: File[], origin: "file" | "paste") => {
      setNote(null);
      let imgCount = images.length;
      let attCount = attachments.length;
      for (const f of files) {
        if (classify(f.name, f.type) === "image") {
          if (imgCount >= MAX_IMAGES) {
            setNote(t("assistant.tooManyImages", { n: MAX_IMAGES }));
            continue;
          }
          const r = await readImage(f);
          if ("error" in r) {
            setNote(t(`assistant.image.${r.error}`));
            continue;
          }
          // 描き直して送る（撮影場所などの付帯情報を落とし、向きの指定は画素に反映する）
          const drawn = await downscaleDataUrl(r.url, FILE_IMAGE_MAX_EDGE).catch(() => null);
          if (!drawn) {
            setNote(t("assistant.image.read"));
            continue;
          }
          const base64 = drawn.dataUrl.slice(drawn.dataUrl.indexOf(",") + 1);
          imgCount++;
          setImages((cur) => (cur.length >= MAX_IMAGES ? cur : [...cur, { base64, mimeType: drawn.mimeType, url: drawn.dataUrl, origin }]));
          continue;
        }
        if (classify(f.name, f.type) === "audio") {
          setAudio({ file: f });
          continue;
        }
        if (attCount >= MAX_ATTACHMENTS) {
          setNote(t("assistant.attach.tooMany", { n: MAX_ATTACHMENTS }));
          return;
        }
        attCount++;
        setIngesting((n) => n + 1);
        try {
          const a = await ingest(f, INGEST_DEPS);
          setAttachments((cur) => [...cur, a]);
        } catch (e) {
          attCount--;
          setNote(`${f.name}: ${t(`assistant.attach.err.${e instanceof AttachError ? e.code : "read"}`)}`);
        } finally {
          setIngesting((n) => n - 1);
        }
      }
    },
    [images.length, attachments.length, t],
  );

  const send = useCallback(async () => {
    const typed = input.trim();
    if (facility) {
      // 施設の資料: 資料の項目を探して、そのまま出す（無ければ「該当なし」。このときモデルは呼ばない）。
      if (!typed || state.pending !== null) return;
      const ans = answerFacility(facilityChunkList, typed);
      const ui = toUiFacilityAnswer(ans.kind === "hits" ? ans.hits : [], facilityConfig);
      const ai = summarize && ans.kind === "hits" && !!bridge?.aiChat && resolved?.ok === true && resolved.hasApiKey;
      if (!ai) {
        dispatch({ type: "localAnswer", text: typed, facility: ui });
        setInput("");
        setAskFacilityConfirm(false);
        return;
      }
      // 要約: 資料の断片と質問文は宛先へ出ていく。この PC の外へ出るときは、会話ごとに最初の 1 回だけ確認する。
      if (!resolved.thisPc && !facilityConfirmedRef.current) {
        setAskFacilityConfirm(true);
        return;
      }
      setAskFacilityConfirm(false);
      // 送るのは、資料の断片（上位の項目だけ）と質問文の 2 つだけ。履歴・添付・画像・製品マニュアルは入れない。
      const req: AiChatMessage[] = [
        { role: "system", text: buildFacilityPrompt(locale, ans.hits) },
        { role: "user", text: typed },
      ];
      dispatch({ type: "send", text: typed, images: [], sources: [], facility: ui, allowedUrls: allowedUrlsOf(ui) });
      setInput("");
      abortedRef.current = false;
      const result = await runToolLoop(req, [], {
        chat: (messages) => bridge!.aiChat!({ sessionId, messages, stream: true }),
        viewer: async () => ({ ok: false, error: "not-allowed" }),
        onAction: () => undefined,
        onActionUpdate: () => undefined,
        onProposal: () => undefined,
        onRoundDone: () => undefined,
        aborted: () => abortedRef.current,
      });
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        flush();
      }
      dispatch({ type: "done", result });
      return;
    }
    if ((!typed && !attachments.length) || ingesting > 0 || state.pending !== null || !bridge?.aiChat) return;
    // 添付の内容は宛先へ出ていく。この PC の外へ出るときは、会話ごとに最初の 1 回だけ確認する。
    if (attachments.length && resolved?.ok && !resolved.thisPc && !confirmedRef.current) {
      setAskConfirm(true);
      return;
    }
    setAskConfirm(false);
    const text = typed || t("assistant.attach.defaultAsk");
    const composed = composeUserText(text, attachments, resolved?.ok === true && resolved.local === true);
    const frameImages = attachments.flatMap((a) => a.images.map((i) => ({ ...i, origin: "video" as const })));
    const allImages = [...images, ...frameImages];
    const hits = searchDocs(DOC_CHUNKS, text, { k: DOCS_K, maxChars: DOCS_MAX_CHARS, minScore: DOCS_MIN_SCORE });
    // 過去の画像は履歴に載せない（会話が長くなるほど本文上限に近づくため）。今回の添付だけ送る。
    const history: AiChatMessage[] = state.messages
      .filter((m) => !m.error && !m.canceled && !m.local && m.text)
      .map((m) => ({ role: m.role, text: m.text }));
    // ツールを送るのは、使える口があり、提供元がツール呼び出しに対応するとき（toolMode:none は案内のみ）。
    const canOperate = !!bridge.assistantViewerCmd && !!resolved?.ok && resolved.toolMode !== "none";
    // モデルへ見せるスキル: 検証に通ったものだけ（チャットモードで操作ツールが使えるとき）。
    const offered = promptSkills(mergeSkills(userSkills, pluginSkills).map((e) => e.skill), enabledPluginTools);
    // 操作の手順を尋ねる質問だけ案内役に回す（画像・添付があるとき、ロボットのときは回さない）。迷えば現行の操作役。
    const guide = canOperate && !robot && allImages.length === 0 && attachments.length === 0 && pickProfile(text) === "guide";
    const req: AiChatMessage[] = [
      { role: "system", text: buildSystemPrompt(locale, hits, { guide, canOperate, robot, skills: canOperate && !robot ? offered : undefined, pluginTools: canOperate && !robot && enabledPluginTools.length > 0, robotPluginTools: canOperate && robot && planEligible(enabledPluginTools).length > 0 }) },
      ...history,
      { role: "user", text: composed.text, images: allImages.length ? allImages.map((i) => ({ base64: i.base64, mimeType: i.mimeType, origin: i.origin })) : undefined },
    ];
    const shown = attachments.length ? `${attachments.map((a) => `📎 ${a.name}`).join("\n")}\n${text}` : text;
    dispatch({ type: "send", text: shown, images: allImages, sources: hits.map((h) => ({ file: h.file, heading: h.heading })) });
    setInput("");
    setImages([]);
    setViewShots(0);
    setAttachments([]);
    setNote(composed.truncated ? t("assistant.attach.truncated") : null);
    abortedRef.current = false;
    const viewer = (cmd: { kind: "action" | "getState" | "getMeasurements" | "exportImage"; id?: string; params?: unknown }) =>
      bridge.assistantViewerCmd!(sessionId, cmd);
    if (robot) setPlan(null);
    const tools = guide
      ? buildGuideTools()
      : canOperate ? (robot ? buildRobotTools(enabledPluginTools) : [...buildTools(), ...buildSkillTools(), ...enabledPluginTools.map(toToolDef)]) : [];
    const result = await runToolLoop(req, tools, {
      skills: canOperate && !robot && !guide ? offered : undefined,
      skillIds: userSkills.map((s) => s.id),
      onSkillStart: (p) => {
        setSkillSuggest({ nonce: Date.now(), skillId: p.skillId, inputs: p.inputs });
        setSkillOpen(true);
      },
      onSkillDraft: (p) => {
        setSkillDraft({ nonce: Date.now(), skill: p.skill });
        setSkillOpen(true);
      },
      mode: robot ? "robot" : "chat",
      onPlan: (p) => setPlan(p),
      chat: (messages, tools) => bridge.aiChat!({ sessionId, messages, tools: tools.length ? tools : undefined, stream: true }),
      viewer,
      pluginTools: enabledPluginTools,
      pluginTool: (cmd) => bridge.assistantViewerCmd!(sessionId, cmd) as Promise<PluginToolResult>,
      onAction: (action) => dispatch({ type: "actionAdd", action }),
      onActionUpdate: (id, patch) => dispatch({ type: "actionUpdate", id, patch }),
      onProposal: (proposal) => dispatch({ type: "proposalAdd", proposal }),
      onRoundDone: (roundText) => {
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        flush();
        dispatch({ type: "roundDone", text: roundText });
      },
      aborted: () => abortedRef.current,
    });
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      flush();
    }
    dispatch({ type: "done", result });
    // 確認の窓で取り消したら、書いた文と画像を入力へ戻す（選び直さずに済むように）
    if (!result.ok && result.error === "egress-canceled") {
      setInput(typed);
      setImages(images);
      setAttachments(attachments);
    }
  }, [facility, summarize, facilityChunkList, facilityConfig, input, images, attachments, ingesting, resolved, t, state.pending, state.messages, bridge, locale, sessionId, flush, robot, enabledPluginTools, userSkills, pluginSkills]);

  const stop = useCallback(() => {
    abortedRef.current = true;
    void bridge?.aiChatCancel?.(sessionId);
  }, [bridge, sessionId]);

  /** 実行時に 2D 窓が返した逆操作を、同じ口（main 中継・再検証つき）で実行して元に戻す。 */
  const undoAction = useCallback(
    async (a: UiAction) => {
      if (!a.inverse?.length || !bridge?.assistantViewerCmd) return;
      for (const step of a.inverse) {
        const r = await bridge.assistantViewerCmd(sessionId, { kind: "action", id: step.id, params: step.params });
        if (!r.ok) {
          dispatch({ type: "actionUpdate", id: a.id, patch: { error: r.error } });
          return;
        }
      }
      dispatch({ type: "actionUpdate", id: a.id, patch: { status: "undone", error: undefined } });
    },
    [bridge, sessionId],
  );

  // マクロの口。保存は main（形と大きさの検証）、再生は send と同じ viewer 中継（2D 窓が毎回検証）。
  const macroApi = useMemo<MacroApi | null>(() => {
    if (!bridge?.assistantMacrosList || !bridge.assistantMacrosSave || !bridge.assistantMacrosDelete || !bridge.assistantViewerCmd) return null;
    return {
      list: () => bridge.assistantMacrosList!(),
      save: (m) => bridge.assistantMacrosSave!(m),
      remove: (id) => bridge.assistantMacrosDelete!(id),
      viewer: (cmd) => bridge.assistantViewerCmd!(sessionId, cmd),
    };
  }, [bridge, sessionId]);
  // スキルの口。保存は main（形と大きさの検証）、実行は send と同じ viewer 中継（2D 窓が毎回検証）。
  const skillApi = useMemo<SkillApi | null>(() => {
    if (!bridge?.assistantSkillsList || !bridge.assistantSkillsSave || !bridge.assistantSkillsDelete || !bridge.assistantViewerCmd) return null;
    return {
      list: () => bridge.assistantSkillsList!(),
      save: (s) => bridge.assistantSkillsSave!(s),
      remove: (id) => bridge.assistantSkillsDelete!(id),
      viewer: (cmd) => bridge.assistantViewerCmd!(sessionId, cmd),
      pluginTools: enabledPluginTools,
      pluginTool: (cmd) => bridge.assistantViewerCmd!(sessionId, cmd) as Promise<PluginToolResult>,
      pluginSkills,
    };
  }, [bridge, sessionId, enabledPluginTools, pluginSkills]);
  const reloadSkills = useCallback(async () => {
    const r = await bridge?.assistantSkillsList?.();
    setUserSkills(r?.ok && r.skills ? r.skills : []);
    const ps = await bridge?.assistantPluginSkillsList?.();
    setPluginSkills(ps?.ok && ps.skills ? ps.skills : []);
    setSkillsVersion((v) => v + 1);
  }, [bridge]);
  useEffect(() => {
    void reloadSkills();
  }, [reloadSkills]);
  // マクロ → スキル。マクロは残す。検証に通らなければ理由を返す。
  const convertMacro = useCallback(
    async (m: Macro): Promise<{ ok: boolean; error?: string }> => {
      const c = macroToSkill(m, () => Math.random().toString(16).slice(2, 10));
      if (!c.ok) return { ok: false, error: c.error };
      const r = await bridge?.assistantSkillsSave?.(c.skill);
      if (!r?.ok) return { ok: false, error: r?.error ?? "unavailable" };
      await reloadSkills();
      return { ok: true };
    },
    [bridge, reloadSkills],
  );
  const robotApi = useMemo(
    () =>
      bridge?.assistantViewerCmd
        ? {
            viewer: (cmd: { kind: "action"; id: string; params: Record<string, unknown> }) => bridge.assistantViewerCmd!(sessionId, cmd),
            pluginTools: enabledPluginTools,
            pluginTool: (cmd: { kind: "pluginTool"; name: string; params: Record<string, unknown> }) =>
              bridge.assistantViewerCmd!(sessionId, cmd) as Promise<PluginToolResult>,
            save: bridge.assistantMacrosSave,
            journal: bridge.assistantJournalList,
          }
        : null,
    [bridge, sessionId, enabledPluginTools],
  );
  const requestLogApi = useMemo<RequestLogApi | null>(
    () => (bridge?.assistantRequestLogSummary && bridge.assistantRequestLogClear ? { summary: bridge.assistantRequestLogSummary, clear: bridge.assistantRequestLogClear } : null),
    [bridge],
  );
  // 回帰評価（固定質問セット）。ツールは実行しない。ツール呼び出しに対応しない提供元では使えない。
  const evalApi = useMemo<EvalApi | null>(() => {
    if (!bridge?.aiChat || !bridge.assistantEvalList || !bridge.assistantEvalAppend) return null;
    const ok = resolved?.ok === true && resolved.toolMode !== "none";
    return {
      list: bridge.assistantEvalList,
      append: (suite, run) =>
        bridge.assistantEvalAppend!({
          suite: suite.id,
          suiteVersion: suite.version,
          meta: run.meta,
          cases: run.cases.map((c) => ({ id: c.id, pass: c.pass, passes: c.passes, n: c.n, ...(c.latencyMs !== undefined ? { latencyMs: c.latencyMs } : {}) })),
        }),
      run: (suite, k, onProgress) =>
        runEval({
          cases: suite.cases,
          k,
          pluginTools: suite.pluginTools,
          systemPrompt: buildSystemPrompt(locale, [], { canOperate: true, pluginTools: (suite.pluginTools?.length ?? 0) > 0 }),
          tools: buildTools(),
          chat: (sessionId, messages, tools) => bridge.aiChat!({ sessionId, messages, tools, temperature: 0 }),
          onProgress,
        }),
      destination: ok ? (resolved.thisPc ? null : { host: resolved.endpointHost }) : undefined,
    };
  }, [bridge, resolved, locale]);
  const macroCandidates = useMemo(() => candidatesFromActions(state.messages.flatMap((m) => m.actions ?? [])), [state.messages]);

  const onPaste = (e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length && !facility) {
      e.preventDefault();
      void addFiles(files, "paste");
    }
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    if (!facility) void addFiles(Array.from(e.dataTransfer.files), "file");
  };

  // 用途が未設定、または鍵が要るのに鍵が無い提供元のときは送れない（送っても main が断る）。
  const notReady = !facility && (!available || (resolved !== null && (!resolved.ok || !resolved.hasApiKey)));
  const busy = state.pending !== null;

  return (
    <div style={S.root} onDragOver={(e) => e.preventDefault()} onDrop={onDrop} data-testid="assistant-root">
      <div style={S.header}>
        <strong>{t("assistant.title")}</strong>
        <span style={S.via} data-testid="assistant-via">
          {resolved?.ok ? `${resolved.label} · ${resolved.model}` : ""}
        </span>
        {facilityAvailable && (
          <span role="group" aria-label={t("assistant.facility.mode")}>
            <button style={{ ...S.linkBtn, fontWeight: facility ? 400 : 700 }} aria-pressed={!facility} onClick={() => setFacilityMode(false)} data-testid="assistant-mode-product">
              {t("assistant.facility.modeProduct")}
            </button>
            <button style={{ ...S.linkBtn, fontWeight: facility ? 700 : 400 }} aria-pressed={facility} onClick={() => { setFacilityMode(true); setRobot(false); }} data-testid="assistant-mode-facility">
              {t("assistant.facility.modeFacility")}
            </button>
          </span>
        )}
        {facility && (
          <label style={S.dim} title={t("assistant.facility.summarizeHelp")}>
            <input type="checkbox" checked={summarize} disabled={!(bridge?.aiChat && resolved?.ok === true && resolved.hasApiKey)} onChange={(e) => { setSummarize(e.target.checked); setAskFacilityConfirm(false); }} data-testid="facility-summarize" /> {t("assistant.facility.summarize")}
          </label>
        )}
        {robotApi && !facility && (
          <button style={{ ...S.linkBtn, fontWeight: robot ? 700 : 400 }} onClick={() => setRobot((v) => !v)} aria-pressed={robot} data-testid="assistant-robot-toggle">
            {t("assistant.robot.button")}
          </button>
        )}
        {bridge?.assistantPluginToolsList && (
          <button
            style={S.linkBtn}
            onClick={() => {
              setPluginToolOpen((v) => !v);
              void reloadPluginTools();
            }}
            data-testid="assistant-plugintools-toggle"
          >
            {t("assistant.plugintools.button")}
          </button>
        )}
        {requestLogApi && (
          <button style={S.linkBtn} onClick={() => setRequestLogOpen((v) => !v)} data-testid="assistant-requestlog-toggle">
            {t("assistant.requestlog.button")}
          </button>
        )}
        {macroApi && (
          <button style={S.linkBtn} onClick={() => setMacroOpen((v) => !v)} data-testid="assistant-macro-toggle">
            {t("assistant.macro.button")}
          </button>
        )}
        {skillApi && (
          <button style={S.linkBtn} onClick={() => { setSkillOpen((v) => !v); void reloadSkills(); }} data-testid="assistant-skill-toggle">
            {t("assistant.skill.button")}
          </button>
        )}
        <button style={S.linkBtn} disabled={busy || !state.messages.length} onClick={() => dispatch({ type: "clear" })}>
          {t("assistant.clear")}
        </button>
      </div>

      <div ref={listRef} style={S.list} data-testid="assistant-list">
        {notReady ? (
          <div style={S.notice} data-testid="assistant-not-configured">
            {available ? t("assistant.notConfigured") : t("assistant.noDesktop")}
          </div>
        ) : !state.messages.length ? (
          <div style={S.hint}>{facility ? t("assistant.facility.hint") : t("assistant.hint")}</div>
        ) : (
          state.messages.map((m) => <Bubble key={m.id} m={m} t={t} onUndo={undoAction} busy={busy} />)
        )}
      </div>

      {robot && resolved?.ok && resolved.toolMode === "none" && <div style={S.note}>{t("assistant.robot.noTools")}</div>}
      {robot && robotApi && <RobotPanel plan={plan} api={robotApi} t={t} onDiscard={() => setPlan(null)} />}
      {pluginToolOpen && <PluginToolPanel tools={pluginTools} onToggle={(id, on) => void togglePlugin(id, on)} busy={busy} t={t} />}
      {requestLogOpen && requestLogApi && <RequestLogPanel api={requestLogApi} evalApi={evalApi} busy={busy} t={t} />}
      {macroOpen && macroApi && <MacroPanel api={macroApi} candidates={macroCandidates} busy={busy} t={t} onConvert={convertMacro} />}
      {skillOpen && skillApi && <SkillPanel api={skillApi} busy={busy} t={t} locale={locale} suggestion={skillSuggest} draft={skillDraft} onChanged={() => void reloadSkills()} reloadKey={skillsVersion} />}
      {note && <div style={S.note}>{note}</div>}
      {attachments.length > 0 && !(resolved?.ok && resolved.thisPc) && (
        <div style={S.note} data-testid="assistant-attach-dest">
          {t("assistant.attach.dest", { host: resolved?.ok ? resolved.endpointHost : "?" })}
        </div>
      )}
      {facility && askFacilityConfirm && (
        <div style={S.confirm} data-testid="assistant-facility-confirm">
          <span>{t("assistant.facility.confirm", { host: resolved?.ok ? resolved.endpointHost : "?" })}</span>
          <button
            style={S.btnPrimary}
            data-testid="assistant-facility-confirm-yes"
            onClick={() => {
              facilityConfirmedRef.current = true;
              void send();
            }}
          >
            {t("assistant.attach.confirmYes")}
          </button>
          <button
            style={S.btn}
            data-testid="assistant-facility-confirm-no"
            onClick={() => {
              // 送らない。資料の項目だけを出す。
              const typed = input.trim();
              setAskFacilityConfirm(false);
              if (!typed) return;
              const ans = answerFacility(facilityChunkList, typed);
              dispatch({ type: "localAnswer", text: typed, facility: toUiFacilityAnswer(ans.kind === "hits" ? ans.hits : [], facilityConfig) });
              setInput("");
            }}
          >
            {t("assistant.attach.confirmNo")}
          </button>
        </div>
      )}
      {askConfirm && (
        <div style={S.confirm} data-testid="assistant-attach-confirm">
          <span>{t("assistant.attach.confirm", { host: resolved?.ok ? resolved.endpointHost : "?" })}</span>
          <button
            style={S.btnPrimary}
            data-testid="assistant-attach-confirm-yes"
            onClick={() => {
              confirmedRef.current = true;
              void send();
            }}
          >
            {t("assistant.attach.confirmYes")}
          </button>
          <button style={S.btn} onClick={() => setAskConfirm(false)}>
            {t("assistant.attach.confirmNo")}
          </button>
        </div>
      )}
      {(attachments.length > 0 || ingesting > 0) && (
        <div style={S.thumbs} data-testid="assistant-attachments">
          {attachments.map((a) => (
            <span key={a.id} style={S.chip} data-testid="assistant-attach-chip">
              📎 {a.name}（{a.kind}・{t("assistant.attach.chars", { n: a.totalChars })}
              {a.images.length ? `・${t("assistant.attach.frames", { n: a.images.length })}` : ""}）
              {a.identifiers && (
                <span style={S.warnInline} data-testid="assistant-attach-phi" title={t("assistant.attach.phiHelp")}>
                  ⚠ {t("assistant.attach.phi")}
                </span>
              )}
              <button style={S.chipX} onClick={() => setAttachments((cur) => cur.filter((x) => x.id !== a.id))} aria-label={t("assistant.attach.remove")}>
                ×
              </button>
            </span>
          ))}
          {ingesting > 0 && <span style={S.dim}>{t("assistant.attach.reading")}</span>}
        </div>
      )}
      {images.length > 0 && viewShots > 0 && (
        <div style={S.warn} data-testid="assistant-viewimage-warn">
          ⚠ {t("assistant.viewImage.burnedIn")}
        </div>
      )}
      {images.length > 0 && (
        <div style={S.thumbs}>
          {images.map((im, i) => (
            <span key={i} style={S.thumb}>
              <img src={im.url} alt="" style={S.thumbImg} />
              <button style={S.x} onClick={() => { setImages((cur) => { const next = cur.filter((_, j) => j !== i); if (next.length === 0) setViewShots(0); return next; }); }} aria-label={t("assistant.removeImage")}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {audio && !facility && (
        <AudioFileChip pick={audio} t={t} onClose={() => setAudio(null)} onText={(text) => setInput((cur) => appendText(cur, text))} />
      )}
      {!facility && bridge?.aiImageGenerate && (
        <ImageGenPanel images={images} instruction={input} busy={busy} t={t} />
      )}
      {voice.available && voice.phase === "confirm" && voice.readiness.kind === "ready" ? (
        <div style={S.confirm} data-testid="assistant-voice-confirm">
          <span style={{ flex: "1 1 100%" }}>{t("assistant.voice.confirm", { host: voice.readiness.host })}</span>
          <button style={S.btnPrimary} onClick={() => void voice.answerConfirm(true)} data-testid="assistant-voice-confirm-yes">
            {t("assistant.voice.confirmYes")}
          </button>
          <button style={S.btn} onClick={() => void voice.answerConfirm(false)} data-testid="assistant-voice-confirm-no">
            {t("assistant.voice.confirmNo")}
          </button>
        </div>
      ) : voice.available ? (
        <div style={S.voiceRow} data-testid="assistant-voice-status">
          {voice.phase === "recording" ? (
            <>
              <span style={S.recording} data-testid="assistant-voice-recording">
                ● {t("assistant.voice.recording", { sec: voice.elapsed, max: MAX_RECORD_SEC })}
              </span>
              <button style={S.btnRec} onClick={() => void voice.toggle()} data-testid="assistant-voice-stop">
                ■ {t("assistant.voice.stop")}
              </button>
              <button style={S.btn} onClick={voice.cancel} data-testid="assistant-voice-cancel">
                {t("assistant.voice.cancel")}
              </button>
            </>
          ) : voice.phase === "transcribing" ? (
            <>
              <span style={S.dim} data-testid="assistant-voice-transcribing">{t("assistant.voice.transcribing")}</span>
              <button style={S.btn} onClick={voice.cancel} data-testid="assistant-voice-cancel">
                {t("assistant.voice.cancel")}
              </button>
            </>
          ) : voice.readiness.kind === "ready" ? (
            <span style={S.dim} data-testid="assistant-voice-dest">
              🎙 {voice.readiness.local ? t("assistant.voice.destLocal") : t("assistant.voice.dest", { host: voice.readiness.host })}
            </span>
          ) : (
            <span style={S.dim} data-testid="assistant-voice-unavailable">
              🎙 {voice.readiness.kind === "noKey" ? t("assistant.voice.notReady", { label: voice.readiness.label }) : t("assistant.voice.noProvider")}
            </span>
          )}
        </div>
      ) : null}
      <div style={S.inputRow}>
        <textarea
          style={S.textarea}
          value={input}
          disabled={notReady}
          placeholder={t("assistant.placeholder")}
          rows={2}
          data-testid="assistant-input"
          onChange={(e) => setInput(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <input
          ref={fileRef}
          type="file"
          accept="image/*,video/*,audio/*,.wav,.mp3,.m4a,.ogg,.flac,.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.ini"
          multiple
          hidden
          onChange={(e) => {
            void addFiles(Array.from(e.target.files ?? []), "file");
            e.target.value = "";
          }}
        />
        <div style={S.btnCol}>
          <button style={S.btn} disabled={notReady || busy || facility} onClick={() => fileRef.current?.click()} data-testid="assistant-attach">
            {t("assistant.attach")}
          </button>
          <button style={S.btn} disabled={notReady || busy || capturing || facility} onClick={() => void attachView()} title={t("assistant.viewImage.help")} data-testid="assistant-attach-view">
            {t("assistant.viewImage.button")}
          </button>
          <label style={S.dim} title={t("assistant.viewImage.roiHelp")}>
            <input type="checkbox" checked={withRoi} onChange={(e) => setWithRoi(e.target.checked)} data-testid="assistant-attach-view-roi" /> {t("assistant.viewImage.roi")}
          </label>
          <label style={S.dim} title={t("assistant.viewImage.cropHelp")}>
            <input type="checkbox" checked={cropRoi} onChange={(e) => setCropRoi(e.target.checked)} data-testid="assistant-attach-view-crop" /> {t("assistant.viewImage.crop")}
          </label>
          {voice.available ? (
            <button
              style={S.btn}
              disabled={notReady || busy || facility || voice.phase !== "idle" || voice.readiness.kind !== "ready"}
              onClick={() => void voice.toggle()}
              title={t("assistant.voice.start")}
              aria-label={t("assistant.voice.start")}
              data-testid="assistant-voice"
            >
              🎙
            </button>
          ) : null}
          {busy ? (
            <button style={S.btn} onClick={stop} data-testid="assistant-stop">
              {t("assistant.stop")}
            </button>
          ) : (
            <button style={S.btnPrimary} disabled={notReady || ingesting > 0 || (!input.trim() && (facility || !attachments.length))} onClick={() => void send()} data-testid="assistant-send">
              {t("assistant.send")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Bubble({
  m,
  t,
  onUndo,
  busy,
}: {
  m: UiMessage;
  t: (k: string, v?: Record<string, string | number>) => string;
  onUndo: (a: UiAction) => void;
  busy: boolean;
}) {
  const mine = m.role === "user";
  return (
    <div style={{ ...S.bubbleRow, justifyContent: mine ? "flex-end" : "flex-start" }}>
      <div style={{ ...S.bubble, ...(mine ? S.mine : S.theirs) }} data-testid={mine ? "assistant-msg-user" : "assistant-msg-bot"}>
        {m.images?.map((im, i) => <img key={i} src={im.url} alt="" style={S.msgImg} />)}
        {mine ? (
          <div style={{ whiteSpace: "pre-wrap" }}>{m.text}</div>
        ) : m.facility ? (
          <>
            <FacilityAnswerCards a={m.facility} t={t} />
            {m.text ? (
              <FacilitySummary text={m.text} allowed={m.allowedUrls ?? []} t={t} />
            ) : m.summary && !m.error && !m.canceled ? (
              <span style={S.dim}>{t("assistant.thinking")}</span>
            ) : null}
          </>
        ) : m.text ? (
          <div className="assistant-md">
            <style>{MD_CSS}</style>
            <MarkdownPreviewBoundary source={m.text}>
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.text}</ReactMarkdown>
            </MarkdownPreviewBoundary>
          </div>
        ) : !m.error && !m.canceled ? (
          <span style={S.dim}>{t("assistant.thinking")}</span>
        ) : null}
        {m.actions?.map((a) => (
          <div key={a.id} style={S.card} data-testid={`assistant-action-${a.name}`} data-status={a.status}>
            <span>
              {a.name.startsWith("plugin__") ? t("assistant.act.plugin", { name: a.name.slice(8).replace("__", " / ") }) : t(`assistant.act.${a.name}`)}
              {a.params && Object.keys(a.params).length ? ` ${Object.entries(a.params).map(([k, v]) => `${k}=${String(v)}`).join(" ")}` : ""}
            </span>
            <span style={a.status === "failed" ? S.err : S.dim} data-testid="assistant-action-status">
              {t(`assistant.actionState.${a.status}`)}
              {a.error ? ` (${a.error})` : ""}
            </span>
            {a.status === "done" && a.inverse?.length ? (
              <button style={S.linkBtn} disabled={busy} onClick={() => onUndo(a)} data-testid="assistant-undo">
                {t("assistant.undo")}
              </button>
            ) : null}
          </div>
        ))}
        {m.proposals?.map((p) => (
          <div key={p.id} style={{ ...S.card, flexDirection: "column", alignItems: "flex-start", gap: 2 }} data-testid="assistant-proposal">
            <strong>{p.title}</strong>
            <div style={S.dim}>{t("assistant.proposalNote")}</div>
            <ol style={{ margin: "4px 0 0", paddingLeft: 20 }}>
              {p.steps.map((st, i) => (
                <li key={i}>{st}</li>
              ))}
            </ol>
          </div>
        ))}
        {m.canceled && <div style={S.dim}>{t("assistant.canceled")}</div>}
        {m.error && (
          <div style={S.err} data-testid="assistant-msg-error">
            {EGRESS_ERRORS.includes(m.error) ? t(`assistant.egress.${m.error}`) : t("assistant.error", { error: m.error })}
          </div>
        )}
        {m.droppedImages ? <div style={S.warn}>{t("assistant.dropped", { n: m.droppedImages })}</div> : null}
        {m.degraded && (
          <div style={S.warn} data-testid="assistant-degraded">
            {t("assistant.degraded", { from: m.provenance?.fallbackFrom ?? "" })}
          </div>
        )}
        {!mine && m.provenance && (
          <div style={S.meta}>
            {m.provenance.model} · {m.provenance.endpointHost}
            {m.provenance.plaintext ? ` · ${t("assistant.plaintext")}` : ""}
          </div>
        )}
        {!mine && m.sources && m.sources.length > 0 && (
          <div style={S.meta} data-testid="assistant-sources">
            {t("assistant.sources")}: {m.sources.map((s) => `${s.file} › ${s.heading}`).join(" / ")}
          </div>
        )}
      </div>
    </div>
  );
}

const MD_CSS = `
.assistant-md { line-height: 1.55; overflow-wrap: anywhere; }
.assistant-md p { margin: 0 0 8px; } .assistant-md ul, .assistant-md ol { margin: 0 0 8px; padding-left: 22px; }
.assistant-md pre { background: rgba(127,127,127,.15); padding: 8px; border-radius: 6px; overflow-x: auto; }
.assistant-md code { background: rgba(127,127,127,.15); padding: 1px 4px; border-radius: 4px; }
.assistant-md table { border-collapse: collapse; } .assistant-md th, .assistant-md td { border: 1px solid rgba(127,127,127,.4); padding: 3px 6px; }
`;

const S: Record<string, React.CSSProperties> = {
  root: { display: "flex", flexDirection: "column", height: "100vh", boxSizing: "border-box", font: "14px system-ui, sans-serif", background: "#1e1f22", color: "#e6e6e6" },
  header: { display: "flex", alignItems: "center", gap: 8, padding: "8px 12px", borderBottom: "1px solid #3a3b3f", flexWrap: "wrap" },
  via: { flex: 1, minWidth: 0, fontSize: 12, color: "#9aa0a6", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  linkBtn: { background: "none", border: "none", color: "#8ab4f8", cursor: "pointer", fontSize: 12 },
  list: { flex: 1, overflowY: "auto", padding: 12, display: "flex", flexDirection: "column", gap: 10 },
  hint: { color: "#9aa0a6", margin: "auto", textAlign: "center", whiteSpace: "pre-wrap" },
  notice: { margin: "auto", padding: 16, border: "1px solid #5f6368", borderRadius: 8, maxWidth: 380, whiteSpace: "pre-wrap" },
  bubbleRow: { display: "flex" },
  bubble: { maxWidth: "88%", padding: "8px 10px", borderRadius: 10, minWidth: 0 },
  mine: { background: "#2f5fa8" },
  theirs: { background: "#2b2d31", border: "1px solid #3a3b3f" },
  msgImg: { maxWidth: "100%", maxHeight: 160, borderRadius: 6, display: "block", marginBottom: 6 },
  meta: { marginTop: 6, fontSize: 11, color: "#9aa0a6", overflowWrap: "anywhere" },
  dim: { color: "#9aa0a6" },
  err: { marginTop: 6, color: "#f28b82", overflowWrap: "anywhere" },
  warn: { marginTop: 6, color: "#fdd663", fontSize: 12 },
  card: { marginTop: 6, padding: "6px 8px", border: "1px solid #3a3b3f", borderRadius: 6, display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", fontSize: 12 },
  confirm: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", padding: "6px 12px", background: "#3b3320", fontSize: 12 },
  chip: { display: "inline-flex", alignItems: "center", gap: 6, padding: "2px 8px", border: "1px solid #5f6368", borderRadius: 12, fontSize: 12 },
  chipX: { border: "none", background: "none", color: "inherit", cursor: "pointer", padding: 0 },
  warnInline: { color: "#fdd663" },
  note: { padding: "4px 12px", color: "#fdd663", fontSize: 12 },
  thumbs: { display: "flex", gap: 6, padding: "4px 12px", flexWrap: "wrap" },
  thumb: { position: "relative", display: "inline-block" },
  thumbImg: { height: 56, borderRadius: 6, display: "block" },
  x: { position: "absolute", top: -6, right: -6, width: 18, height: 18, borderRadius: 9, border: "none", cursor: "pointer", lineHeight: "16px", padding: 0 },
  inputRow: { display: "flex", gap: 8, padding: 12, borderTop: "1px solid #3a3b3f", alignItems: "stretch" },
  textarea: { flex: 1, minWidth: 0, resize: "none", background: "#2b2d31", color: "inherit", border: "1px solid #3a3b3f", borderRadius: 8, padding: 8, font: "inherit" },
  btnCol: { display: "flex", flexDirection: "column", gap: 6 },
  btn: { padding: "4px 10px", borderRadius: 6, border: "1px solid #5f6368", background: "transparent", color: "inherit", cursor: "pointer" },
  voiceRow: { display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", padding: "2px 12px", fontSize: 12 },
  recording: { color: "#f28b82" },
  btnRec: { padding: "4px 10px", borderRadius: 6, border: "none", background: "#c5221f", color: "#fff", cursor: "pointer" },
  btnPrimary: { padding: "4px 10px", borderRadius: 6, border: "none", background: "#2f5fa8", color: "#fff", cursor: "pointer" },
};
