import { Retry as PolarRetry } from "@distilled.cloud/polar/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { PolarAuth } from "./AuthProvider.ts";
import { Benefit, BenefitProvider } from "./Benefit.ts";
import { CheckoutLink, CheckoutLinkProvider } from "./CheckoutLink.ts";
import * as Credentials from "./Credentials.ts";
import { CustomField, CustomFieldProvider } from "./CustomField.ts";
import { Discount, DiscountProvider } from "./Discount.ts";
import { EmbedHost, EmbedHostProvider } from "./EmbedHost.ts";
import { Meter, MeterProvider } from "./Meter.ts";
import { OrganizationDomain, OrganizationDomainProvider } from "./OrganizationDomain.ts";
import { Product, ProductProvider } from "./Product.ts";
import { WebhookEndpoint, WebhookEndpointProvider } from "./WebhookEndpoint.ts";

export { Credentials } from "@distilled.cloud/polar/Credentials";

export class Providers extends Provider.ProviderCollection<Providers>()("Polar") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Polar providers and credentials. Wires up every Polar resource and
 * registers the Polar AuthProvider so `alchemy profile edit` can configure
 * it.
 */
export const providers = () =>
  Layer.effect(
    Providers,
    Provider.collection([
      Benefit,
      CheckoutLink,
      CustomField,
      Discount,
      EmbedHost,
      Meter,
      OrganizationDomain,
      Product,
      WebhookEndpoint,
    ]),
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        BenefitProvider(),
        CheckoutLinkProvider(),
        CustomFieldProvider(),
        DiscountProvider(),
        EmbedHostProvider(),
        MeterProvider(),
        OrganizationDomainProvider(),
        ProductProvider(),
        WebhookEndpointProvider(),
      ),
    ),
    Layer.provideMerge(Layer.succeed(PolarRetry, DeployRetry.policy)),
    Layer.provideMerge(Credentials.providedOrDefault()),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.provideMerge(PolarAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.orDie,
  );
