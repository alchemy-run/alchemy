import * as Auth0 from "@alchemy.run/auth0";

/**
 * The Quotes API, as Auth0 knows it. The Gateway requests tokens for it
 * and the Quotes Worker verifies them against it. Declared in its own
 * module because the Stack and both Workers use it.
 */
export const QuotesApi = Auth0.ResourceServer("QuotesApi", {
  scopes: [
    { value: "read:quotes", description: "Read quotes" },
    { value: "write:quotes", description: "Change quotes" },
  ],
});

/** The scope the Quotes Worker requires for `GET /quote`. */
export const READ_QUOTES = "read:quotes";
