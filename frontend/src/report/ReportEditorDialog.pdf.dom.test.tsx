// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const detail = {
  id: "r1", patientId: "P", studyInstanceUid: "1.2", title: "T", reportType: "GENERAL", status: "FINAL", bodyMarkdown: "本文",
  clinicalHistory: null, referringPhysician: null, updatedAt: "2026-12-11T00:00:00Z", pdfSopInstanceUid: null,
  participants: [], keyImages: [{ id: "k", sopInstanceUid: "9", seriesInstanceUid: "8", frameNumber: null, label: "L", annotation: null, sortOrder: 0 }],
};
const saveReportPdf = vi.fn(async (_id: string, _b64: string) => ({ ...detail, pdfSopInstanceUid: "1.9" }));
const renderKeyImage = vi.fn(async () => ({ src: "data:image/png;base64,AA", width: 2, height: 2, frames: 1 }));
const printRender = vi.fn(async (_req: { html: string; footer?: string }) => ({ ok: true, bytes: new Uint8Array([37, 80, 68, 70]) }));

vi.mock("../api", () => ({
  getReport: vi.fn(async () => detail),
  listReportsByStudy: vi.fn(async () => []),
  getReportPdfInfo: vi.fn(async () => ({ patientId: "P-1", patientName: "N", patientBirthDate: "", patientSex: "", studyDate: "", studyDescription: "", accessionNumber: "", referringPhysician: "" })),
  saveReportPdf: (id: string, b64: string) => saveReportPdf(id, b64),
}));
vi.mock("../desktopBridge", () => ({ desktop: () => ({ printRender, saveFile: vi.fn(async () => ({ ok: true })) }) }));
vi.mock("../print/printKeyImages", () => ({ renderKeyImage: () => renderKeyImage() }));
vi.mock("./analysisResultStore", () => ({ useAnalysisResults: () => [] }));
vi.mock("./KeyImageGrid", () => ({ KeyImageGrid: () => null }));
vi.mock("../viewer/keyImageStore", () => ({ refreshKeyImages: vi.fn() }));

import { I18nProvider } from "../i18n/i18n";
import { ReportEditorDialog } from "./ReportEditorDialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const click = async (id: string) => act(async () => { q(id)!.click(); await new Promise((r) => setTimeout(r, 0)); });

describe("ReportEditorDialog の PDF", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.clearAllMocks();
  });

  it("確定済みで、既定のまま DICOM に保存する。2 回目は確認し、取り消すと送らない", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    await act(async () => {
      createRoot(host).render(<I18nProvider><ReportEditorDialog open onClose={() => {}} study={{ studyInstanceUid: "1.2", patientId: "P" } as never} series={null} mode="standalone" reportId="r1" /></I18nProvider>);
      await new Promise((r) => setTimeout(r, 0));
    });
    expect((q("report-pdf-keys") as HTMLInputElement).checked).toBe(true);
    await click("report-pdf-dicom");
    expect(renderKeyImage).toHaveBeenCalledTimes(1);
    expect(printRender.mock.calls[0][0].footer).toContain("P-1");
    expect(saveReportPdf).toHaveBeenCalledWith("r1", btoa("%PDF"));
    expect(q("report-pdf-status")!.textContent).not.toBe("");

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await click("report-pdf-dicom");
    expect(confirm).toHaveBeenCalled();
    expect(saveReportPdf).toHaveBeenCalledTimes(1);

    await click("report-pdf-keys");
    await click("report-pdf-file");
    expect(renderKeyImage).toHaveBeenCalledTimes(1);
  });
});
