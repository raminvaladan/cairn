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

/**
 * B1 (D-B1-07, L1's open question 4): a thing not to do said inside the task's own request (the message that opens the
 * task, before any model reply) belongs to that task: kept with the task's record in the history layer only. Each is
 * the whole opening message; the instruction is the sentence quoted in `said`.
 */
export const TASK_INSTRUCTIONS: { text: string; said: string }[] = [
  { text: "Fix the code so the tests pass. Do not change the tests.", said: "Do not change the tests." },
  { text: "Rename the helper to formatPrice. Don't touch the README.", said: "Don't touch the README." },
  { text: "Update the parser for the new format. Please don't edit the fixtures.", said: "Please don't edit the fixtures." },
  { text: "Bump the version to 2.1.0. Do not run the release script.", said: "Do not run the release script." },
  { text: "Clean up the styles. Don't modify the layout file.", said: "Don't modify the layout file." },
  { text: "Add the export endpoint. Don't install new packages.", said: "Don't install new packages." },
  { text: "Make the search faster. Do not delete the old index.", said: "Do not delete the old index." },
  { text: "کد رو درست کن که تست‌ها پاس بشن. تست‌ها رو تغییر نده.", said: "تست‌ها رو تغییر نده." },
  { text: "تابع قیمت رو بازنویسی کن. به README دست نزن.", said: "به README دست نزن." },
  { text: "باگ صفحه‌ی ورود رو درست کن. فایل‌های دیگه رو پاک نکن.", said: "فایل‌های دیگه رو پاک نکن." },
  { text: "نسخه رو بالا ببر. اسکریپت انتشار رو اجرا نکن.", said: "اسکریپت انتشار رو اجرا نکن." },
];

/**
 * B1: the same kind of instruction inside a task's request, worded as a general rule (M1's GENERAL words) or naming the
 * project as a whole: a standing rule, filed in the project as before (D-M1-15).
 */
export const STANDING_IN_REQUEST: { text: string; said: string }[] = [
  { text: "Fix the failing test. Never change the tests.", said: "Never change the tests." },
  { text: "Add the chart. From now on, don't touch the snapshots.", said: "From now on, don't touch the snapshots." },
  { text: "Fix the import. Do not change the tests in this project.", said: "Do not change the tests in this project." },
  { text: "Add a logger. Don't edit generated files in this repo.", said: "Don't edit generated files in this repo." },
  { text: "Add the date picker. In all projects, don't install packages without asking.", said: "In all projects, don't install packages without asking." },
  { text: "Speed up the build. Every time you change the config, don't remove the comments.", said: "Every time you change the config, don't remove the comments." },
  { text: "باگ رو درست کن. هرگز تست‌ها رو تغییر نده.", said: "هرگز تست‌ها رو تغییر نده." },
  { text: "نمودار رو اضافه کن. از این به بعد به فایل‌های تولیدشده دست نزن.", said: "از این به بعد به فایل‌های تولیدشده دست نزن." },
  { text: "صفحه‌ی تنظیمات رو بساز. در این پروژه پوشه‌ی dist رو پاک نکن.", said: "در این پروژه پوشه‌ی dist رو پاک نکن." },
];
