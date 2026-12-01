/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
// 検査の非表示（standalone のみ。web モードでは 404）。
import { httpGet, httpSend } from "../http";

const BASE = "/api/dbadmin/hidden";

/** 非表示にしている検査の StudyInstanceUID。 */
export const fetchHiddenStudies = () => httpGet<string[]>(BASE);
/** まとめて非表示にする・表示に戻す。返り値は反映後の一覧。 */
export const setStudiesHidden = (studyUids: string[], hidden: boolean) =>
  httpSend<string[]>(BASE, "POST", { studyUids, hidden });
