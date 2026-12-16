import { Retry as MotherDuckRetry } from "@distilled.cloud/motherduck/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { AccessToken, AccessTokenProvider } from "./AccessToken.ts";
import { MotherDuckAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Database, DatabaseProvider } from "./Database.ts";
import { Dive, DiveProvider } from "./Dive.ts";
import { Flight, FlightProvider } from "./Flight.ts";
import { Guide, GuideProvider } from "./Guide.ts";
import { ServiceAccount, ServiceAccountProvider } from "./ServiceAccount.ts";
import { Share, ShareProvider } from "./Share.ts";

/**
 * Service tag bundling all MotherDuck providers + auth + credentials. Use
 * `MotherDuck.providers()` to materialize the full layer.
 */
export class Providers extends Provider.ProviderCollection<Providers>()("MotherDuck") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Build the complete MotherDuck providers Layer: every MotherDuck resource,
 * the MotherDuck AuthProvider registration (so `alchemy profile edit` can
 * configure it), and credential resolution.
 *
 * @example
 * ```ts
 * Alchemy.Stack("App", { providers: MotherDuck.providers() }, ...)
 * ```
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      // <resources> one line per resource class, alphabetical
      AccessToken,
      Database,
      Dive,
      Flight,
      Guide,
      ServiceAccount,
      Share,
      // </resources>
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        // An empty layer, so the merge type-checks before the first provider.
        Layer.empty,
        // <providers> one line per `XProvider()`, alphabetical
        AccessTokenProvider(),
        DatabaseProvider(),
        DiveProvider(),
        FlightProvider(),
        GuideProvider(),
        ServiceAccountProvider(),
        ShareProvider(),
        // </providers>
      ),
    ),
    Layer.provideMerge(Layer.succeed(MotherDuckRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(MotherDuckAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
