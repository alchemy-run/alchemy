import * as Provider from "alchemy/Provider";
import * as Layer from "effect/Layer";
import { Unit, UnitProvider } from "./Unit.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("Quadlet") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Registers the Quadlet resource providers.
 *
 * Units are written to, and observed on, the machine that runs the deploy.
 *
 * ```typescript
 * providers: Quadlet.providers(),
 * ```
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Unit])).pipe(Layer.provide(UnitProvider()));
