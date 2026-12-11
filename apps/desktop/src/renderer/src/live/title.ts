/** A readable placeholder shown while the model suggests a better session title. */
export function initialSessionTitle(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0]!.replace(/\s+/g, " ").trim();
  if (!firstLine) return "New session";
  const words = Array.from(firstLine);
  return words.length <= 48 ? firstLine : `${words.slice(0, 47).join("").trimEnd()}…`;
}
