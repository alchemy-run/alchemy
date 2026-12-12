import * as Auth0 from "@alchemy.run/auth0";

/**
 * The API the Machine to Machine clients call. Declared in its own module
 * because both the Stack and the Action use it: the Action reads its
 * identifier to act only on tokens for this API.
 */
export const ReportsApi = Auth0.ResourceServer("ReportsApi", {
  scopes: [{ value: "read:reports", description: "Read reports" }],
});
