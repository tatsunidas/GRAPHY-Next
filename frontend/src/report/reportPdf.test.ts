// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import type { ReportDetail, ReportPdfInfo } from "../api";
import { buildReportHtml, pdfName, reportPdfFooter } from "./reportPdf";

const t = (k: string) => k;
const info: ReportPdfInfo = {
  patientId: "P-1", patientName: "YAMADA^TARO=山田^太郎", patientBirthDate: "19800102", patientSex: "M",
  studyDate: "20261211", studyDescription: "CT", accessionNumber: "A1", referringPhysician: "",
};
const report = {
  title: "<b>題</b>", updatedAt: "2026-12-11T03:00:00Z", clinicalHistory: "<script>x</script>",
  bodyMarkdown: "## 所見\n\n- **結節** <img src=x onerror=y>\n\n| a | b |\n|---|---|\n| 1 | 2 |",
  participants: [{ name: "佐藤", participationType: "AUTHOR", organization: "" }],
} as unknown as ReportDetail;

describe("reportPdf", () => {
  it("本文は Markdown を整形し、利用者の文字はタグとして解釈しない", () => {
    const html = buildReportHtml(report, info, [{ src: "data:image/png;base64,AA", width: 4, height: 3, caption: "L1 注記" }], t);
    const doc = new DOMParser().parseFromString(html, "text/html");
    expect(doc.querySelector(".body h2")!.textContent).toBe("所見");
    expect(doc.querySelectorAll(".body table tr")).toHaveLength(2);
    expect(doc.querySelector("h1")!.textContent).toBe("<b>題</b>");
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelectorAll("img")).toHaveLength(1);
    expect(doc.querySelector("figcaption")!.textContent).toBe("L1 注記");
    expect(doc.body.textContent).toContain("YAMADA TARO　山田 太郎");
    expect(doc.body.textContent).toContain("1980-01-02");
    expect(doc.body.textContent).toContain("佐藤");
  });

  it("人名の整形と、下端の文字", () => {
    expect(pdfName("A^B^^")).toBe("A B");
    expect(reportPdfFooter(info, t)).toBe("report.pdf.patientId P-1　YAMADA TARO　山田 太郎　report.pdf.notForDiagnosis");
  });
});
