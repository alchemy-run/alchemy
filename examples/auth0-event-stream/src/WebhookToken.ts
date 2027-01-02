import { Random } from "alchemy";

/**
 * The bearer token Auth0 sends with every event. Minted once and kept in
 * state, so every deploy keeps the same value. Both the event stream and the
 * Worker that checks it declare it: the same logical ID is the same token.
 */
export const WebhookToken = Random("WebhookToken");
