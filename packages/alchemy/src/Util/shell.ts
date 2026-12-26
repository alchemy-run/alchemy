/**
 * `word` quoted for a POSIX shell, so it reaches the command as one
 * argument, exactly as written.
 */
export const shellQuote = (word: string): string => `'${word.replaceAll("'", `'\\''`)}'`;

/** `word` as one POSIX shell argument, quoted only when it needs to be. */
export const shellArg = (word: string): string =>
  /^[\w@%+=:,./-]+$/.test(word) ? word : shellQuote(word);
