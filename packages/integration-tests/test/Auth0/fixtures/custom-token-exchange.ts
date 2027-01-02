// An async Auth0 Action on the entity-bound `custom-token-exchange` trigger:
// a Token Exchange Profile references it, and Auth0 calls
// `exports.onExecuteCustomTokenExchange` to validate the subject token. This
// one accepts no token, so the profile never issues anything.

interface Api {
  access: { deny(code: string, reason: string): void };
}

export const onExecuteCustomTokenExchange = async (_event: unknown, api: Api) => {
  api.access.deny("invalid_request", "This test profile accepts no token.");
};
