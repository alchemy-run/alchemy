/**
 * The text of a thrown value: its `message` when it has one (an `Error`, a
 * tagged error, any object carrying a `message`), its string form otherwise.
 */
export const messageOf = (cause: unknown): string =>
  cause !== null && typeof cause === "object" && "message" in cause
    ? String(cause.message)
    : String(cause);
