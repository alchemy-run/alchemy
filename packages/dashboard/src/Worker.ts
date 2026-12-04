// The predefined dashboard Worker: the account's Cloudflare state store behind Cloudflare Access for
// the members of the account. A stack yields the default export. Alchemy bundles this module for
// workerd, so its settings come through Effect's Config, which Alchemy reads from the deploying
// shell and keeps for the Worker.
//
// The parts come by the package's own name, as in a self-built Worker.
import * as Cloudflare from "@alchemy.run/cloudflare";
import { alchemyDashboard } from "@alchemy.run/dashboard";
import {
  AccessGate,
  CloudflareStateStore,
  dashboardWorkerProps,
  DurableObjectUiState,
} from "@alchemy.run/dashboard/Cloudflare";
import { Stack } from "alchemy/Stack";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

/** A variable of the deploying shell, or undefined when it is missing or blank. */
const optional = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map((value) => Option.getOrUndefined(value)?.trim() || undefined),
  );

export default class Dashboard extends Cloudflare.Worker<Dashboard>()(
  "Dashboard",
  Effect.gen(function* () {
    const domain = yield* optional("DASHBOARD_DOMAIN");
    // Each other stage, such as the preview of a pull request, is a Worker of its own.
    const { stage } = yield* Stack;
    const name =
      (yield* optional("DASHBOARD_NAME")) ??
      (stage === "prod" ? "alchemy-dashboard" : `alchemy-dashboard-${stage}`);
    const { accountId } = yield* Cloudflare.CloudflareEnvironment.current;
    return {
      ...dashboardWorkerProps,
      main: import.meta.url,
      name,
      ...(domain === undefined ? { workersDev: true } : { domain, workersDev: false }),
      access: {
        // The sign-in page shows this name: "Log in to alchemy-dashboard".
        name,
        policies: [
          { decision: "allow" as const, include: [{ cloudflareAccountMember: accountId }] },
        ],
        // Only the "Cloudflare" login method, with no method picker.
        allowedIdps: [
          Cloudflare.Access.IdentityProvider.lookup({ type: "cloudflare" }).identityProviderId,
        ],
        autoRedirectToIdentity: true,
      },
    };
  }),
  Effect.gen(function* () {
    const secretsStore = yield* optional("ALCHEMY_SECRETS_STORE_NAME");
    const store = CloudflareStateStore({
      worker: yield* optional("ALCHEMY_STATE_STORE_WORKER"),
      secretsStore: secretsStore === undefined ? undefined : { name: secretsStore },
    });
    return yield* alchemyDashboard().pipe(
      Effect.provide(Layer.mergeAll(store, AccessGate, DurableObjectUiState)),
    );
  }),
) {}
