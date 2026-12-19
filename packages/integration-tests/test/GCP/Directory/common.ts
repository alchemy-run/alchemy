import { delegated } from "@alchemy.run/gcp/Directory";
import * as directory from "@distilled.cloud/gcp/admin_directory_v1";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

export const logLevel = Effect.provideService(
  MinimumLogLevel,
  process.env.DEBUG ? "Debug" : "Info",
);

// The lifecycle needs a Google Workspace or Cloud Identity tenant whose
// admin allowed the testing profile's `workspaceServiceAccount` the
// Directory scopes through domain-wide delegation, with `workspaceAdmin`
// set to one of its administrators. Set GOOGLE_WORKSPACE_TEST_DOMAIN to
// that tenant's primary domain; GOOGLE_WORKSPACE_TEST_SECONDARY_DOMAIN
// additionally enables the add/remove domain case.
export const runLifecycle = !!process.env.GOOGLE_WORKSPACE_TEST_DOMAIN;

export const primaryDomain = process.env.GOOGLE_WORKSPACE_TEST_DOMAIN ?? "example.com";
export const secondaryDomain = process.env.GOOGLE_WORKSPACE_TEST_SECONDARY_DOMAIN;
export const customer = "my_customer";

/** An address in the test tenant, unique to the stage running the test. */
export const testEmail = (local: string, stage: string) =>
  `${local}-${stage.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}@${primaryDomain}`;

export const getUserWhenVisible = (userKey: string) =>
  directory.getUsers({ userKey }).pipe(
    Effect.retry({
      while: (error) => error._tag === "NotFound",
      schedule: Schedule.spaced("2 seconds"),
      times: 15,
    }),
    delegated("user"),
  );

export const getUserWhen = (userKey: string, until: (user: directory.User) => boolean) =>
  getUserWhenVisible(userKey).pipe(
    Effect.repeat({ schedule: Schedule.spaced("2 seconds"), until, times: 15 }),
  );

const waitUntilGone = <E extends { readonly _tag: string }, R>(get: Effect.Effect<unknown, E, R>) =>
  get.pipe(
    Effect.as("found" as const),
    Effect.catchIf(
      (error): error is E => error._tag === "NotFound",
      () => Effect.succeed("gone" as const),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("3 seconds"),
      until: (status) => status === "gone",
      times: 20,
    }),
  );

export const waitUntilUserGone = (userKey: string) =>
  waitUntilGone(directory.getUsers({ userKey })).pipe(delegated("user"));

export const waitUntilDomainGone = (domainName: string) =>
  waitUntilGone(directory.getDomains({ customer, domainName })).pipe(delegated("domain"));

export const waitUntilGroupGone = (groupKey: string) =>
  waitUntilGone(directory.getGroups({ groupKey })).pipe(delegated("group"));

export const waitUntilMemberGone = (groupKey: string, memberKey: string) =>
  waitUntilGone(directory.getMembers({ groupKey, memberKey })).pipe(delegated("group"));

export const waitUntilOrgUnitGone = (orgUnitPath: string) =>
  waitUntilGone(directory.getOrgunits({ customerId: customer, orgUnitPath })).pipe(
    delegated("orgUnit"),
  );
