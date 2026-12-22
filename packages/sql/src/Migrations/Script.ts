/**
 * The dialects a SQL script can be split for. `sqlite` is split by
 * `splitSqliteStatements` (in `SqlFile.ts`), which also understands trigger
 * bodies.
 */
export type ScriptDialect = "postgres" | "mysql" | "googlesql" | "surrealql";

/** One statement of a script, without its terminating `;`. */
export interface ScannedStatement {
  /**
   * The statement's exact source slice, comments and surrounding whitespace
   * included, so offsets into `code` index it directly.
   */
  readonly sql: string;
  /** The statement with comments removed: what to send to the database. */
  readonly text: string;
  /**
   * `sql` with comments blanked and every string, quoted identifier, and
   * dollar-quoted body masked to `_` plus spaces. Offsets match `sql`, so a
   * keyword found in `code` can be sliced out of `sql`.
   */
  readonly code: string;
  /** A comment, quoted span or `{ }` block that never closed before the end of the script. */
  readonly unterminated?: "comment" | "quote" | "block";
}

interface Rules {
  /** `#` starts a line comment. */
  readonly hashComments: boolean;
  /** `--` is a comment only when followed by whitespace (MySQL). */
  readonly dashCommentNeedsSpace: boolean;
  /** Block comments nest (PostgreSQL). */
  readonly nestedBlockComments: boolean;
  /** `$tag$ … $tag$` bodies (PostgreSQL). */
  readonly dollarQuotes: boolean;
  /** `'''…'''` and `"""…"""` (GoogleSQL). */
  readonly tripleQuotes: boolean;
  /** Quote characters that open a string or quoted identifier. */
  readonly quotes: ReadonlyArray<string>;
  /** Backslash escapes inside every quoted span. */
  readonly backslashEscapes: boolean;
  /** `//` starts a line comment (SurrealQL). */
  readonly slashComments?: boolean;
  /** `;` inside `{ … }` separates the block's own statements (SurrealQL). */
  readonly blocks?: boolean;
  /** `/…/` regex literals and `⟨…⟩` identifiers (SurrealQL). */
  readonly surrealLiterals?: boolean;
}

const RULES: Record<ScriptDialect, Rules> = {
  postgres: {
    hashComments: false,
    dashCommentNeedsSpace: false,
    nestedBlockComments: true,
    dollarQuotes: true,
    tripleQuotes: false,
    quotes: ["'", '"'],
    backslashEscapes: false,
  },
  mysql: {
    hashComments: true,
    dashCommentNeedsSpace: true,
    nestedBlockComments: false,
    dollarQuotes: false,
    tripleQuotes: false,
    quotes: ["'", '"', "`"],
    backslashEscapes: true,
  },
  googlesql: {
    hashComments: true,
    dashCommentNeedsSpace: false,
    nestedBlockComments: false,
    dollarQuotes: false,
    tripleQuotes: true,
    quotes: ["'", '"', "`"],
    backslashEscapes: true,
  },
  surrealql: {
    hashComments: true,
    dashCommentNeedsSpace: false,
    nestedBlockComments: false,
    dollarQuotes: false,
    tripleQuotes: false,
    quotes: ["'", '"', "`"],
    backslashEscapes: true,
    slashComments: true,
    blocks: true,
    surrealLiterals: true,
  },
};

/** Index just past a line comment starting at `i` (the newline is kept). */
const endOfLine = (sql: string, i: number) => {
  const end = sql.indexOf("\n", i);
  return end < 0 ? sql.length : end;
};

interface Span {
  readonly end: number;
  readonly closed: boolean;
}

/** The end of a block comment starting at `i`. */
const blockComment = (sql: string, i: number, nested: boolean): Span => {
  let depth = 1;
  let j = i + 2;
  while (j < sql.length && depth > 0) {
    if (nested && sql.startsWith("/*", j)) {
      depth++;
      j += 2;
    } else if (sql.startsWith("*/", j)) {
      depth--;
      j += 2;
    } else j++;
  }
  return { end: j, closed: depth === 0 };
};

/**
 * The end of a quoted span starting at `i`. A doubled closing quote
 * escapes itself except in GoogleSQL and SurrealQL; backslashes escape when
 * the dialect (or a PostgreSQL `E'…'` string) says so, never in a GoogleSQL
 * raw string (`r'…'`).
 */
const quoted = (
  sql: string,
  i: number,
  close: string,
  options: { backslashEscapes: boolean; doubledEscapes: boolean },
): Span => {
  let j = i + close.length;
  while (j < sql.length) {
    if (options.backslashEscapes && sql[j] === "\\") {
      j += 2;
      continue;
    }
    if (sql.startsWith(close, j)) {
      j += close.length;
      if (options.doubledEscapes && close.length === 1 && sql[j] === close) {
        j++;
        continue;
      }
      return { end: j, closed: true };
    }
    j++;
  }
  return { end: sql.length, closed: false };
};

/**
 * Where a `/` starts a regex rather than divides: at the start of a
 * statement, after an operator, or after a keyword that takes an expression.
 */
const REGEX_POSITION =
  /(?:^|[^\s\w)\]}]|\b(?:and|assert|contains|else|in|inside|is|not|or|return|then|value|where))$/i;

/** The end of the regex literal starting at `i`; `undefined` when `/` divides. */
const regexLiteral = (sql: string, i: number, before: string): number | undefined => {
  if (!REGEX_POSITION.test(before.trimEnd())) return undefined;
  const literal = /^\/(?:\\.|[^\\/\n])+\//.exec(sql.slice(i, endOfLine(sql, i)))?.[0];
  return literal === undefined ? undefined : i + literal.length;
};

const isWordChar = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9_]/.test(ch);

/**
 * Split a SQL script into statements on top-level `;`. Semicolons inside
 * strings, quoted identifiers, dollar-quoted bodies, SurrealQL `{ }` blocks,
 * and comments never split, and each dialect's quoting and comment rules
 * apply. Empty statements are dropped.
 *
 * This is a lexer, not a parser: outside SurrealQL it does not understand
 * statement bodies that contain their own `;` outside quotes (procedural
 * blocks), which migrations for these engines don't use.
 */
export const scanSqlScript = (
  sql: string,
  dialect: ScriptDialect,
): ReadonlyArray<ScannedStatement> => {
  const rules = RULES[dialect];
  const statements: ScannedStatement[] = [];
  let start = 0;
  let text = "";
  let code = "";
  let unterminated: ScannedStatement["unterminated"];
  let depth = 0;
  const push = (end: number) => {
    // A SurrealQL script is sent as scanned, so an open comment is not dropped.
    if (code.trim().length > 0 || (rules.blocks && unterminated)) {
      statements.push({
        sql: sql.slice(start, end),
        text: text.trim(),
        code,
        ...(unterminated ? { unterminated } : {}),
      });
    }
    start = end + 1;
    text = "";
    code = "";
  };
  const blank = (span: string) => span.replace(/[^\n]/g, " ");
  const mask = (span: string) => `_${" ".repeat(Math.max(0, span.length - 1))}`;

  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    const next = sql[i + 1];

    const dashComment =
      ch === "-" &&
      next === "-" &&
      (!rules.dashCommentNeedsSpace || i + 2 >= sql.length || /\s/.test(sql[i + 2]!));
    if (
      dashComment ||
      (rules.hashComments && ch === "#") ||
      (rules.slashComments && ch === "/" && next === "/")
    ) {
      const end = endOfLine(sql, i);
      code += blank(sql.slice(i, end));
      text += " ";
      i = end;
      continue;
    }
    if (ch === "/" && next === "*") {
      const span = blockComment(sql, i, rules.nestedBlockComments);
      if (!span.closed) unterminated = "comment";
      code += blank(sql.slice(i, span.end));
      text += " ";
      i = span.end;
      continue;
    }
    if (rules.surrealLiterals && (ch === "⟨" || ch === "/")) {
      const span =
        ch === "⟨"
          ? quoted(sql, i, "⟩", { backslashEscapes: true, doubledEscapes: false })
          : { end: regexLiteral(sql, i, code) ?? i, closed: true };
      if (!span.closed) unterminated = "quote";
      if (span.end > i) {
        code += mask(sql.slice(i, span.end));
        text += sql.slice(i, span.end);
        i = span.end;
        continue;
      }
    }
    if (rules.dollarQuotes && ch === "$" && !isWordChar(sql[i - 1])) {
      const tag = /^\$(?:[A-Za-z_][A-Za-z_0-9]*)?\$/.exec(sql.slice(i))?.[0];
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        if (close < 0) unterminated = "quote";
        const end = close < 0 ? sql.length : close + tag.length;
        code += mask(sql.slice(i, end));
        text += sql.slice(i, end);
        i = end;
        continue;
      }
    }
    if (rules.quotes.includes(ch)) {
      // A prefix letter right before the quote: E'…' (PostgreSQL escapes),
      // r'…' / rb'…' (GoogleSQL raw strings).
      const prefix =
        /(?:^|[^A-Za-z0-9_])([A-Za-z]{1,2})$/
          .exec(sql.slice(Math.max(0, i - 3), i))?.[1]
          ?.toLowerCase() ?? "";
      const raw = dialect === "googlesql" && ["r", "rb", "br"].includes(prefix);
      const escaped = dialect === "postgres" && prefix === "e" && ch === "'";
      const close =
        rules.tripleQuotes && ch !== "`" && sql.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
      const span = quoted(sql, i, close, {
        backslashEscapes: !raw && (rules.backslashEscapes || escaped),
        doubledEscapes: dialect !== "googlesql" && dialect !== "surrealql",
      });
      if (!span.closed) unterminated = "quote";
      code += mask(sql.slice(i, span.end));
      text += sql.slice(i, span.end);
      i = span.end;
      continue;
    }
    if (rules.blocks && ch === "{") depth++;
    if (rules.blocks && ch === "}" && depth > 0) depth--;
    if (ch === ";" && depth === 0) {
      push(i);
      i++;
      continue;
    }
    code += ch;
    text += ch;
    i++;
  }
  if (depth > 0) unterminated ??= "block";
  push(sql.length);
  return statements;
};

/** Statements of a SQL script with comments removed; see {@link scanSqlScript}. */
export const splitSqlScript = (sql: string, dialect: ScriptDialect): string[] =>
  scanSqlScript(sql, dialect).map((statement) => statement.text);
