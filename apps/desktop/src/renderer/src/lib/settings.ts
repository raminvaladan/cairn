/**
 * ST1 (Ramin's item 30): every setting the window offers, with its section and its one plain line, in one list, so
 * the page, its search and its proof read the same words. A setting is here only when a real capability in Cairn
 * stands behind it and a person has a reason to change it (his clarification of item 30). Each is read and written
 * through the operation that already owns it, so its meaning is unchanged (D-ST1-01).
 *
 * `scope: "project"` rows have a value of their own for the open project as well as the general one; the page says
 * which one wins there. `locked` rows show their lock and why (item 20: a person's setting may only make Cairn
 * stricter, so a control that could loosen is not offered).
 */

export type SectionId = "account" | "models" | "appearance" | "work" | "knowledge" | "memory" | "map" | "skills" | "mcp" | "notifications" | "sessions" | "network" | "app" | "privacy";

export const SECTIONS: readonly { id: SectionId; title: string }[] = [
  { id: "account", title: "Account" },
  { id: "models", title: "Models and keys" },
  { id: "appearance", title: "Appearance" },
  { id: "work", title: "How the model works" },
  { id: "knowledge", title: "Knowledge and lessons" },
  { id: "memory", title: "Memory" },
  { id: "map", title: "Project knowledge" },
  { id: "skills", title: "Skills" },
  { id: "mcp", title: "MCP servers" },
  { id: "notifications", title: "Notifications" },
  { id: "sessions", title: "Old sessions" },
  { id: "network", title: "Network" },
  { id: "app", title: "App" },
  { id: "privacy", title: "Privacy and your data" },
];

export interface SettingDef {
  id: string;
  section: SectionId;
  label: string;
  /** The one plain line under the label. */
  line: string;
  scope: "general" | "project";
  /** Other words a person might search with. */
  keywords?: string;
}

export const SETTINGS: readonly SettingDef[] = [
  { id: "upfork-account", section: "account", label: "UpFork account", line: "Signs Cairn in to UpFork for its lesson library and the MCP tools it shares.", scope: "general", keywords: "sign in sign out login" },
  { id: "github-account", section: "account", label: "GitHub", line: "Lets Cairn push branches and open pull requests as you.", scope: "general", keywords: "sign in git pull request" },
  { id: "auto-replace-model", section: "models", label: "Replace withdrawn models automatically", line: "Continue on an eligible model when the provider withdraws the one in use.", scope: "general", keywords: "automatic switch 503 fallback" },
  { id: "backup-model", section: "models", label: "Backup model", line: "If you choose a backup, Cairn can use its account, price and provider instead.", scope: "general", keywords: "fallback replacement switch" },
  { id: "accounts", section: "models", label: "Provider keys", line: "The model providers Cairn can use, with their models. A key goes to secure storage and only ever to its provider.", scope: "general", keywords: "api key openai anthropic provider model add remove test" },
  { id: "theme", section: "appearance", label: "Theme", line: "Light, dark, or follow Windows.", scope: "general", keywords: "dark light colour" },
  { id: "learning", section: "work", label: "Learning mode", line: "After each task the model explains what it did and why, in plain words.", scope: "general", keywords: "explain teach" },
  { id: "orchestra", section: "work", label: "Splitting a large task", line: "Choose how Cairn splits a task. Never also disables independent session requests. Opening a session always requires approval.", scope: "general", keywords: "orchestra workers parallel" },
  { id: "no-progress", section: "work", label: "Stop after the same failure", line: "The checks loop goes on until the checks that define done pass; it stops when the same failure comes back this many rounds in a row.", scope: "general", keywords: "verify loop rounds checks" },
  { id: "contract-wait", section: "work", label: "Wait for me to confirm every task's criteria", line: "Work starts only after you agree to what done means, for every task, not only large ones.", scope: "general", keywords: "acceptance criteria contract" },
  { id: "checker-model", section: "work", label: "Separate checker model", line: "Use this model for review when it differs from the builder and is at least as capable. Otherwise review in a fresh session on the builder's model.", scope: "general", keywords: "review tier verification" },
  { id: "checker-always", section: "work", label: "Check every task separately", line: "A separate checker in a fresh context judges every task with criteria, not only a large one.", scope: "general", keywords: "checker review" },
  { id: "large", section: "work", label: "When a task counts as large", line: "From this many criteria, words or changed files, a task's criteria wait for you and a separate checker runs. You can lower Cairn's numbers, not raise them.", scope: "general", keywords: "size criteria words files threshold" },
  { id: "ask-default", section: "work", label: "Go on with the recommended answer after", line: "A question whose answer can be undone goes on with the recommended answer when nobody answers in time.", scope: "general", keywords: "question card default timeout minutes" },
  { id: "ask-no-assume", section: "work", label: "Never assume: ask me every question", line: "The model makes no assumption card; every open decision becomes a question for you.", scope: "general", keywords: "assumption question" },
  { id: "ask-stops", section: "work", label: "Every question stops the work", line: "While a question waits, the work waits too, even when other steps could go on.", scope: "general", keywords: "question stop wait" },
  { id: "never-assumed", section: "work", label: "Always ask before deleting, publishing, paying or sending", line: "These are never assumed and never answered by a default.", scope: "general", keywords: "delete publish pay send permission" },
  { id: "knowledge", section: "knowledge", label: "UpFork knowledge", line: "Before work, Cairn looks up lessons other builds learned about the packages in use. Only search words leave this computer.", scope: "project", keywords: "lessons library preflight" },
  { id: "lessons", section: "knowledge", label: "Lessons from this project", line: "Whether Cairn may draft lessons from this project for you to send. Nothing is sent without you.", scope: "project", keywords: "draft send share" },
  { id: "sharing", section: "knowledge", label: "Share the lessons I send", line: "The lessons you choose to send are published for others; in return the knowledge has no quota.", scope: "general", keywords: "publish quota" },
  { id: "memory", section: "memory", label: "Memory", line: "Cairn remembers what you told it and what it learned, encrypted on this computer. What it remembers is on the Memory page.", scope: "project", keywords: "remember forget" },
  { id: "map", section: "map", label: "Project knowledge", line: "Cairn keeps a map of each project's code (files, names, uses) on this computer so the model finds things faster.", scope: "project", keywords: "map index code" },
  { id: "skills", section: "skills", label: "Skills", line: "Turn skills on or off, add your own or remove them on the Skills page.", scope: "general", keywords: "skill" },
  { id: "mcp", section: "mcp", label: "MCP servers", line: "Add servers, and choose per tool whether it runs, asks first or is off, on the MCP servers page.", scope: "general", keywords: "mcp tools server" },
  { id: "notify", section: "notifications", label: "Tell me when work ends or needs me", line: "A Windows notification when a task ends, stops for a question or gets stuck, while no Cairn window is in front.", scope: "general", keywords: "notification alert" },
  { id: "auto-archive", section: "sessions", label: "Archive sessions untouched for", line: "Old sessions leave the sidebar but stay in search. Never one that is working, waiting for you or pinned.", scope: "general", keywords: "archive old sessions sidebar" },
  { id: "proxy", section: "network", label: "Proxy", line: "How Cairn reaches the providers: through Windows' proxy, directly, or through a proxy you name.", scope: "general", keywords: "proxy socks http network" },
  { id: "attempts", section: "network", label: "Attempts per call", line: "How many times a model call is tried on a bad connection before Cairn says it failed.", scope: "general", keywords: "retry network" },
  { id: "keep-awake", section: "app", label: "Keep the computer awake while a task runs", line: "Only on mains power; the computer may sleep again when the task ends.", scope: "general", keywords: "sleep power" },
  { id: "leaves", section: "privacy", label: "What leaves this computer", line: "Your keys go only to their providers. UpFork gets search words when its knowledge is on, and a lesson only when you send it. Sessions, memory and the project map stay here.", scope: "general", keywords: "privacy data" },
  { id: "transfer", section: "privacy", label: "Settings file", line: "Save these settings to a file and read them on another computer. Keys, sign-ins and accounts are never in it.", scope: "general", keywords: "export import backup file" },
];

/** The rows a search leaves (its words in the label, the line, the section's title or the keywords); all with none. */
export function searchSettings(query: string, defs: readonly SettingDef[] = SETTINGS): SettingDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...defs];
  return defs.filter((d) => {
    const text = `${d.label} ${d.line} ${SECTIONS.find((s) => s.id === d.section)?.title ?? ""} ${d.keywords ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The sections that have a row left, in order (an empty section is not shown). */
export function sectionsOf(rows: readonly SettingDef[]): { id: SectionId; title: string }[] {
  return SECTIONS.filter((s) => rows.some((r) => r.section === s.id));
}

/**
 * Which value wins for the open project, in words: a project's "off" wins over the general "on"; the general "off"
 * wins everywhere. Both are switches that can only make Cairn do less, so the stricter one wins.
 */
export function winsWords(general: boolean, project: boolean, projectName: string): { on: boolean; words: string } {
  if (!general) return { on: false, words: `Off for ${projectName}: the general switch is off, and it wins over every project.` };
  if (!project) return { on: false, words: `Off for ${projectName}: this project's own switch wins over the general one.` };
  return { on: true, words: `On for ${projectName}: it follows the general switch.` };
}
