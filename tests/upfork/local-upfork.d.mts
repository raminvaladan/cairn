/** Types of `local-upfork.mjs` (the P9 proof's local UpFork helpers). */
export interface Member {
  id: string;
  session: string;
  email: string;
  plan: string;
  tag: string;
}
export const API: string;
export function sql(text: string): string;
export function quote(value: unknown): string;
export function apiUp(): Promise<boolean>;
export function createMember(o?: { quota?: number; tag?: string }): Member;
export function spendQuota(member: Member): void;
export function usage(member: Member): { used: number; calls: string[]; refused: number };
export function consent(authorizeUrl: string, member: Member, o?: { allow?: boolean }): Promise<string>;
export function cairnTokens(member: Member): Promise<{ access_token: string; refresh_token: string }>;
export function mcpCall(token: string, name: string, args: Record<string, unknown>): Promise<{ result?: { structuredContent?: Record<string, unknown> } }>;
export function ensureBareLesson(errorText: string): Promise<string>;
export function draftsOf(member: Member): string[];
export function removeMember(member: Member): void;
