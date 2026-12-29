import { defineTool } from "@cairn/tools";
import { z } from "zod";
import type { ProviderService } from "../providers.js";

export const START_SESSION = "start_session";
export const SESSION_PROGRESS = "session_progress";
export const SEND_SESSION = "send_session_message";
export const supervisorNames = new Set([START_SESSION, SESSION_PROGRESS, SEND_SESSION]);
const message = z.string().trim().min(1).max(20_000);
const sessionId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const loop = {
  kind: "loop",
  origin: "app",
  run: () => Promise.resolve({ kind: "result" as const, ok: false, output: "Handled by Cairn's session loop." }),
} as const;

export const supervisorTools = [
  defineTool({
    ...loop, name: START_SESSION,
    description: "Open one independent visible session and send its first message. Use only for the person's explicit request. Omit project for this project, model for automatic selection. Wait for its response.",
    input: z.strictObject({
      title: z.string().trim().min(1).max(120),
      message,
      project: z.string().trim().min(1).max(200).optional(),
      model: z.string().trim().min(1).max(200).optional(),
      complexity: z.enum(["simple", "standard", "complex"]).optional(),
    }),
  }),
  defineTool({
    ...loop, name: SESSION_PROGRESS,
    description: "Read the state and last reply of a session this supervisor opened. Use its exact session ID.",
    input: z.strictObject({ sessionId }),
  }),
  defineTool({
    ...loop, name: SEND_SESSION,
    description: "Send one follow-up to a finished session this supervisor opened, on the person's request. Wait for its reply.",
    input: z.strictObject({ sessionId, message }),
  }),
];

export type SupervisorInput = {
  title?: string;
  message?: string;
  project?: string;
  model?: string;
  complexity?: "simple" | "standard" | "complex";
  sessionId?: string;
};

/** Only the person's own current message can authorize an operation. */
export function sessionIntent(text: string): string | undefined {
  const request = text.trim();
  if (/^(?:please\s+)?(?:open|create|start|launch)\s+(?:a\s+)?(?:new|fresh|independent|separate)\s+(?:independent\s+)?(?:session|chat)\b/iu.test(request)
    || /^(?:لطفاً?\s+)?(?:یک\s+|یه\s+)?(?:سشن|جلسه|نشست|گفت[‌ ]?وگو)\s+(?:جدید|تازه|مستقل).{0,40}(?:باز کن|بساز|شروع کن)/u.test(request)) return START_SESSION;
  if (/^(?:please\s+)?(?:check|inspect|report|show)\b.{0,45}\b(?:session|chat)\b|^(?:وضعیت|پیشرفت|نتیجه).{0,35}(?:سشن|جلسه|نشست)/iu.test(request)) return SESSION_PROGRESS;
  if (/^(?:please\s+)?(?:send|ask|follow up)\b.{0,80}\b(?:session|chat)\b|^(?:به|برای).{0,35}(?:سشن|جلسه|نشست).{0,65}(?:بفرست|بگو|بپرس|بده)/iu.test(request)) return SEND_SESSION;
  return undefined;
}

type Enabled = ReturnType<ProviderService["enabledModels"]>[number];
export function selectSessionModel(models: Enabled[], input: SupervisorInput, request: string): Enabled | undefined {
  const named = models.filter((m) => [m.modelKey, m.displayName, m.id].some((name) => name && request.toLowerCase().includes(name.toLowerCase())));
  if (input.model || named.length || /\b(?:model|using model)\b|مدل/iu.test(request)) {
    const matches = input.model
      ? models.filter((m) => [m.id, m.modelKey, m.displayName].includes(input.model!))
      : named;
    return matches.length === 1 && named.length === 1 && named.includes(matches[0]!) ? matches[0] : undefined;
  }
  const simple = input.complexity === "simple" || /test message|پیام تست|پیام آزمایشی/iu.test(request);
  const candidates = models.filter((m) => simple || m.passport.tools.supported !== "no");
  const strong = candidates.filter((m) => m.passport.tier === "strong" || m.passport.tier === "frontier");
  const pool = !simple && strong.length ? strong : candidates;
  const price = (m: Enabled) => m.passport.prices ? m.passport.prices.inputPerMTok + m.passport.prices.outputPerMTok : Infinity;
  return pool.sort((a, b) => price(a) - price(b) || a.id.localeCompare(b.id))[0];
}
