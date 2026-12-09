import { Retry as PolarRetry } from "@distilled.cloud/polar/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { PolarAuth } from "./AuthProvider.ts";
import { Benefit, BenefitProvider } from "./Benefit.ts";
import * as Credentials from "./Credentials.ts";
import { Meter, MeterProvider } from "./Meter.ts";
import { Product, ProductProvider } from "./Product.ts";

export { Credentials } from "@distilled.cloud/polar/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Polar") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Polar providers and credentials. Wires up every Polar resource and
 * registers the Polar AuthProvider so `alchemy profile edit` can configure
 * it.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Benefit, Meter, Product])).pipe(
    Layer.provide(Layer.mergeAll(BenefitProvider(), MeterProvider(), ProductProvider())),
    Layer.provideMerge(Layer.succeed(PolarRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(PolarAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
