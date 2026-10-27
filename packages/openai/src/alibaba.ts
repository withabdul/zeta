import type { MediaSupport } from "@zeta/core";
import { OpenAiProvider, type OpenAiOptions } from "./openai";

// Alibaba Cloud Model Studio, Token Plan (Personal and Team), international. Token Plan has one region: Singapore.
// Its plans are for interactive use in coding and agent tools; scheduled and background calls are the owner's choice.

export const ALIBABA_ID = "alibaba";
export const ALIBABA_NAME = "Alibaba Model Studio";
export const ALIBABA_KEY_ENV = "ALIBABA_API_KEY";
export const ALIBABA_KEY_URL = "modelstudio.console.alibabacloud.com (Token Plan → My Subscription)";
export const ALIBABA_BASE_URL = "https://token-plan.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_DEFAULT_MODEL = "qwen3.8-max";

export interface AlibabaModel {
  value: string;
  label: string;
  description?: string;
  /** The model reads images. */
  vision?: boolean;
  /**
   * Values of `reasoning_effort` that the model takes, low to high. The API rejects other values.
   * Undefined = not documented for the model, so Zeta sends none.
   */
  effort?: ("low" | "medium" | "high" | "xhigh" | "max")[];
}

/**
 * Chat models of Token Plan (2026-10). The image, audio and video models are not chat models, so they are not here.
 * Effort levels from the API reference (qwen-api-via-openai-chat-completions, 2026-10-23).
 */
export const ALIBABA_MODELS: AlibabaModel[] = [
  { value: "qwen3.8-max", label: "Qwen3.8 Max", description: "Most capable Qwen", vision: true, effort: ["low", "medium", "xhigh"] },
  { value: "qwen3.8-flash", label: "Qwen3.8 Flash", description: "Fast and low cost", vision: true, effort: ["low", "medium", "xhigh"] },
  { value: "qwen3.7-max", label: "Qwen3.7 Max", description: "Text only" },
  { value: "qwen3.7-plus", label: "Qwen3.7 Plus", vision: true },
  { value: "qwen3.6-plus", label: "Qwen3.6 Plus", description: "Team edition" },
  { value: "qwen3.6-flash", label: "Qwen3.6 Flash" },
  { value: "deepseek-v4-pro", label: "DeepSeek V4 Pro", effort: ["high", "max"] },
  { value: "deepseek-v4.1-flash", label: "DeepSeek V4.1 Flash", effort: ["low", "high", "max"] },
  { value: "glm-5.3", label: "GLM-5.3", effort: ["low", "high", "max"] },
  { value: "glm-5.2", label: "GLM-5.2", effort: ["high", "max"] },
  { value: "kimi-k2.7-code", label: "Kimi K2.7 Code", description: "Team edition" },
  { value: "MiniMax-M2.5", label: "MiniMax M2.5", description: "Team edition" },
  { value: "auto", label: "Auto", description: "Token Plan picks the model" },
];

/** The media that a Token Plan model reads. Video goes as frames (prepareInput). */
export function alibabaAccepts(model: string): MediaSupport {
  return { image: ALIBABA_MODELS.some((m) => m.value === model && m.vision), video: false };
}

/** The effort levels of a Token Plan model; empty when none are documented. */
export function alibabaEfforts(model: string): readonly string[] {
  return ALIBABA_MODELS.find((m) => m.value === model)?.effort ?? [];
}

/** The key from ALIBABA_API_KEY, else the stored key. */
export function alibabaKey(stored: () => string | undefined): () => string | undefined {
  return () => process.env[ALIBABA_KEY_ENV] || stored();
}

export function alibabaProvider(o: Omit<OpenAiOptions, "baseUrl" | "name">): OpenAiProvider {
  // No output limit: the limit counts the thinking too (xhigh on Qwen3.8 can think for 262144 tokens), so the
  // loop's limit would cut the answer. The model's own limit applies.
  return new OpenAiProvider({ ...o, baseUrl: ALIBABA_BASE_URL, name: ALIBABA_NAME, sendMaxTokens: false });
}
