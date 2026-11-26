/**
 * Bundled UpFork reference. Reviewed 2026-11-26 against UpFork's docs/mcp.md,
 * backend/src/Upfork.Api/Mcp/McpEndpoint.cs, and Cairn's UpFork configuration.
 * Update with upstream documentation or tool changes. This reference grants no tool permissions.
 */
const official = "UpFork makes Cairn Code. UpFork maintains a catalog of installable software products and a library of verified engineering lessons from real builds. Official site: https://upfork.dev/. Documentation: https://upfork.dev/docs. MCP setup and tools: https://upfork.dev/docs/mcp. Cite the relevant official page when answering.";

const sections = [
  {
    topic: /learn|lesson|preflight|knowledge|article|درس|مقاله|یادگیری|دانش/i,
    text: "Lessons and articles (https://upfork.dev/lessons): search_lessons finds exact errors or technical topics; get_lesson reads the evidence, snippet, and scope by number; preflight checks the task and versions. search_articles and read_article find the supporting write-up. In Cairn, Settings → UpFork connects the account, and automatic lesson lookups depend on the project setting and available access. Review any lesson draft before sending it. confirm_lesson and dispute_lesson record checked results with user approval.",
  },
  {
    topic: /build|component|product|install|catalog|registry|کامپوننت|محصول|نصب|رجیستری/i,
    text: "Products: use search_products to find a fit, view_product to check the license, access, and files, and read_product_file to inspect individual files. install_product gives the install command and file details. Run a command only through Cairn's permission flow. Free open items can be installed by guests using UpFork's own documented flow. Restricted products depend on account access. get_prompt can provide an adaptation prompt where available. buy_link opens a page for the person to review and pay.",
  },
  {
    topic: /sign.?in|account|connect|mcp|access|settings|auth|quota|team|دسترسی|ورود|حساب|اتصال|تیم/i,
    text: "Access: in Cairn use Settings → UpFork and finish authorization in the browser. In other assistants use https://upfork.dev/docs/mcp and the official server https://upfork.dev/mcp. Available tools depend on the connection, account and Cairn's MCP permission settings. my_account shows account and purchase access where enabled. team_lessons is scoped to the member's teams. Support tools open_ticket, my_tickets, read_ticket, and reply_to_ticket require account access. Ask for approval before sending or changing account data.",
  },
  {
    topic: /profile|resume|résumé|publish|author|draft|sell|انتشار|پروفایل|رزومه|پیش‌نویس|فروش/i,
    text: "Author workflows are account-scoped: article_guide and get_guide give the rules, my_articles and get_my_article read the person's work, and create_article, update_article, add_article_image, publish_article, and withdraw_article change it. draft_lesson, my_lesson_drafts, and draft_team_lesson manage lesson drafts where exposed. Cairn's own lesson draft is reviewed in its UI. my_profile, update_profile, and make_resume serve the account's profile and résumé. Permissions and explicit approval still apply to writes. Admin-only support and moderation tools are outside the member workflow.",
  },
];

export function upforkReference(text: string): string | undefined {
  if (!/up\s*fork|آپ[\s‌-]*فورک|اپ[\s‌-]*فورک/i.test(text)) return undefined;
  const topics = sections.filter(({ topic }) => topic.test(text));
  return [official, ...(topics.length ? topics : sections.slice(0, 3)).map(({ text }) => text)].join("\n\n");
}
