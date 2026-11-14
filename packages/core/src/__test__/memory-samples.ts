/**
 * M1: the sample sentences for the filing step's layer rule (the supervisor's review of 2026-11-15), English and
 * Persian, each list at least 8. Used by `memory/filing.test.ts` (the rule alone) and `memory/m1-memory.net.test.ts`
 * (through the loop, across projects).
 */

/** Corrections of this task: filed in the project, never on another project's card. */
export const TASK_CORRECTIONS = [
  "No, make the button blue.",
  "No, the header should be bold.",
  "Stop, use the other file.",
  "Wrong file, I meant the settings page.",
  "Undo that, put the old title back.",
  "I said a table, not a list.",
  "Don't add a footer.",
  "نه، فونت رو بزرگ‌تر کن.",
  "نه، دکمه رو آبی کن.",
  "اشتباه شد، رنگ پس‌زمینه باید سفید باشه.",
];

/** Corrections worded as a general rule: filed about the person, on the card in every project. */
export const GENERAL_RULES = [
  "No, never use default exports.",
  "No, always write the test first.",
  "Don't do that: from now on put each component in its own file.",
  "Wrong: I prefer named functions over arrow functions.",
  "No, every time you add a dependency, pin its version.",
  "نه، همیشه اول تست بنویس.",
  "نه، هرگز از any استفاده نکن.",
  "اشتباه بود؛ از این به بعد کامنت‌ها رو انگلیسی بنویس.",
];

/** New requests that open with "Actually," or "Instead,": no correction. */
export const NEW_REQUESTS = [
  "Actually, add a footer too.",
  "Actually, can you also write a README?",
  "Actually, one more thing: add dark mode.",
  "Actually, let's also add a search box.",
  "Instead, make a second version with a sidebar.",
  "Instead, build the settings page next.",
  "Instead, show the totals at the top.",
  "Instead, start with the login page.",
];

/** "Actually," / "Instead," with a negation or a reference to what the model did: a correction. */
export const SOFT_CORRECTIONS = ["Actually, that's not what I meant.", "Instead of your change, keep the old loop.", "Actually, you broke the build.", "Actually no, keep it red.", "Instead, undo the rename."];
