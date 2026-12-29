/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import type { ReportDetail, ReportPdfInfo } from "../api";
import { formatDateTime, formatDicomDate } from "../i18n/dateFormat";
import { PRINT_FONT } from "../print/PrintPages";

export interface ReportPdfKeyImage {
  src: string;
  width: number;
  height: number;
  caption: string;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

/** DICOM の人名（`姓^名=漢字=かな`）を読める形に。 */
export const pdfName = (pn: string) => pn.split("=").map((g) => g.replace(/\^+/g, " ").trim()).filter(Boolean).join("　");

/** 各ページの下端に入れる患者の識別。 */
export const reportPdfFooter = (info: ReportPdfInfo, t: Translate) =>
  [`${t("report.pdf.patientId")} ${info.patientId}`, pdfName(info.patientName), t("report.pdf.notForDiagnosis")]
    .filter(Boolean).join("　").slice(0, 300);

const CSS = `
@page { size: A4 portrait; }
html, body { margin: 0; padding: 0; background: #fff; color: #111; font-family: ${PRINT_FONT}; font-size: 10.5pt; line-height: 1.6; }
h1.doc { font-size: 16pt; margin: 0 0 3mm; }
table.id { width: 100%; border-collapse: collapse; margin-bottom: 4mm; font-size: 9.5pt; }
table.id th { text-align: left; white-space: nowrap; color: #444; font-weight: 600; padding: 0.5mm 3mm 0.5mm 0; vertical-align: top; width: 1%; }
table.id td { padding: 0.5mm 6mm 0.5mm 0; vertical-align: top; }
h2.sec { font-size: 11pt; border-bottom: 0.3mm solid #888; margin: 4mm 0 2mm; break-after: avoid; }
.body table { border-collapse: collapse; } .body th, .body td { border: 0.2mm solid #999; padding: 0.5mm 2mm; }
.body img { max-width: 100%; }
.body h1 { font-size: 13pt; } .body h2 { font-size: 12pt; } .body h3 { font-size: 11pt; }
.body h1, .body h2, .body h3 { break-after: avoid; }
.body p, .body li, .body tr { break-inside: avoid; orphans: 2; widows: 2; }
.body pre { white-space: pre-wrap; }
.history { white-space: pre-wrap; }
.ai-note { font-size: 9pt; color: #444; }
.keys { display: flex; flex-wrap: wrap; gap: 4mm; }
figure { width: calc(50% - 2mm); margin: 0; break-inside: avoid; text-align: center; }
figure img { max-width: 100%; max-height: 90mm; background: #000; }
figcaption { font-size: 8.5pt; color: #333; overflow-wrap: anywhere; }
`;

export function buildReportHtml(
  report: ReportDetail,
  info: ReportPdfInfo,
  keys: ReportPdfKeyImage[],
  t: Translate,
): string {
  const rows: [string, string][][] = [
    [[t("report.pdf.patientId"), info.patientId], [t("report.pdf.patientName"), pdfName(info.patientName)]],
    [[t("report.pdf.birthDate"), formatDicomDate(info.patientBirthDate)], [t("report.pdf.sex"), info.patientSex]],
    [[t("report.pdf.studyDate"), formatDicomDate(info.studyDate)], [t("report.pdf.accession"), info.accessionNumber]],
    [[t("report.pdf.study"), info.studyDescription], [t("report.pdf.referring"), pdfName(info.referringPhysician)]],
  ];
  // 日付の書き方は、画面と同じ利用者の設定に従う。
  const finalizedAt = formatDateTime(report.updatedAt);
  const body = renderToStaticMarkup(
    <body>
      <h1 className="doc">{report.title || t("report.title")}</h1>
      <table className="id">
        <tbody>
          {rows.map((cells, i) => (
            <tr key={i}>{cells.map(([label, value]) => [<th key={`h${label}`}>{label}</th>, <td key={label}>{value}</td>])}</tr>
          ))}
          <tr><th>{t("report.pdf.finalizedAt")}</th><td colSpan={3}>{finalizedAt}</td></tr>
        </tbody>
      </table>
      {report.clinicalHistory && (
        <>
          <h2 className="sec">{t("report.pdf.history")}</h2>
          <div className="history">{report.clinicalHistory}</div>
        </>
      )}
      <h2 className="sec">{t("report.pdf.body")}</h2>
      <div className="body">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{report.bodyMarkdown}</ReactMarkdown>
      </div>
      {info.aiDraftNote && <p className="ai-note">{info.aiDraftNote}</p>}
      {keys.length > 0 && (
        <>
          <h2 className="sec">{t("report.keyImages.title")}</h2>
          <div className="keys">
            {keys.map((k, i) => (
              <figure key={i}>
                <img src={k.src} width={k.width} height={k.height} style={{ height: "auto" }} alt="" />
                <figcaption>{k.caption}</figcaption>
              </figure>
            ))}
          </div>
        </>
      )}
      {report.participants.length > 0 && (
        <>
          <h2 className="sec">{t("report.participants.title")}</h2>
          {report.participants.map((p, i) => (
            <div key={i}>
              {t(`report.participationType.${p.participationType}`)}: {p.name}
              {p.organization ? `（${p.organization}）` : ""}
            </div>
          ))}
        </>
      )}
    </body>,
  );
  return `<!doctype html><html lang="ja"><head><meta charset="utf-8"><style>${CSS}</style></head>${body}</html>`;
}
