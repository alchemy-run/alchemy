/**
 * Path a Website's generated serve entry always answers with 200 `ok`
 * before the app sees the request. Deploy probes use it: it proves the
 * process is up, independent of whatever the app's own `/health` checks.
 */
export const WEBSITE_HEALTH_PATH = "/__alchemy/health";
