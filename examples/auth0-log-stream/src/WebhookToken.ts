import { Random } from "alchemy";

/**
 * The token Auth0 sends in the `Authorization` header of every log batch.
 * Minted once and kept in state, so every deploy keeps the same value. Both
 * the log stream and the Worker that checks it declare it: the same logical
 * ID is the same token.
 */
export const WebhookToken = Random("WebhookToken");
