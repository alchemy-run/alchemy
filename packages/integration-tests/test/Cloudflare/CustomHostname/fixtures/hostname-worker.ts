import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import { hostnameRoutes } from "./hostname-routes.ts";

/**
 * The zone the bindings act on: looked up, never declared, so no destroy
 * reaches it. One with Cloudflare for SaaS: upstream's test zone unless
 * `CLOUDFLARE_TEST_DNS_ZONE_NAME` names another, as the CustomHostname and
 * FallbackOrigin suites take it.
 */
export const ZONE_NAME = process.env.CLOUDFLARE_TEST_DNS_ZONE_NAME ?? "alchemy-test-2.us";

/**
 * The same zone name inside the deployed Worker: a `Config` read at deploy
 * and bound to the Worker, so its lookup names the zone the deploy did.
 */
export const zoneName = Config.String("CLOUDFLARE_TEST_DNS_ZONE_NAME").pipe(
  Config.withDefault("alchemy-test-2.us"),
);

/**
 * A Worker with `WriteCustomHostnames` on a token the deploy mints, granted
 * `SSL and Certificates Write` on the zone only. Routes: see
 * {@link hostnameRoutes}.
 */
export default class HostnameWorker extends Cloudflare.Worker<HostnameWorker>()(
  "HostnameWorker",
  { main: import.meta.filename, workersDev: true },
  Effect.gen(function* () {
    const zone = Cloudflare.Zone.Zone.lookup({ name: yield* zoneName });
    const write = yield* Cloudflare.CustomHostname.WriteCustomHostnames(zone);
    return { fetch: hostnameRoutes({ write }) };
  }).pipe(Effect.provide(Cloudflare.CustomHostname.WriteCustomHostnamesHttp)),
) {}
