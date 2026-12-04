import * as BetterAuthClient from "@alchemy.run/better-auth/Client";

/** better-auth's browser client, on the app's own origin, with every call as an Effect. */
export const auth = BetterAuthClient.make();
