/**
 * Finds the `"use node"` directive that makes a Convex module run in Node.js.
 *
 * The CLI (convex 1.48.0 to 1.51.1, src/bundler/index.ts, hasUseNodeDirective) reads the
 * directives with `@babel/parser`, which is compiled into the CLI and cannot
 * be loaded from the app. This scanner reads the directive prologue itself:
 * the string literal statements before the first other statement.
 */

const LINE_END = /[\n\r]/;

/** A token at the start of a line that continues the expression of the line before it. */
const CONTINUES_EXPRESSION = /^(?:[.,([+\-*/%<>=&|^?`]|in\b|instanceof\b)/;

/** Skips white space and comments from `start`. `newline` says whether a line end was passed. */
const skipTrivia = (source: string, start: number): { index: number; newline: boolean } => {
  let index = start;
  let newline = false;
  while (index < source.length) {
    if (/\s/.test(source.charAt(index))) {
      newline ||= LINE_END.test(source.charAt(index));
      index += 1;
    } else if (source.startsWith("//", index)) {
      const end = source.slice(index).search(LINE_END);
      index = end === -1 ? source.length : index + end;
    } else if (source.startsWith("/*", index)) {
      const end = source.indexOf("*/", index + 2);
      newline ||= LINE_END.test(source.slice(index, end === -1 ? source.length : end));
      index = end === -1 ? source.length : end + 2;
    } else {
      break;
    }
  }
  return { index, newline };
};

/** The index of the quote that closes the string literal that opens at `start`, or -1. */
const closingQuote = (source: string, start: number): number => {
  const quote = source.charAt(start);
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source.charAt(index);
    if (char === "\\") index += 1;
    else if (char === quote) return index;
    else if (LINE_END.test(char)) return -1;
  }
  return -1;
};

export const hasUseNodeDirective = (source: string): boolean => {
  if (!source.includes("use node")) return false;
  const hashbang = source.startsWith("#!") ? source.search(LINE_END) : 0;
  let { index } = skipTrivia(source, hashbang === -1 ? source.length : hashbang);
  while (index < source.length) {
    const quote = source.charAt(index);
    if (quote !== '"' && quote !== "'") return false;
    const close = closingQuote(source, index);
    if (close === -1) return false;
    const value = source.slice(index + 1, close);
    const after = skipTrivia(source, close + 1);
    const next = source.slice(after.index, after.index + 12);
    const endsStatement =
      next === "" ||
      next.startsWith(";") ||
      next.startsWith("}") ||
      (after.newline && !CONTINUES_EXPRESSION.test(next));
    if (!endsStatement) return false;
    if (value === "use node") return true;
    index = skipTrivia(source, next.startsWith(";") ? after.index + 1 : after.index).index;
  }
  return false;
};
