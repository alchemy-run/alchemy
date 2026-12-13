import * as Api from "@distilled.cloud/depot/network-policies";
import { Unowned } from "alchemy/AdoptPolicy";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { physicalName, requireResource } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface ProfileProps {
  /** Unique display name. Defaults to a generated name. */
  name?: string;
  /** Description displayed by Depot. */
  description?: string;
  /** Desired rule set. Depot stores changes as new revisions. */
  ruleSet: Api.NetworkRuleSet;
}

export type ProfileLookup = { profileId: string } | { name: string };

export type Profile = Resource<
  "Depot.Network.Profile",
  ProfileProps,
  Api.NetworkProfile,
  never,
  Providers,
  ProfileLookup
>;

/**
 * A versioned Depot egress policy. Use an assignment to attach it to a workload.
 *
 * ### Creating a network profile
 * **Example:** Create a profile that allows outbound traffic
 * ```typescript
 * const profile = yield* Depot.Network.Profile("Egress", {
 *   ruleSet: { defaultAction: "NETWORK_ACTION_ALLOW", rules: [] },
 * });
 * ```
 *
 * @resource
 * @product Network Policies
 */
export const Profile = Resource<Profile>("Depot.Network.Profile");

export const ProfileProvider = () =>
  Provider.effect(
    Profile,
    Effect.gen(function* () {
      const get = yield* Api.getProfile;
      const list = yield* Api.listProfiles;
      const create = yield* Api.createProfile;
      const update = yield* Api.updateProfile;
      const remove = yield* Api.deleteProfile;
      const find = (key: ProfileLookup) =>
        "profileId" in key
          ? get(key).pipe(
              Effect.map(({ profile }) => profile),
              Effect.catchTag("DepotNotFound", () => Effect.undefined),
            )
          : list({}).pipe(
              Effect.map(({ profiles }) => profiles.find(({ name }) => name === key.name)),
            );

      return {
        stables: ["profileId"],
        list: () => list({}).pipe(Effect.map(({ profiles }) => profiles)),
        lookup: find,
        read: Effect.fn(function* ({ id, olds, output }) {
          if (output) return yield* find({ profileId: output.profileId });
          const name = olds?.name ?? (yield* physicalName(id));
          const profile = yield* find({ name });
          return profile && olds?.name !== undefined ? Unowned(profile) : profile;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const desired = {
            ...news,
            name: news.name ?? (yield* physicalName(id)),
            description: news.description ?? "",
          };
          const current = output && (yield* find({ profileId: output.profileId }));
          const response = current
            ? yield* update({ ...desired, profileId: current.profileId })
            : yield* create(desired);
          return yield* requireResource(
            response.profile,
            current ? "UpdateProfile" : "CreateProfile",
          );
        }),
        delete: ({ output }) =>
          remove({ profileId: output.profileId }).pipe(
            Effect.catchTag("DepotNotFound", () => Effect.void),
          ),
      };
    }),
  );
