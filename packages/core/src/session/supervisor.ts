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
    description: "Open one independent visible session and send its first message. For this request use start_session first, without setting project criteria or splitting work. Use only for the person's explicit request. Cairn asks before opening it. Omit project for this project, model for automatic selection. Wait for its response.",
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

type Enabled = ReturnType<ProviderService["enabledModels"]>[number];
export function selectSessionModel(models: Enabled[], input: SupervisorInput): Enabled | undefined {
  const candidates = models.filter(m => m.passport.tools.supported !== "no");
  if (input.model) {
    const matches = candidates.filter(m => [m.id, m.modelKey, m.displayName].includes(input.model!));
    return matches.length === 1 ? matches[0] : undefined;
  }
  const simple = input.complexity === "simple";
  const strong = candidates.filter((m) => m.passport.tier === "strong" || m.passport.tier === "frontier");
  const pool = !simple && strong.length ? strong : candidates;
  const price = (m: Enabled) => m.passport.prices ? m.passport.prices.inputPerMTok + m.passport.prices.outputPerMTok : Infinity;
  return pool.sort((a, b) => price(a) - price(b) || a.id.localeCompare(b.id))[0];
}
