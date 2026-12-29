/*
 * Copyright (c) Visionary Imaging Services, Inc. All rights reserved.
 * Author: Tatsuaki Kobayashi
 */
import type { Decision, ResultStatus } from "./api";
import type { Tone } from "./styles";

export const statusTone = (s: ResultStatus | Decision): Tone =>
  s === "UNREVIEWED" ? "warn" : s === "REJECTED" ? "ng" : s === "REVOKED" ? "plain" : "ok";
