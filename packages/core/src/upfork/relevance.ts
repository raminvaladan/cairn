import type { LessonHit } from "@cairn/protocol";

const action = /\b(fix|debug|repair|implement|refactor|upgrade|migrate|configure|install|build|add|create|change|update|remove|write|run|test|optimize|optimise|make)\b|رفع|پیاده[‌ ]سازی|بساز|درست کن|اضافه کن|تغییر بده|بررسی کن|اجرا کن/iu;
const subject = /\b(css|html|react|typescript|javascript|python|git|github|sql|postgres(?:ql)?|node|electron|pnpm|npm|vite|vitest|api|auth|oauth|ipc|ui|component|button|form|modal|sidebar|table|page|layout|build|tests?|check|dependencies|stream|cache|database|model|widget|gizmo|script|command|package|repo|endpoint|files?|navbar|dialog|chart|footer|header|menu)\b|\b[\w-]+\.(?:tsx?|jsx?|css|py|json|sql)\b|آزمون|کد|وابستگی|رابط|پایگاه داده|فایل|خطا/iu;
const explanation = /^(?:please\s+)?(?:what|why|how|which|who|where|when|explain|describe|tell me about|do you know)\b|^(?:چرا|چطور|چگونه|چیست|توضیح بده|چه نسبتی)/iu;

export function isExplanatoryRequest(text: string): boolean {
  return explanation.test(text.trim());
}

export function isTechnicalTask(text: string): boolean {
  const task = text.trim();
  return !isExplanatoryRequest(task) && action.test(task) && subject.test(task);
}

const generic = new Set("the a an to of on for in when while with it is you your are use app new run fix add build create update write make remove should before after about this project work code lesson error test tests change issue source implement".split(" "));

function terms(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? [])
    .filter((word) => word.length >= 3 && !generic.has(word)));
}

export function lessonFitsTask(lesson: LessonHit, task: string): boolean {
  const taskTerms = terms(task);
  const lessonTerms = terms(`${lesson.title} ${lesson.rule}`);
  const shared = [...taskTerms].filter((word) => lessonTerms.has(word));
  return shared.length >= 2 || (taskTerms.size === 1 && shared.some((word) => terms(lesson.title).has(word)));
}
