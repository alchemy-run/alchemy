/**
 * Fly add-on calls (Tigris buckets, Upstash Redis) through the Fly GraphQL
 * Query SDK. Lightweight ref selections serve list and delete-poll paths
 * without resolving sibling credentials, while full selections serve lookups,
 * creates, updates, and credential hydration.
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
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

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

const addOnRefFields = (addOn: Query<AddOn>) => ({
  id: addOn.id,
  name: addOn.name,
  status: addOn.status,
  errorMessage: addOn.errorMessage,
  primaryRegion: addOn.primaryRegion,
  readRegions: addOn.readRegions,
  privateIp: addOn.privateIp,
  options: addOn.options,
  metadata: addOn.metadata,
  addOnPlanName: addOn.addOnPlanName,
  addOnPlanId: addOn.addOnPlan.id,
  orgSlug: addOn.organization.slug,
  orgRawSlug: addOn.organization.rawSlug,
});

const addOnFields = (addOn: Query<AddOn>) => ({
  ...addOnRefFields(addOn),
  publicUrl: addOn.publicUrl,
  password: addOn.password,
  ssoLink: addOn.ssoLink,
  environment: addOn.environment,
  createdAt: addOn.createdAt,
  updatedAt: addOn.updatedAt,
});

/** One add-on as Bucket and Redis read it. Secrets are `Redacted`. */
export type AddOnRow = UnwrapPlan<ReturnType<typeof addOnFields>>;

/** Lightweight add-on row without secret/detail fields (`publicUrl`, `password`, `ssoLink`, `environment`, `createdAt`, `updatedAt`). */
export type AddOnRefRow = UnwrapPlan<ReturnType<typeof addOnRefFields>>;

/** Merge refreshed ref fields onto a full add-on row while preserving secret/detail fields. */
export const mergeAddOnRef = (row: AddOnRow, ref: AddOnRefRow): AddOnRow => ({
  ...row,
  ...ref,
  status: ref.status ?? row.status,
  options: ref.options ?? row.options,
  metadata: ref.metadata ?? row.metadata,
});

/**
 * Merge an updated or refreshed add-on row onto an earlier row, preserving
 * `base`'s non-null secret/detail fields when `next` returns `null` or `undefined`.
 */
export const mergeAddOn = (base: AddOnRow, next: AddOnRow): AddOnRow => ({
  ...base,
  ...next,
  publicUrl: next.publicUrl ?? base.publicUrl,
  password: next.password ?? base.password,
  ssoLink: next.ssoLink ?? base.ssoLink,
  environment: next.environment ?? base.environment,
  status: next.status ?? base.status,
  options: next.options ?? base.options,
  metadata: next.metadata ?? base.metadata,
});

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

const DELETED_ADDON_SUFFIX = /_deleted_[A-Za-z0-9]+$/;

/** Whether Fly returned a soft-deleted add-on tombstone (`status: "deleted"` or `_deleted_` suffix). */
export const isDeletedAddOn = (row: { name?: string | null; status?: string | null }): boolean =>
  row.status?.toLowerCase() === "deleted" ||
  (row.name != null && DELETED_ADDON_SUFFIX.test(row.name));

/** Every add-on of `type` in the token's organizations, across all pages. */
export const listAddOns = (type: AddOnType) =>
  Query.items(Fly.addOns({ type, first: 50 }).pipe(Query.map(addOnFields))).pipe(
    Stream.runCollect,
    Effect.map((rows) => rows.filter((row) => !isDeletedAddOn(row))),
  );

/** Lightweight add-on list without `publicUrl`, `password`, `ssoLink`, `environment`, `createdAt`, or `updatedAt`. */
export const listAddOnRefs = (type: AddOnType) =>
  Query.items(Fly.addOns({ type, first: 50 }).pipe(Query.map(addOnRefFields))).pipe(
    Stream.runCollect,
    Effect.map((rows) => rows.filter((row) => !isDeletedAddOn(row))),
  );

/** Every plan for add-ons of `type`, across all pages. */
export const listAddOnPlans = (type: AddOnType) =>
  Query.items(Fly.addOnPlans({ type, first: 50 }).pipe(Query.map(planFields))).pipe(
    Stream.runCollect,
  );

/** Lightweight add-on by id or name without secret fields, or `undefined` when missing or deleted. */
export const getAddOnRef = (input: { id?: string; name?: string; provider?: string }) =>
  Query.fn(() => Fly.addOn(input).pipe(Query.map(addOnRefFields)))().pipe(
    Effect.map((row) => (row != null && !isDeletedAddOn(row) ? row : undefined)),
    Effect.catchTag("FlyNotFound", () => Effect.undefined),
  );

/** One add-on by id or name, or `undefined` when missing or deleted. */
export const getAddOn = (input: { id?: string; name?: string; provider?: string }) =>
  Query.fn(() => Fly.addOn(input).pipe(Query.map(addOnFields)))().pipe(
    Effect.map((row) => (row != null && !isDeletedAddOn(row) ? row : undefined)),
    Effect.catchTags({
      FlyNotFound: () => Effect.undefined,
      FlyUnprocessable: (error) =>
        // Deleted Upstash Redis add-ons stay readable by id as tombstones whose
        // secret resolvers fail with UNPROCESSABLE. Confirm via the ref query so
        // unrelated UNPROCESSABLE errors still propagate.
        input.id !== undefined &&
        input.id.length > 0 &&
        error.path?.[0] === "addOn" &&
        (error.path?.[1] === "publicUrl" ||
          error.path?.[1] === "password" ||
          error.path?.[1] === "ssoLink" ||
          error.path?.[1] === "environment")
          ? getAddOnRef(input).pipe(
              Effect.flatMap((ref) => (ref === undefined ? Effect.undefined : Effect.fail(error))),
            )
          : Effect.fail(error),
    }),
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

const agreedToProviderTos = (slug: string, providerName: string) =>
  Query.fn(() => Fly.organization({ slug }).agreedToProviderTos({ providerName }))();

const createExtensionTosAgreement = (input: CreateExtensionTosAgreementInput) =>
  Query.fn(() => ({
    clientMutationId: Fly.createExtensionTosAgreement({ input }).clientMutationId,
  }))();

/**
 * Ensure the organization has agreed to `providerName`'s terms of service.
 * Tokens without org-admin cannot write the ToS row; create still succeeds
 * when the org already agreed via flyctl.
 */
export const ensureTos = (orgSlug: string, organizationId: string, providerName: string) =>
  Effect.gen(function* () {
    const agreed = yield* agreedToProviderTos(orgSlug, providerName);
    if (agreed === true) return;
    yield* createExtensionTosAgreement({
      addOnProviderName: providerName,
      organizationId,
    }).pipe(
      Effect.asVoid,
      Effect.catchTag("CreateExtensionTosAgreementNotAuthorized", () => Effect.void),
    );
  });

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

/**
 * Whether `next` names a different organization than the one an add-on is in.
 * Fly reports a personal organization both as `personal` and by its raw slug,
 * so two different strings can name the same organization.
 */
export const diffOrganization = Effect.fn(function* (
  next: string | undefined,
  current: string | undefined,
) {
  if (next === undefined || current === undefined || next === current) {
    return { changed: false, missing: false };
  }
  const org = yield* getOrganization(next);
  return {
    changed: org === undefined || (current !== org.rawSlug && current !== org.slug),
    missing: org === undefined,
  };
});
