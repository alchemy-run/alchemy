// Kept apart from helpers.ts so the Worker fixture can import it without
// pulling the deploy-time helpers into its bundle.

/** Every bot scope the Slack suites use. */
export const SCOPES = [
  "channels:manage",
  "channels:read",
  "channels:history",
  "channels:join",
  "channels:write.invites",
  "channels:write.topic",
  "groups:read",
  "groups:write",
  "chat:write",
  "reactions:read",
  "reactions:write",
  "pins:read",
  "pins:write",
  "bookmarks:read",
  "bookmarks:write",
  "canvases:read",
  "canvases:write",
  "usergroups:read",
  "usergroups:write",
  "users:read",
  "users:read.email",
  "files:read",
  "files:write",
  "im:write",
  "team:read",
];
