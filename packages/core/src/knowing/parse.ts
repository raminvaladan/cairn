/**
 * One file's definitions and uses, read by the TypeScript compiler API (M2 part 2): a real parser, never a regex for a
 * definition. TypeScript and JavaScript only (`.ts .tsx .mts .cts .js .jsx .mjs .cjs`); any other language has no
 * outline here, and the tools say so rather than guess.
 *
 * - **Definitions**: top-level functions, classes (and their methods and properties), interfaces, type aliases, enums,
 *   namespaces, variables, React components (a capitalised function or arrow function that returns JSX), and CommonJS
 *   `exports.x =` / `module.exports.x =`. Each with its line range, a signature (the head of the declaration, never a
 *   variable's value, so a secret in an initialiser is never stored) and whether it is exported.
 * - **Uses**: every identifier that is not a definition's own name, by name, with its lines. By name, not by type: two
 *   different things with one name share their uses (D-M2-04).
 * - **Leading comment**: the file's first comment block, for the stored summary.
 *
 * This module loads `typescript` (about 9 MB of JavaScript): it runs in the indexer's worker thread in the app, so the
 * core never holds the compiler while idle (D-M2-03).
 */
import ts from "typescript";

export type DefKind = "function" | "class" | "interface" | "type" | "enum" | "variable" | "method" | "property" | "component" | "namespace";

export interface Def {
  name: string;
  kind: DefKind;
  line: number;
  endLine: number;
  signature: string;
  exported: boolean;
  container?: string;
}

export interface Parsed {
  defs: Def[];
  /** Name → the lines it is used on (at most {@link MAX_USE_LINES} each). */
  uses: Record<string, number[]>;
  leading: string;
  lines: number;
}

export const MAX_USE_LINES = 40;
const MAX_NAMES = 4_000;
const MAX_SIG = 240;

export const PARSED_EXT = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

export function langOf(rel: string): "typescript" | "javascript" | "other" {
  if (/\.(?:ts|tsx|mts|cts)$/i.test(rel) && !/\.d\.ts$/i.test(rel)) return "typescript";
  if (/\.d\.ts$/i.test(rel)) return "typescript";
  if (/\.(?:js|jsx|mjs|cjs)$/i.test(rel)) return "javascript";
  return "other";
}

function scriptKind(rel: string): ts.ScriptKind {
  const ext = rel.slice(rel.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".tsx":
      return ts.ScriptKind.TSX;
    case ".jsx":
      return ts.ScriptKind.JSX;
    case ".js":
    case ".mjs":
    case ".cjs":
      return ts.ScriptKind.JS;
    default:
      return ts.ScriptKind.TS;
  }
}

const squash = (s: string): string => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > MAX_SIG ? `${one.slice(0, MAX_SIG - 1)}…` : one;
};

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  const mods = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
  return !!mods?.some((m) => m.kind === kind);
}

function returnsJsx(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}

export function parseSource(rel: string, text: string): Parsed {
  const src = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, false, scriptKind(rel));
  const lineOf = (pos: number): number => src.getLineAndCharacterOfPosition(pos).line + 1;
  const defs: Def[] = [];
  const declNames = new Set<ts.Node>();
  const exportedNames = new Set<string>();

  const head = (node: ts.Node, bodyStart: number | undefined): string => squash(text.slice(node.getStart(src), bodyStart ?? node.end));

  const add = (nameNode: ts.Node, name: string, kind: DefKind, node: ts.Node, signature: string, exported: boolean, container?: string): void => {
    declNames.add(nameNode);
    defs.push({ name, kind, line: lineOf(node.getStart(src)), endLine: lineOf(node.end), signature, exported, ...(container ? { container } : {}) });
  };

  const fnKind = (name: string, body: ts.Node | undefined): DefKind => (/^[A-Z]/.test(name) && body && returnsJsx(body) ? "component" : "function");

  const members = (cls: ts.ClassLikeDeclaration | ts.InterfaceDeclaration, container: string, exported: boolean): void => {
    for (const m of cls.members) {
      const n = m.name;
      if (!n || !(ts.isIdentifier(n) || ts.isPrivateIdentifier(n) || ts.isStringLiteral(n))) continue;
      const name = n.text;
      if (ts.isMethodDeclaration(m) || ts.isMethodSignature(m)) add(n, name, "method", m, head(m, ts.isMethodDeclaration(m) && m.body ? m.body.getStart(src) : undefined), exported, container);
      else if (ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)) add(n, name, "property", m, squash(`${name}${m.questionToken ? "?" : ""}${m.type ? `: ${m.type.getText(src)}` : ""}`), exported, container);
      else if (ts.isGetAccessor(m) || ts.isSetAccessor(m)) add(n, name, "method", m, head(m, m.body ? m.body.getStart(src) : undefined), exported, container);
    }
  };

  const statement = (s: ts.Statement, inNamespace?: string): void => {
    const exported = hasModifier(s, ts.SyntaxKind.ExportKeyword) || hasModifier(s, ts.SyntaxKind.DefaultKeyword);
    if (ts.isFunctionDeclaration(s) && s.name) add(s.name, s.name.text, fnKind(s.name.text, s.body), s, head(s, s.body?.getStart(src)), exported, inNamespace);
    else if (ts.isClassDeclaration(s) && s.name) {
      add(s.name, s.name.text, "class", s, squash(text.slice(s.getStart(src), s.members.pos - 1)), exported, inNamespace);
      members(s, s.name.text, exported);
    } else if (ts.isInterfaceDeclaration(s)) {
      add(s.name, s.name.text, "interface", s, squash(text.slice(s.getStart(src), s.members.pos - 1)), exported, inNamespace);
      members(s, s.name.text, exported);
    } else if (ts.isTypeAliasDeclaration(s)) add(s.name, s.name.text, "type", s, head(s, undefined), exported, inNamespace);
    else if (ts.isEnumDeclaration(s)) add(s.name, s.name.text, "enum", s, squash(text.slice(s.getStart(src), s.members.pos - 1)), exported, inNamespace);
    else if (ts.isModuleDeclaration(s) && ts.isIdentifier(s.name)) {
      add(s.name, s.name.text, "namespace", s, squash(`namespace ${s.name.text}`), exported, inNamespace);
      if (s.body && ts.isModuleBlock(s.body)) for (const inner of s.body.statements) statement(inner, s.name.text);
    } else if (ts.isVariableStatement(s)) {
      const flags = s.declarationList.flags;
      const word = flags & ts.NodeFlags.Const ? "const" : flags & ts.NodeFlags.Let ? "let" : "var";
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        const name = d.name.text;
        const init = d.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          const sig = squash(`${word} ${name} = ${text.slice(init.getStart(src), init.body.getStart(src))}`);
          add(d.name, name, fnKind(name, init.body), s, sig, exported, inNamespace);
        } else {
          // Never the value: a variable's signature is its name and its written type only.
          add(d.name, name, "variable", s, squash(`${word} ${name}${d.type ? `: ${d.type.getText(src)}` : ""}`), exported, inNamespace);
        }
      }
    } else if (ts.isExportDeclaration(s) && s.exportClause && ts.isNamedExports(s.exportClause) && !s.moduleSpecifier) {
      for (const el of s.exportClause.elements) exportedNames.add((el.propertyName ?? el.name).text);
    } else if (ts.isExportAssignment(s) && ts.isIdentifier(s.expression)) exportedNames.add(s.expression.text);
    else if (ts.isExpressionStatement(s) && ts.isBinaryExpression(s.expression) && s.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      // CommonJS: exports.name = … and module.exports.name = …
      const left = s.expression.left;
      if (ts.isPropertyAccessExpression(left) && ts.isIdentifier(left.name)) {
        const target = left.expression;
        const isExports = (ts.isIdentifier(target) && target.text === "exports") || (ts.isPropertyAccessExpression(target) && ts.isIdentifier(target.expression) && target.expression.text === "module" && target.name.text === "exports");
        if (isExports) {
          const right = s.expression.right;
          const fn = ts.isArrowFunction(right) || ts.isFunctionExpression(right);
          add(left.name, left.name.text, fn ? "function" : "variable", s, fn ? squash(`exports.${left.name.text} = ${text.slice(right.getStart(src), (right as ts.ArrowFunction | ts.FunctionExpression).body.getStart(src))}`) : squash(`exports.${left.name.text}`), true, inNamespace);
        }
      }
    }
  };
  for (const s of src.statements) statement(s);
  for (const d of defs) if (!d.exported && !d.container && exportedNames.has(d.name)) d.exported = true;

  // Uses: every identifier that is not a definition's own name.
  const uses = new Map<string, number[]>();
  const visit = (n: ts.Node): void => {
    if ((ts.isIdentifier(n) || ts.isPrivateIdentifier(n)) && !declNames.has(n)) {
      const name = n.text;
      let lines = uses.get(name);
      if (!lines) {
        if (uses.size >= MAX_NAMES) return;
        lines = [];
        uses.set(name, lines);
      }
      const line = lineOf(n.getStart(src));
      if (lines.length < MAX_USE_LINES && lines[lines.length - 1] !== line) lines.push(line);
    }
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(src, visit);

  // Lines as read_file counts them: a final line break does not start another line.
  const lines = src.getLineAndCharacterOfPosition(text.length).line + 1 - (text.endsWith("\n") ? 1 : 0);
  return { defs, uses: Object.fromEntries(uses), leading: leadingComment(text), lines: Math.max(1, lines) };
}

/** The file's first comment block (after a shebang), its markers taken off, at most 600 characters. */
function leadingComment(text: string): string {
  const start = text.startsWith("#!") ? text.indexOf("\n") + 1 : 0;
  const ranges = ts.getLeadingCommentRanges(text, start) ?? [];
  const first = ranges[0];
  if (!first) return "";
  const raw = text.slice(first.pos, first.end);
  const body = raw
    .replace(/^\/\*\*?|\*\/$/g, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:\*|\/\/)\s?/, ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  return body.length > 600 ? `${body.slice(0, 599)}…` : body;
}
