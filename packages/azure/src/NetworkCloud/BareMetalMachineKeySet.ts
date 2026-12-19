import * as nc from "@distilled.cloud/azure/networkcloud";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  desiredTags,
  ensureRegistered,
  ignoreNotFound,
  isOwned,
  orUndefinedIfNotFound,
  tagsDiffer,
  userTags,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import {
  createNexusName,
  customLocation,
  NEXUS_BUDGET,
  NEXUS_NAMESPACE,
  propertyDelta,
  sameArm,
  waitNexusProvisioned,
} from "./Common.ts";
import type { NexusKeySetUser } from "./Types.ts";

export interface BareMetalMachineKeySetProps {
  /**
   * Resource group the bare metal machine key set is created in. Changing it replaces the
   * bare metal machine key set.
   */
  resourceGroup: string;
  /**
   * Name of the Nexus cluster the key set belongs to. Changing it replaces the bare metal machine key set.
   */
  clusterName: string;
  /**
   * Name of the bare metal machine key set. If omitted, a unique name is generated from the
   * app, stage, and logical ID. Changing it replaces the bare metal machine key set.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Azure location of the bare metal machine key set; must match the location of the Nexus
   * cluster. Changing it replaces the bare metal machine key set.
   * @default the `Azure.Location` layer, else the profile location, else `eastus`
   */
  location?: string;
  /**
   * ARM ID of the Nexus cluster's custom location (`clusterExtendedLocation`).
   * Changing it replaces the bare metal machine key set.
   */
  customLocationId: string;
  /** Object ID of the Entra ID group whose members may use the key set. */
  azureGroupId: string;
  /** When the key set expires (ISO 8601 date-time). */
  expiration: string;
  /** IP addresses of jump hosts allowed to connect to the machines. */
  jumpHostsAllowed: string[];
  /**
   * Name of the OS group the users join. Changing it replaces the key set.
   * @default none
   */
  osGroupName?: string;
  /**
   * Access level: `Standard`, `Superuser`, or `Other`. Changing it
   * replaces the key set.
   */
  privilegeLevel: "Standard" | "Superuser" | "Other";
  /**
   * Custom privilege level name when `privilegeLevel` is `Other`. Changing
   * it replaces the key set.
   * @default none
   */
  privilegeLevelName?: string;
  /** Users and their SSH public keys. */
  userList: NexusKeySetUser[];
  /**
   * User tags. Alchemy ownership tags (`alchemy::stack`, `alchemy::stage`,
   * `alchemy::id`) are merged in automatically.
   * @default {}
   */
  tags?: Record<string, string>;
}

export interface BareMetalMachineKeySet extends Resource<
  "Azure.NetworkCloud.BareMetalMachineKeySet",
  BareMetalMachineKeySetProps,
  {
    /** Name of the bare metal machine key set. */
    bareMetalMachineKeySetName: string;
    /** ARM resource ID of the bare metal machine key set. */
    bareMetalMachineKeySetId: string;
    /** Resource group that holds the bare metal machine key set. */
    resourceGroup: string;
    /** Name of the parent Nexus cluster. */
    clusterName: string;
    /** Location of the bare metal machine key set. */
    location: string;
    /** Custom location the bare metal machine key set is deployed to. */
    customLocationId: string | undefined;
    /** When the key set was last validated. */
    lastValidation: string | undefined;
    /** Detailed status reported by the platform. */
    detailedStatus: string | undefined;
    /** Message describing the detailed status. */
    detailedStatusMessage: string | undefined;
    /** Provisioning state, e.g. `Succeeded`. */
    provisioningState: string | undefined;
    /** User tags (Alchemy ownership tags stripped). */
    tags: Record<string, string>;
  },
  never,
  Providers
> {}

/**
 * An Azure Operator Nexus bare metal machine key set — SSH access for an
 * Entra ID group to the bare metal machines of a Nexus cluster, with an
 * expiry and allowed jump hosts. Needs a deployed Operator Nexus cluster.
 *
 * ARM type: `Microsoft.NetworkCloud/clusters/bareMetalMachineKeySets`.
 * See the [Azure documentation](https://learn.microsoft.com/azure/operator-nexus/howto-baremetal-bmm-ssh).
 *
 * :::caution
 * Changing `resourceGroup`, `clusterName`, `name`, `location`,
 * `customLocationId`, `osGroupName`, `privilegeLevel`, or `privilegeLevelName`
 * replaces the key set.
 * :::
 *
 * ### Creating a Key Set
 * **Example:** Superuser access for an operations group
 * ```typescript
 * // An existing Operator Nexus cluster, "site1", in the stack's resource group.
 * const customLocationId =
 *   "/subscriptions/00000000-0000-0000-0000-000000000000/resourceGroups/nexus/providers/Microsoft.ExtendedLocation/customLocations/site1-cl";
 * const keys = yield* Azure.NetworkCloud.BareMetalMachineKeySet("ops", {
 *   clusterName: "site1",
 *   customLocationId,
 *   azureGroupId: "00000000-0000-0000-0000-000000000000",
 *   expiration: "2027-01-01T00:00:00Z",
 *   jumpHostsAllowed: ["10.0.0.4"],
 *   privilegeLevel: "Superuser",
 *   userList: [
 *     {
 *       azureUserName: "ops1",
 *       sshPublicKey: { keyData: "ssh-ed25519 AAAA..." },
 *     },
 *   ],
 * });
 * ```
 *
 * @resource
 */
export const BareMetalMachineKeySet = GroupedResource<BareMetalMachineKeySet>(
  "Azure.NetworkCloud.BareMetalMachineKeySet",
);

type Observed = nc.GetBareMetalMachineKeySetResponse;

const getBareMetalMachineKeySet = (
  subscriptionId: string,
  resourceGroupName: string,
  clusterName: string,
  name: string,
) =>
  orUndefinedIfNotFound(
    nc.GetBareMetalMachineKeySet({
      subscriptionId,
      resourceGroupName,
      clusterName,
      bareMetalMachineKeySetName: name,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  clusterName: string,
  name: string,
  observed: Observed,
): BareMetalMachineKeySet["Attributes"] => {
  const p = observed.properties;
  return {
    bareMetalMachineKeySetName: name,
    bareMetalMachineKeySetId: observed.id ?? "",
    resourceGroup,
    clusterName,
    location: observed.location,
    customLocationId: observed.extendedLocation?.name,
    lastValidation: p.lastValidation,
    detailedStatus: p?.detailedStatus,
    detailedStatusMessage: p?.detailedStatusMessage,
    provisioningState: p?.provisioningState,
    tags: userTags(observed.tags),
  };
};

export const BareMetalMachineKeySetProvider = () =>
  Provider.succeed(BareMetalMachineKeySet, {
    stables: [
      "bareMetalMachineKeySetName",
      "bareMetalMachineKeySetId",
      "resourceGroup",
      "clusterName",
      "location",
      "customLocationId",
    ],

    // Children vanish with their cluster; the parent's list covers them.
    list: () => Effect.succeed([]),

    diff: Effect.fn(function* ({ news, olds, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup", "location"]);
      if (
        !sameArm(news.resourceGroup, output.resourceGroup) ||
        !sameArm(news.clusterName, output.clusterName) ||
        (news.name !== undefined && !sameArm(news.name, output.bareMetalMachineKeySetName)) ||
        (news.location !== undefined && !sameArm(news.location, output.location)) ||
        !sameArm(news.customLocationId, output.customLocationId) ||
        (olds !== undefined &&
          (news.osGroupName !== olds.osGroupName ||
            !sameArm(news.privilegeLevel, olds.privilegeLevel) ||
            news.privilegeLevelName !== olds.privilegeLevelName))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      if (resourceGroup === undefined) return undefined;
      const clusterName = output?.clusterName ?? olds?.clusterName;
      if (clusterName === undefined) return undefined;
      const name =
        output?.bareMetalMachineKeySetName ?? olds?.name ?? (yield* createNexusName(id, 63));
      const observed = yield* getBareMetalMachineKeySet(
        subscriptionId,
        resourceGroup,
        clusterName,
        name,
      );
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, clusterName, name, observed);
      return (yield* isOwned(id, observed.tags)) ? attrs : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const env = yield* AzureEnvironment.current;
      const { subscriptionId } = env;
      yield* ensureRegistered(subscriptionId, NEXUS_NAMESPACE);
      const resourceGroup = news.resourceGroup;
      const clusterName = news.clusterName;
      const name =
        news.name ?? output?.bareMetalMachineKeySetName ?? (yield* createNexusName(id, 63));
      const location = news.location ?? output?.location ?? env.location;
      const tags = yield* desiredTags(id, news.tags);
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        clusterName,
        bareMetalMachineKeySetName: name,
      };
      const label = `Nexus bare metal machine key set ${name}`;
      const get = getBareMetalMachineKeySet(subscriptionId, resourceGroup, clusterName, name);

      // Observe.
      let observed = yield* get;

      // Ensure.
      if (observed === undefined) {
        yield* nc.BareMetalMachineKeySetsCreateOrUpdate({
          ...where,
          location,
          tags,
          extendedLocation: customLocation(news.customLocationId),
          properties: {
            azureGroupId: news.azureGroupId,
            expiration: news.expiration,
            jumpHostsAllowed: news.jumpHostsAllowed,
            osGroupName: news.osGroupName,
            privilegeLevel: news.privilegeLevel,
            privilegeLevelName: news.privilegeLevelName,
            userList: news.userList,
          },
        });
      }
      observed = yield* waitNexusProvisioned(label, get, NEXUS_BUDGET);

      // Sync mutable aspects against observed state; send only the delta.
      const expirationChanged =
        Date.parse(observed.properties.expiration) !== Date.parse(news.expiration);
      const listDelta = propertyDelta(observed.properties, {
        jumpHostsAllowed: news.jumpHostsAllowed,
        userList: news.userList,
      });
      const delta =
        listDelta === undefined && !expirationChanged
          ? undefined
          : {
              ...listDelta,
              expiration: expirationChanged ? news.expiration : undefined,
            };
      const tagsChanged = tagsDiffer(observed.tags, tags);
      if (delta !== undefined || tagsChanged) {
        yield* nc.UpdateBareMetalMachineKeySet({
          ...where,
          tags: tagsChanged ? tags : undefined,
          properties: delta,
        });
        observed = yield* waitNexusProvisioned(label, get, NEXUS_BUDGET);
      }

      return toAttrs(resourceGroup, clusterName, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const name = output.bareMetalMachineKeySetName;
      yield* ignoreNotFound(
        nc.DeleteBareMetalMachineKeySet({
          subscriptionId,
          resourceGroupName: output.resourceGroup,
          clusterName: output.clusterName,
          bareMetalMachineKeySetName: name,
        }),
      );
      yield* waitUntilGone(
        `Nexus bare metal machine key set ${name}`,
        getBareMetalMachineKeySet(subscriptionId, output.resourceGroup, output.clusterName, name),
        NEXUS_BUDGET,
      );
    }),

    nuke: {
      dependsOn: ["Azure.Resources.ResourceGroup", "Azure.NetworkCloud.Cluster"],
    },
  });
