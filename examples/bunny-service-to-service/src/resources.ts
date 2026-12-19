import * as Alchemy from "alchemy";

/**
 * The secret `Gateway` sends and `Quotes` checks. bunny.net signs nothing
 * between two Edge Scripts, so a random value both hold is the only way for
 * `Quotes` to tell `Gateway` from anyone else. It is generated once, kept
 * in state, and stored on each script as a secret.
 */
export const QuotesToken = Alchemy.Random("QuotesToken");

/** The request header the secret travels in. */
export const TOKEN_HEADER = "x-quotes-token";
