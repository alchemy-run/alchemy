import * as auth0 from "@distilled.cloud/auth0";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isInputObject } from "./internal/Input.ts";
import { hasPhysicalNameShape } from "./Ownership.ts";
import type { Providers } from "./Providers.ts";

/** How a token exchange profile runs. */
export type TokenExchangeProfileType = auth0.TokenExchangeProfileTypeEnum | (string & {});

export interface TokenExchangeProfileProps {
  /**
   * Name of the profile. Updates in place. Alchemy recognizes the profiles
   * it created by their generated name, so a profile with a custom name is
   * never listed by `alchemy nuke`. At most 50 characters.
   * @default `${app}-${id}-${stage}-<suffix>`
   */
  name?: string;
  /**
   * The `subject_token_type` a client sends to `/oauth/token` to use this
   * profile. A URI you own, unique in the tenant (Auth0 reserves
   * `urn:ietf`, `urn:auth0` and similar namespaces). Updates in place.
   */
  subjectTokenType: string;
  /**
   * ID of the {@link Action} that validates the subject token: an Action
   * on the `custom-token-exchange` trigger (`Action.actionId`). Changing it
   * replaces the profile.
   */
  actionId: string;
  /**
   * How the profile runs. Changing it replaces the profile.
   * @default "custom_authentication"
   */
  type?: TokenExchangeProfileType;
}

export interface TokenExchangeProfileAttributes {
  /** ID of the profile (`tep_…`). */
  profileId: string;
  /** Name of the profile. */
  name: string;
  /** The `subject_token_type` the profile handles. */
  subjectTokenType: string;
  /** ID of the Action that validates the subject token. */
  actionId: string;
  /** How the profile runs. */
  type: string;
}

export type TokenExchangeProfile = Resource<
  "Auth0.TokenExchangeProfile",
  TokenExchangeProfileProps,
  TokenExchangeProfileAttributes,
  never,
  Providers
>;

/**
 * A Custom Token Exchange profile: lets an application trade a token from
 * another system (a legacy session, a partner's JWT) for Auth0 tokens. A
 * client sends the profile's `subject_token_type` to `/oauth/token` with
 * `grant_type=urn:ietf:params:oauth:grant-type:token-exchange`, and the
 * profile's Action (`custom-token-exchange` trigger) validates the subject
 * token and sets the user.
 *
 * The name and subject token type update in place; changing the Action or
 * the type replaces the profile (the old profile is deleted first when the
 * subject token type stays the same, since it is unique in the tenant). Profiles carry no metadata, so Alchemy
 * recognizes the profiles it created by their generated name. Custom Token
 * Exchange is an Enterprise feature.
 *
 * @see https://auth0.com/docs/authenticate/custom-token-exchange
 *
 * ### Creating a profile
 * **Example:** Exchange legacy session tokens
 * ```typescript
 * const validate = yield* Auth0.Action("ValidateLegacyToken", {
 *   main: "./src/validate-legacy-token.ts",
 *   trigger: "custom-token-exchange",
 *   env: { LEGACY_JWKS_URL: "https://legacy.example.com/jwks" },
 * });
 * yield* Auth0.TokenExchangeProfile("LegacySession", {
 *   subjectTokenType: "urn:example:legacy-session",
 *   actionId: validate.actionId,
 * });
 * ```
 *
 * @resource
 * @product Actions
 */
export const TokenExchangeProfile = Resource<TokenExchangeProfile>("Auth0.TokenExchangeProfile");

type ObservedProfile =
  | auth0.GetTokenExchangeProfileResponseContent
  | auth0.CreateTokenExchangeProfileResponseContent
  | auth0.TokenExchangeProfileResponseContent;

const PAGE_SIZE = 50;
/** Auth0 caps a profile's name at 50 characters. */
const MAX_NAME_LENGTH = 50;
const DEFAULT_TYPE = "custom_authentication";

const toAttrs = (profile: ObservedProfile): TokenExchangeProfileAttributes => ({
  profileId: profile.id!,
  name: profile.name ?? "",
  subjectTokenType: profile.subject_token_type ?? "",
  actionId: profile.action_id ?? "",
  type: profile.type ?? DEFAULT_TYPE,
});

/** Get a profile by its ID; `undefined` when missing. */
const getProfile = (profileId: string) =>
  auth0
    .getTokenExchangeProfile({ id: profileId })
    .pipe(Effect.catchTag("TokenExchangeProfileNotFound", () => Effect.undefined));

const listProfiles = auth0.getTokenExchangeProfiles.items({ take: PAGE_SIZE }).pipe(
  Stream.runCollect,
  Effect.map((profiles) => Array.from(profiles) as auth0.TokenExchangeProfileResponseContent[]),
);

const findByName = Effect.fn(function* (name: string) {
  const profiles = yield* listProfiles;
  return profiles.find((profile) => profile.id !== undefined && profile.name === name);
});

/** The identity this resource claims: its name. */
const identityOf = Effect.fn(function* (id: string, props: TokenExchangeProfileProps | undefined) {
  const physicalName = yield* createPhysicalName({ id, maxLength: MAX_NAME_LENGTH });
  return {
    physicalName,
    name: typeof props?.name === "string" ? props.name : physicalName,
  };
});

/** By the ID in state, else by the name this resource claims. */
const observe = Effect.fn(function* (profileId: string | undefined, name: string) {
  if (profileId !== undefined) {
    const byId = yield* getProfile(profileId);
    if (byId !== undefined) return { profile: byId as ObservedProfile, byId: true };
  }
  const byName = yield* findByName(name);
  return byName === undefined ? undefined : { profile: byName as ObservedProfile, byId: false };
});

export const TokenExchangeProfileProvider = () =>
  Provider.succeed(TokenExchangeProfile, {
    stables: ["profileId"],
    // A profile references its Action: delete the profile first.
    nuke: { dependsOn: ["Auth0.Action"] },

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (olds === undefined || !isInputObject(news)) return undefined;
      // Auth0 can't change a profile's Action or type. An Action keeps its
      // ID across updates, so an unresolved ID is a new Action.
      if (
        !isResolved(news.actionId) ||
        news.actionId !== olds.actionId ||
        !isResolved(news.type) ||
        (news.type ?? DEFAULT_TYPE) !== (olds.type ?? DEFAULT_TYPE)
      ) {
        // A subject token type is unique in the tenant: when the new
        // profile keeps it, the old one goes first.
        const keepsSubject =
          !isResolved(news.subjectTokenType) || news.subjectTokenType === olds.subjectTokenType;
        // Reconcile finds a profile by its name, so under the same name the
        // replacement would take the old one.
        const keepsName =
          news.name !== undefined &&
          (!isResolved(news.name) || news.name === (output?.name ?? olds.name));
        return { action: "replace", deleteFirst: keepsSubject || keepsName } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const { physicalName, name } = yield* identityOf(id, olds);
      const found = yield* observe(output?.profileId, output?.name ?? name);
      if (found === undefined) return undefined;
      const attrs = toAttrs(found.profile);
      // No metadata to mark ownership: the ID in state, the previous
      // generation's ID, or the generated name proves the profile is ours.
      const owned =
        found.byId ||
        (previous !== undefined && previous.profileId === found.profile.id) ||
        found.profile.name === physicalName;
      return owned ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const profiles = yield* listProfiles;
      return profiles
        .filter(
          (profile) =>
            profile.id !== undefined && hasPhysicalNameShape(profile.name, MAX_NAME_LENGTH),
        )
        .map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { name } = yield* identityOf(id, news);

      // Observe: by the ID in state, else by the name.
      let profile: ObservedProfile | undefined = (yield* observe(output?.profileId, name))?.profile;

      // Ensure.
      if (profile === undefined) {
        profile = yield* auth0.createTokenExchangeProfile({
          name,
          subject_token_type: news.subjectTokenType,
          action_id: news.actionId,
          type: news.type ?? DEFAULT_TYPE,
        });
      }
      const profileId = profile.id!;

      // Sync the name and subject token type (the Action and type replace).
      const changed: { name?: string; subject_token_type?: string } = {};
      if (profile.name !== name) changed.name = name;
      if (profile.subject_token_type !== news.subjectTokenType) {
        changed.subject_token_type = news.subjectTokenType;
      }
      if (Object.keys(changed).length > 0) {
        // PATCH answers with no body: the profile is what was observed, changed.
        yield* auth0.updateTokenExchangeProfile({ id: profileId, ...changed });
        profile = { ...profile, ...changed };
      }
      return toAttrs({ ...profile, id: profileId });
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* auth0.deleteTokenExchangeProfile({ id: output.profileId });
    }),
  });
