// The second version of `credentials-exchange.ts`: different code, so a
// redeploy uploads it and deploys a new Action version.

interface Event {
  secrets: { GREETING: string };
}

interface Api {
  accessToken: { setCustomClaim(name: string, value: unknown): void };
}

export const onExecuteCredentialsExchange = async (event: Event, api: Api) => {
  api.accessToken.setCustomClaim("https://alchemy.test/greeting", event.secrets.GREETING);
  api.accessToken.setCustomClaim("https://alchemy.test/version", 2);
};
