/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
/** 切り抜きの箱を mm で決める欄。箱の持ち主は 3D ビューで、ハンドルのドラッグもここに反映する。 */
import { useEffect, useState, type CSSProperties } from "react";
import { useI18n } from "../i18n/i18n";
import { boxVolumeMm3, type PatientBox, type Vec } from "../viewer/patientBox";
import type { VtkVolumeView } from "../viewer/vtkVolumeView";
import { boxAroundPoints, boxFromText, boxToText } from "../viewer/savedBox";
import type { useSavedBoxes } from "./useSavedBoxes";

type BoxView = Pick<VtkVolumeView, "setClipBox" | "resetClipBox" | "subscribeClipBox" | "autoCropBox" | "getVoxelSpacing">;

interface Props {
  view: BoxView;
  /** 選んでいる目印の位置（LPS mm）。 */
  point: Vec | null;
  /** 見えている目印の位置。 */
  points: Vec[];
  saved: ReturnType<typeof useSavedBoxes>;
  /** 箱の範囲を切り出して保存する。1 本のシリーズに紐づかない表示では null。 */
  onSave: ((box: PatientBox) => void) | null;
}

const show = (v: number) => (Math.round(v * 10) / 10).toFixed(1);

export function ClipBoxPanel({ view, point, points, saved, onSave }: Props) {
  const { t } = useI18n();
  const [box, setBox] = useState<PatientBox | null>(null);
  const [cube, setCube] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [margin, setMargin] = useState("0");
  const [name, setName] = useState("");
  const [picked, setPicked] = useState("");

  useEffect(() => view.subscribeClipBox(setBox), [view]);
  if (!box) return null;

  const apply = (next: PatientBox) => {
    const res = view.setClipBox(next);
    if (!res.ok) setMessage(t(res.reason === "empty" ? "viewer3d.clipBox.outside" : res.reason === "axes" ? "viewer3d.clipBox.axes" : "viewer3d.clipBox.invalid"));
    else setMessage(res.clamped.some(Boolean) ? t("viewer3d.clipBox.clamped") : null);
    return res.ok;
  };
  const marginMm = margin.trim() === "" ? NaN : Number(margin);
  const surround = () => {
    const spacing = view.getVoxelSpacing();
    const around = spacing && boxAroundPoints(points, box.axes, marginMm, spacing, box.frameOfReferenceUid);
    if (around && apply(around.box) && around.widened) setMessage(t("viewer3d.clipBox.widened"));
  };
  const autoCrop = () => {
    const next = view.autoCropBox();
    if (next && apply(next.box) && !next.trimmed) setMessage(t("viewer3d.clipBox.noBorder"));
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(boxToText({ ...box, frameOfReferenceUid: saved.forUid }));
      setMessage(t("viewer3d.clipBox.copied"));
    } catch {
      setMessage(t("viewer3d.clipBox.clipboardFailed"));
    }
  };
  const paste = async () => {
    let text: string;
    try {
      text = await navigator.clipboard.readText();
    } catch {
      setMessage(t("viewer3d.clipBox.clipboardFailed"));
      return;
    }
    const parsed = boxFromText(text, saved.forUid);
    if (parsed.ok) apply(parsed.box);
    else setMessage(t(parsed.reason === "frame" ? "viewer3d.clipBox.otherFrame" : "viewer3d.clipBox.badText"));
  };
  const save = async () => {
    const label = name.trim() || t("viewer3d.clipBox.defaultName", { n: saved.boxes.length + 1 });
    setName("");
    if (!(await saved.save(label, box))) setMessage(t("viewer3d.clipBox.storeFailed"));
  };
  const chosen = saved.boxes.find((b) => b.id === picked);
  const setCenter = (i: number, v: number) => apply({ ...box, center: box.center.map((c, a) => (a === i ? v : c)) as Vec });
  const setSize = (i: number, v: number) => apply({ ...box, size: box.size.map((s, a) => (cube || a === i ? v : s)) as Vec });

  return (
    <div data-testid="viewer3d-clipbox" style={column}>
      <Row label={t("viewer3d.clipBox.center")} names={["L", "P", "S"]} values={box.center} onCommit={setCenter} id="center" />
      <Row label={t("viewer3d.clipBox.size")} names={["X", "Y", "Z"].map((a) => t("viewer3d.clipBox.axis", { axis: a }))} values={box.size} onCommit={setSize} id="size" />
      <div style={row}>
        <span data-testid="viewer3d-clipbox-volume">{t("viewer3d.clipBox.volume", { volume: (boxVolumeMm3(box) / 1000).toFixed(2) })}</span>
        <label style={row}>
          <input
            type="checkbox"
            data-testid="viewer3d-clipbox-cube"
            checked={cube}
            onChange={(e) => {
              setCube(e.target.checked);
              // いまの範囲を削らないよう、一番長い辺にそろえる。
              if (e.target.checked) apply({ ...box, size: box.size.map(() => Math.max(...box.size)) as Vec });
            }}
          />
          {t("viewer3d.clipBox.cube")}
        </label>
      </div>
      <div style={row}>
        <button data-testid="viewer3d-clipbox-point" style={button} disabled={!point} title={point ? undefined : t("viewer3d.clipBox.noPoint")} onClick={() => point && apply({ ...box, center: point })}>
          {t("viewer3d.clipBox.toPoint")}
        </button>
        <button data-testid="viewer3d-clipbox-reset" style={button} onClick={() => { view.resetClipBox(); setMessage(null); }}>
          {t("viewer3d.clipBox.reset")}
        </button>
      </div>
      <div style={row}>
        <button data-testid="viewer3d-clipbox-surround" style={button} disabled={!points.length || !(marginMm >= 0)} title={points.length ? undefined : t("viewer3d.clipBox.noPoints")} onClick={surround}>
          {t("viewer3d.clipBox.surround")}
        </button>
        <span>{t("viewer3d.clipBox.margin")}</span>
        <input data-testid="viewer3d-clipbox-margin" inputMode="decimal" style={{ width: 40 }} value={margin} onChange={(e) => setMargin(e.target.value)} />
        mm
      </div>
      <div style={wrap}>
        <button data-testid="viewer3d-clipbox-auto" style={button} onClick={autoCrop}>{t("viewer3d.clipBox.auto")}</button>
        <button data-testid="viewer3d-clipbox-copy" style={button} disabled={!saved.forUid} onClick={() => void copy()}>{t("viewer3d.clipBox.copy")}</button>
        <button data-testid="viewer3d-clipbox-paste" style={button} disabled={!saved.forUid} onClick={() => void paste()}>{t("viewer3d.clipBox.paste")}</button>
      </div>
      {saved.forUid ? (
        <>
          <div style={row}>
            <input data-testid="viewer3d-clipbox-name" style={{ flex: 1, minWidth: 0 }} placeholder={t("viewer3d.clipBox.name")} value={name} onChange={(e) => setName(e.target.value)} />
            <button data-testid="viewer3d-clipbox-store" style={button} onClick={() => void save()}>{t("viewer3d.clipBox.store")}</button>
          </div>
          <div style={wrap}>
            <select data-testid="viewer3d-clipbox-list" style={{ flex: "1 1 100%", minWidth: 0 }} value={chosen ? picked : ""} onChange={(e) => setPicked(e.target.value)}>
              <option value="">{t(saved.boxes.length ? "viewer3d.clipBox.pick" : "viewer3d.clipBox.none")}</option>
              {saved.boxes.map((b) => <option key={b.id} value={b.id}>{b.label}</option>)}
            </select>
            <button data-testid="viewer3d-clipbox-recall" style={button} disabled={!chosen} onClick={() => chosen && apply(chosen)}>{t("viewer3d.clipBox.recall")}</button>
            <button data-testid="viewer3d-clipbox-delete" style={button} disabled={!chosen} onClick={() => chosen && void saved.remove(chosen.id)}>{t("viewer3d.clipBox.delete")}</button>
          </div>
        </>
      ) : (
        <div style={{ opacity: 0.6 }}>{t("viewer3d.clipBox.noFrame")}</div>
      )}
      <button data-testid="viewer3d-clipbox-save" style={button} disabled={!onSave} title={onSave ? undefined : t("viewer3d.clipBox.noSave")} onClick={() => onSave?.(box)}>
        {t("viewer3d.clipBox.save")}
      </button>
      {message && <div data-testid="viewer3d-clipbox-message" style={{ color: "#ffb74d" }}>{message}</div>}
    </div>
  );
}

function Row({ label, names, values, onCommit, id }: { label: string; names: string[]; values: Vec; onCommit: (i: number, v: number) => void; id: string }) {
  return (
    <div style={row}>
      <span style={{ width: 52, flex: "none", opacity: 0.7 }}>{label}</span>
      {values.map((v, i) => (
        <label key={i} style={{ ...row, gap: 2, flex: 1, minWidth: 0 }}>
          <span style={{ opacity: 0.6 }}>{names[i]}</span>
          <Field testId={`viewer3d-clipbox-${id}-${i}`} value={v} onCommit={(n) => onCommit(i, n)} />
        </label>
      ))}
    </div>
  );
}

/** 打っている間は文字のまま持ち、Enter か欄を離れたときに、変わっていれば反映する。 */
function Field({ value, onCommit, testId }: { value: number; onCommit: (v: number) => void; testId: string }) {
  const [text, setText] = useState<string | null>(null);
  const commit = () => {
    if (text !== null && text.trim() !== "" && text !== show(value) && Number.isFinite(Number(text))) onCommit(Number(text));
    setText(null);
  };
  return (
    <input
      data-testid={testId}
      inputMode="decimal"
      style={{ width: "100%", minWidth: 0 }}
      value={text ?? show(value)}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === "Enter" && commit()}
    />
  );
}

const column: CSSProperties = { display: "flex", flexDirection: "column", gap: 6, fontSize: 12, marginTop: 6 };
const row: CSSProperties = { display: "flex", alignItems: "center", gap: 6 };
const button: CSSProperties = { padding: "3px 8px", fontSize: 12, whiteSpace: "nowrap" };
const wrap: CSSProperties = { ...row, flexWrap: "wrap" };
