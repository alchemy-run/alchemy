// An ordinary async Auth0 Action handler (no Effect): Alchemy bundles this
// file to CommonJS and Auth0 calls `exports.onExecuteCredentialsExchange`
// for every client-credentials token request.

interface Event {
  secrets: { GREETING: string };
}

interface Api {
  accessToken: { setCustomClaim(name: string, value: unknown): void };
}

export const onExecuteCredentialsExchange = async (event: Event, api: Api) => {
  api.accessToken.setCustomClaim("https://alchemy.test/greeting", event.secrets.GREETING);
};
