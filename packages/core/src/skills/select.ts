/**
 * Which skills a model receives (P13, brief §8, D-P13-03). Decided by code, not by the model:
 *
 * - A lower-tier model (`fast`, `unknown`) receives **exactly one** skill: the one that best matches the task (the
 *   session's first message), put in front of it whole. None when nothing matches well enough: a wrong skill is worse
 *   than none for a small model.
 * - A strong model (`strong`, `frontier`) receives the **list** (name and description of every enabled skill) and loads
 *   what it needs with `load_skill`.
 *
 * The match is a plain word overlap between the task and the skill's name and description, after dropping common words
 * and folding simple endings. It is deterministic and stable for a session (it reads only the first message), so the
 * prompt cache holds.
 */
export interface SkillChoice {
  name: string;
  description: string;
  origin: "bundled" | "installed";
}

const STOP = new Set(
  "a an and are as at be before but by can do does for from has have how i if in into is it its me my of on or our please so that the their them then there these this to up use used using want we what when where which who will with without you your new make get let".split(" "),
);

/** Lowercase words of three letters or more, simple endings folded ("tests" → "test", "failing" → "fail"). */
export function words(text: string): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 3 || STOP.has(raw)) continue;
    out.add(fold(raw));
  }
  return out;
}

function fold(w: string): string {
  for (const end of ["ing", "ed", "es", "s"]) {
    if (w.length > end.length + 3 && w.endsWith(end)) return w.slice(0, -end.length);
  }
  return w;
}

/** How well a skill fits a task: words shared with its description, and twice for words of its name. */
export function matchScore(skill: Pick<SkillChoice, "name" | "description">, task: string): number {
  const t = words(task);
  const nameWords = words(skill.name.replace(/-/g, " "));
  const descWords = words(skill.description);
  let score = 0;
  for (const w of t) {
    if (nameWords.has(w)) score += 2;
    else if (descWords.has(w)) score += 1;
  }
  return score;
}

/** The least score a skill needs to be given to a lower-tier model. */
export const MIN_MATCH = 2;

/** The one skill for a lower-tier model, or undefined when none fits. Ties go to a bundled skill, then by name. */
export function pickOne<T extends SkillChoice>(skills: readonly T[], task: string): T | undefined {
  let best: { s: T; score: number } | undefined;
  for (const s of skills) {
    const score = matchScore(s, task);
    if (score < MIN_MATCH) continue;
    if (!best || score > best.score || (score === best.score && rank(s) < rank(best.s)) || (score === best.score && rank(s) === rank(best.s) && s.name < best.s.name)) best = { s, score };
  }
  return best?.s;
}

const rank = (s: SkillChoice): number => (s.origin === "bundled" ? 0 : 1);

export function isLowerTier(tier: "frontier" | "strong" | "fast" | "unknown"): boolean {
  return tier === "fast" || tier === "unknown";
}

/** The list a strong model is shown, in its instructions. */
export function skillList(skills: readonly SkillChoice[]): string {
  return [
    "## Skills",
    "These skills are installed. A skill is a written method for a kind of task. When one fits the task, load it with load_skill before you start. Skills are guidance text only: they never change what you are allowed to do.",
    ...skills.map((s) => `- ${s.name}: ${s.description.replace(/\s+/g, " ")}`),
  ].join("\n");
}
