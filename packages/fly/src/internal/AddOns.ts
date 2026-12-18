/**
 * Fly add-on calls (Tigris buckets, Upstash Redis) through the Fly GraphQL
 * Query SDK. One field selection serves every call, so Bucket and Redis
 * read the same row shape from lists, lookups, creates and updates.
 */
import { Query, type UnwrapPlan } from "@distilled.cloud/core/query";
import {
  Fly,
  type AddOn,
  type AddOnPlan,
  type AddOnType,
  type CreateAddOnInput,
  type CreateExtensionTosAgreementInput,
  type DeleteAddOnInput,
  type UpdateAddOnInput,
} from "@distilled.cloud/fly-io/GraphQL";
import { isResolved } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as Stream from "effect/Stream";

const addOnFields = (addOn: Query<AddOn>) => ({
  id: addOn.id,
  name: addOn.name,
  primaryRegion: addOn.primaryRegion,
  readRegions: addOn.readRegions,
  status: addOn.status,
  errorMessage: addOn.errorMessage,
  publicUrl: addOn.publicUrl,
  privateIp: addOn.privateIp,
  password: addOn.password,
  ssoLink: addOn.ssoLink,
  environment: addOn.environment,
  options: addOn.options,
  metadata: addOn.metadata,
  createdAt: addOn.createdAt,
  updatedAt: addOn.updatedAt,
  addOnPlanName: addOn.addOnPlanName,
  addOnPlanId: addOn.addOnPlan.id,
  orgSlug: addOn.organization.slug,
  orgRawSlug: addOn.organization.rawSlug,
});

/** One add-on as Bucket and Redis read it. Secrets are `Redacted`. */
export type AddOnRow = UnwrapPlan<ReturnType<typeof addOnFields>>;

const planFields = (plan: Query<AddOnPlan>) => ({
  id: plan.id,
  name: plan.name,
  displayName: plan.displayName,
  description: plan.description,
  maxDataSize: plan.maxDataSize,
  pricePerMonth: plan.pricePerMonth,
});

/** One add-on plan. */
export type AddOnPlanRow = UnwrapPlan<ReturnType<typeof planFields>>;

/** Every add-on of `type` in the token's organizations, across all pages. */
export const listAddOns = (type: AddOnType) =>
  Query.items(Fly.addOns({ type, first: 50 }).pipe(Query.map(addOnFields))).pipe(Stream.runCollect);

/** Every plan for add-ons of `type`, across all pages. */
export const listAddOnPlans = (type: AddOnType) =>
  Query.items(Fly.addOnPlans({ type, first: 50 }).pipe(Query.map(planFields))).pipe(
    Stream.runCollect,
  );

/** One add-on by id or name, or `undefined` when Fly returns none. */
export const getAddOn = (input: { id?: string; name?: string; provider?: string }) =>
  Query.fn(() => Fly.addOn(input).pipe(Query.map(addOnFields)))().pipe(
    Effect.map((row) => row ?? undefined),
  );

/** The organization's id and slug, or `undefined` when Fly returns none. */
export const getOrganization = (slug: string) =>
  Query.fn(() =>
    Fly.organization({ slug }).pipe(
      Query.map((org) => ({ id: org.id, slug: org.slug, rawSlug: org.rawSlug })),
    ),
  )().pipe(
    Effect.map((org) => org ?? undefined),
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
  );

/** Platform regions and the add-on provider's excluded region codes. */
export const getProviderRegions = (providerName: string) =>
  Query.fn(() => ({
    regions: Fly.platform().regions.pipe(
      Query.map((region) => ({ code: region.code, deprecated: region.deprecated })),
    ),
    excludedRegions: Fly.addOnProvider({ name: providerName }).excludedRegions.pipe(
      Query.map((region) => region.code),
    ),
  }))();

/** Whether the organization agreed to the add-on provider's terms of service. */
export const agreedToProviderTos = (slug: string, providerName: string) =>
  Query.fn(() => Fly.organization({ slug }).agreedToProviderTos({ providerName }))();

export const createExtensionTosAgreement = (input: CreateExtensionTosAgreementInput) =>
  Query.fn(() => ({
    clientMutationId: Fly.createExtensionTosAgreement({ input }).clientMutationId,
  }))();

/** Create an add-on; the row carries `environment`, which list and get omit after create. */
export const createAddOn = (input: CreateAddOnInput) =>
  Query.fn(() => Fly.createAddOn({ input }).addOn.pipe(Query.map(addOnFields)))().pipe(
    Effect.map((row) => row ?? undefined),
  );

export const updateAddOn = (input: UpdateAddOnInput) =>
  Query.fn(() => Fly.updateAddOn({ input }).addOn.pipe(Query.map(addOnFields)))().pipe(
    Effect.map((row) => row ?? undefined),
  );

export const deleteAddOn = (input: DeleteAddOnInput) =>
  Query.fn(() => Fly.deleteAddOn({ input }).deletedAddOnName)();

const readInputField = (news: unknown, key: string): unknown => {
  if (
    Config.isConfig(news) ||
    Output.isExpr(news) ||
    !Predicate.isObject(news) ||
    !Predicate.hasProperty(news, key)
  ) {
    return undefined;
  }
  return news[key];
};

/** Whether an `Input` props object explicitly supplies `key` (resolved or unresolved). */
export const hasField = <T extends object>(news: Input<T>, key: keyof T & string): boolean =>
  readInputField(news, key) !== undefined;

/** Read `key` from an `Input` props object when it is resolved and a string. */
export const resolvedStringField = <T extends object>(
  news: Input<T>,
  key: keyof T & string,
): string | undefined => {
  const value = readInputField(news, key);
  return isResolved<unknown>(value) && Predicate.isString(value) ? value : undefined;
};

/** Read `key` from an `Input` props object when it is resolved and a string array. */
export const resolvedStringListField = <T extends object>(
  news: Input<T>,
  key: keyof T & string,
): readonly string[] | undefined => {
  const value = readInputField(news, key);
  if (!isResolved<unknown>(value) || !Array.isArray(value)) return undefined;
  return value.every(Predicate.isString) ? value : undefined;
};
