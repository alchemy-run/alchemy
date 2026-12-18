import {
  benefitsCreate,
  benefitsDelete,
  benefitsGet,
  benefitsList,
  benefitsUpdate,
  type Benefit as PolarBenefit,
  type BenefitCreate,
  type BenefitsUpdateRequestBody,
} from "@distilled.cloud/polar";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { collectAll, findOwned, jsonEqual } from "./internal/Owned.ts";
import {
  desiredMetadata,
  hasAlchemyMetadata,
  isAlchemyOwned,
  metadataChanged,
  userMetadata,
} from "./Metadata.ts";
import type { Providers } from "./Providers.ts";

/** Who can see a benefit: everyone, only you, or nobody until published. */
export type BenefitVisibility = "public" | "private" | "draft";

interface BenefitBaseProps {
  /**
   * What the customer gets, shown on the checkout page and in the customer
   * portal (3–42 characters).
   */
  description: string;
  /**
   * Whether customers see the benefit on the checkout page and in the
   * portal.
   * @default "public"
   */
  visibility?: BenefitVisibility;
  /** An id from your own system, unique among the organization's benefits. */
  externalId?: string;
  /**
   * User-defined metadata. Alchemy ownership keys (`alchemy_stack` /
   * `alchemy_stage` / `alchemy_id`) are merged in automatically.
   */
  metadata?: Record<string, string>;
}

/** A benefit you fulfil yourself, optionally with a private note to the customer. */
export interface CustomBenefitProps extends BenefitBaseProps {
  type: "custom";
  /** Private note shown to customers who have the benefit, e.g. a support email. */
  note?: string;
}

/**
 * An entitlement your app checks at runtime: a customer with the benefit
 * has the flag, e.g. `customer.state.granted_benefits`.
 */
export interface FeatureFlagBenefitProps extends BenefitBaseProps {
  type: "feature_flag";
}

/** Credits on a {@link Meter} granted each billing period. */
export interface MeterCreditBenefitProps extends BenefitBaseProps {
  type: "meter_credit";
  /** The meter the credits apply to. */
  meterId: string;
  /** Units credited each period. */
  units: number;
  /**
   * Whether unused units roll over to the next period.
   * @default false
   */
  rollover?: boolean;
}

/** License keys Polar issues and validates for you. */
export interface LicenseKeysBenefitProps extends BenefitBaseProps {
  type: "license_keys";
  /** Prefix of every issued key, e.g. `"ACME"`. */
  prefix?: string;
  /** How long a key stays valid after it is issued. Keys never expire if omitted. */
  expires?: { ttl: number; timeframe: "day" | "month" | "year" };
  /** How many machines may activate a key, and whether customers can manage them. */
  activations?: { limit: number; enableCustomerAdmin: boolean };
  /** How many times a key may be used (validated with an increment). */
  limitUsage?: number;
}

/** Files customers can download. */
export interface DownloadablesBenefitProps extends BenefitBaseProps {
  type: "downloadables";
  /** Ids of uploaded files (`files:write`). */
  files: string[];
  /** File ids hidden from new customers but kept for existing ones. */
  archived?: Record<string, boolean>;
}

/** A Discord role in your server. Needs Polar's Discord bot in the guild. */
export interface DiscordBenefitProps extends BenefitBaseProps {
  type: "discord";
  /** The Discord server id. */
  guildId: string;
  /** The role granted to customers. */
  roleId: string;
  /**
   * Whether to remove the customer from the server when the benefit is revoked.
   * @default false
   */
  kickMember?: boolean;
}

/** Access to a GitHub repository. Needs the Polar GitHub app on the repository's owner. */
export interface GitHubRepositoryBenefitProps extends BenefitBaseProps {
  type: "github_repository";
  /** The owner (user or organization) of the repository. */
  repositoryOwner: string;
  /** The repository name. */
  repositoryName: string;
  /** The permission customers get. */
  permission: "pull" | "triage" | "push" | "maintain" | "admin";
}

/** A Slack Connect channel per customer. Needs a Slack integration on the organization. */
export interface SlackSharedChannelBenefitProps extends BenefitBaseProps {
  type: "slack_shared_channel";
  /** The organization's Slack integration id. */
  slackIntegrationId: string;
  /** Name template for each customer's channel, e.g. `"acme-{customer}"`. */
  channelNameTemplate: string;
  /**
   * Whether the channel is private.
   * @default true
   */
  private?: boolean;
  /** Message posted when the channel is created. */
  welcomeMessage?: string;
  /**
   * Whether the channel is archived when the benefit is revoked.
   * @default true
   */
  archiveOnRevoke?: boolean;
  /** Your team's emails invited to each channel. */
  teamInvitees?: string[];
}

export type BenefitProps =
  | CustomBenefitProps
  | FeatureFlagBenefitProps
  | MeterCreditBenefitProps
  | LicenseKeysBenefitProps
  | DownloadablesBenefitProps
  | DiscordBenefitProps
  | GitHubRepositoryBenefitProps
  | SlackSharedChannelBenefitProps;

/** The benefit types Polar supports. */
export type BenefitType = BenefitProps["type"];

export type Benefit = Resource<
  "Polar.Benefit",
  BenefitProps,
  {
    /** Polar benefit id. */
    id: string;
    /** The benefit type. */
    type: BenefitType;
    /** What the customer gets. */
    description: string;
    /** Who can see the benefit. */
    visibility: BenefitVisibility;
    /** The type's settings, as Polar reports them (snake_case). */
    properties: Record<string, unknown>;
    /** Whether Polar lets the benefit be deleted. */
    deletable: boolean;
    /** The external id, if set. */
    externalId: string | undefined;
    /** User-defined metadata (Alchemy ownership keys stripped). */
    metadata: Record<string, string>;
    /** Organization the benefit belongs to. */
    organizationId: string;
    /** ISO timestamp when the benefit was created. */
    createdAt: string;
  },
  never,
  Providers,
  BenefitLookup
>;

/** Props for {@link Benefit.lookup}: find a benefit this stack doesn't manage. */
export interface BenefitLookup {
  /** Polar benefit id. */
  id: string;
}

/**
 * A Polar Benefit — what a customer gets when they buy a {@link Product}:
 * an entitlement your app checks, meter credits, license keys, downloads,
 * a Discord role, GitHub repository access, or a Slack channel. Attach it
 * to products with the product's `benefits` prop.
 *
 * Changing `type` replaces the benefit; everything else updates in place.
 * Deleting a benefit revokes it from every customer who has it.
 *
 * @see https://polar.sh/docs/features/benefits/introduction
 *
 * ### Entitlements
 * **Example:** A feature flag your app checks
 * ```typescript
 * const sso = yield* Polar.Benefit("Sso", {
 *   type: "feature_flag",
 *   description: "Single sign-on",
 * });
 * ```
 *
 * ### Usage credits
 * **Example:** 10,000 API calls a month, rolling over
 * ```typescript
 * const apiCalls = yield* Polar.Meter("ApiCalls", {
 *   filter: {
 *     conjunction: "and",
 *     clauses: [{ property: "name", operator: "eq", value: "api_call" }],
 *   },
 *   aggregation: { func: "count" },
 * });
 * const credits = yield* Polar.Benefit("ApiCredits", {
 *   type: "meter_credit",
 *   description: "10k API calls / month",
 *   meterId: apiCalls.id,
 *   units: 10_000,
 *   rollover: true,
 * });
 * ```
 *
 * ### License keys
 * **Example:** Keys valid for a year on up to three machines
 * ```typescript
 * const keys = yield* Polar.Benefit("LicenseKeys", {
 *   type: "license_keys",
 *   description: "Desktop app license",
 *   prefix: "ACME",
 *   expires: { ttl: 1, timeframe: "year" },
 *   activations: { limit: 3, enableCustomerAdmin: true },
 * });
 * ```
 *
 * ### Custom benefits
 * **Example:** Priority support with a private note
 * ```typescript
 * const support = yield* Polar.Benefit("Support", {
 *   type: "custom",
 *   description: "Priority support",
 *   note: "Email priority@example.com",
 * });
 * ```
 *
 * ### Integrations
 * **Example:** GitHub repository access
 * ```typescript
 * // Install the Polar GitHub app on the repository's owner first.
 * const repo = yield* Polar.Benefit("SourceAccess", {
 *   type: "github_repository",
 *   description: "Access to the private repository",
 *   repositoryOwner: "acme",
 *   repositoryName: "pro-components",
 *   permission: "pull",
 * });
 * ```
 *
 * @resource
 * @product Benefit
 */
export const Benefit = Resource<Benefit>("Polar.Benefit");

/** The type-specific `properties` body Polar expects, from the props. */
const propertiesOf = (props: BenefitProps): Record<string, unknown> => {
  switch (props.type) {
    case "custom":
      return { note: props.note ?? null };
    case "feature_flag":
      return {};
    case "meter_credit":
      return { meter_id: props.meterId, units: props.units, rollover: props.rollover ?? false };
    case "license_keys":
      return {
        prefix: props.prefix ?? null,
        expires: props.expires ?? null,
        activations:
          props.activations === undefined
            ? null
            : {
                limit: props.activations.limit,
                enable_customer_admin: props.activations.enableCustomerAdmin,
              },
        limit_usage: props.limitUsage ?? null,
      };
    case "downloadables":
      return { files: props.files, archived: props.archived ?? {} };
    case "discord":
      return {
        guild_id: props.guildId,
        role_id: props.roleId,
        kick_member: props.kickMember ?? false,
      };
    case "github_repository":
      return {
        repository_owner: props.repositoryOwner,
        repository_name: props.repositoryName,
        permission: props.permission,
      };
    case "slack_shared_channel":
      return {
        slack_integration_id: props.slackIntegrationId,
        channel_name_template: props.channelNameTemplate,
        private: props.private ?? true,
        welcome_message: props.welcomeMessage ?? null,
        archive_on_revoke: props.archiveOnRevoke ?? true,
        team_invitees: props.teamInvitees ?? [],
      };
  }
};

/**
 * Whether the observed properties already hold every desired value. Polar
 * adds read-only fields to some types (a Discord benefit's guild token), so
 * only the keys Alchemy sets are compared.
 */
const propertiesMatch = (observed: Record<string, unknown>, desired: Record<string, unknown>) =>
  Object.entries(desired).every(([key, value]) => jsonEqual(observed[key] ?? null, value));

const toAttrs = (benefit: PolarBenefit) => ({
  id: benefit.id,
  type: benefit.type as BenefitType,
  description: benefit.description,
  visibility: benefit.visibility as BenefitVisibility,
  properties: { ...(benefit.properties as Record<string, unknown>) },
  deletable: benefit.deletable,
  externalId: benefit.external_id ?? undefined,
  metadata: userMetadata(benefit.metadata),
  organizationId: benefit.organization_id,
  createdAt: benefit.created_at,
});

const getById = (id: string) =>
  benefitsGet({ id }).pipe(
    Effect.map((benefit) => (benefit.is_deleted ? undefined : benefit)),
    Effect.catchTag("NotFound", () => Effect.undefined),
  );

const observe = Effect.fn(function* (
  logicalId: string,
  instanceId: string,
  id: string | undefined,
) {
  if (id !== undefined) {
    const byId = yield* getById(id);
    if (byId !== undefined) return byId;
  }
  return yield* findOwned(benefitsList.items({ limit: 100 }), logicalId, instanceId);
});

export const BenefitProvider = () =>
  Provider.succeed(Benefit, {
    stables: ["id", "type", "organizationId", "createdAt"],

    diff: Effect.fn(function* ({ news, olds }) {
      if (!isResolved(news)) return undefined;
      if (news.type !== olds.type) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    lookup: Effect.fn(function* ({ id }) {
      const benefit = yield* getById(id);
      return benefit === undefined ? undefined : toAttrs(benefit);
    }),

    read: Effect.fn(function* ({ id, instanceId, output }) {
      const benefit = yield* observe(id, instanceId, output?.id);
      if (benefit === undefined) return undefined;
      const attrs = toAttrs(benefit);
      return (yield* hasAlchemyMetadata(id, benefit.metadata)) ? attrs : Unowned(attrs);
    }),

    list: Effect.fn(function* () {
      const benefits = yield* collectAll(benefitsList.items({ limit: 100 }));
      return benefits.filter((benefit) => isAlchemyOwned(benefit.metadata)).map(toAttrs);
    }),

    reconcile: Effect.fn(function* ({ id, instanceId, news, output }) {
      const metadata = yield* desiredMetadata(id, instanceId, news.metadata);
      const visibility = news.visibility ?? "public";
      const properties = propertiesOf(news);

      let benefit = yield* observe(id, instanceId, output?.id);
      if (benefit === undefined) {
        benefit = yield* benefitsCreate({
          body: {
            type: news.type,
            description: news.description,
            visibility,
            properties,
            ...(news.externalId !== undefined ? { external_id: news.externalId } : {}),
            metadata,
          } as BenefitCreate,
        });
      }

      const changed =
        benefit.description !== news.description ||
        benefit.visibility !== visibility ||
        (benefit.external_id ?? undefined) !== news.externalId ||
        !propertiesMatch(benefit.properties as Record<string, unknown>, properties) ||
        metadataChanged(benefit.metadata, metadata);
      if (!changed) return toAttrs(benefit);

      const updated = yield* benefitsUpdate({
        id: benefit.id,
        body: {
          type: news.type,
          description: news.description,
          visibility,
          properties,
          ...(news.externalId !== undefined ? { external_id: news.externalId } : {}),
          metadata,
        } as BenefitsUpdateRequestBody,
      });
      return toAttrs(updated);
    }),

    delete: Effect.fn(function* ({ output }) {
      yield* benefitsDelete({ id: output.id }).pipe(Effect.catchTag("NotFound", () => Effect.void));
    }),
  });
