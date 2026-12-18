import * as kusto from "@distilled.cloud/azure/azure_kusto";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import type { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import {
  ensureRegistered,
  ignoreNotFound,
  orUndefinedIfNotFound,
  waitForProvisioned,
  waitUntilGone,
} from "../Arm.ts";
import { AzureEnvironment } from "../Environment.ts";
import { replaceOnMove } from "../internal/Diff.ts";
import type { Providers } from "../Providers.ts";
import { GroupedResource } from "../StackResourceGroup.ts";
import { isClusterOwnedByStack, lower, untilConverged, whileClusterBusy } from "./common.ts";

export interface SandboxCustomImageProps {
  /**
   * Resource group of the cluster. Changing it replaces the image.
   * @default the stack's resource group (`Azure.resourceGroup(...)`, else `<stack>-<stage>`)
   */
  resourceGroup: string;
  /** Name of the cluster. Changing it replaces the image. */
  cluster: string;
  /**
   * Image name. If omitted, a unique name (lowercase letters and digits,
   * at most 22 characters; Azure rejects hyphenated child names here) is
   * generated from the app, stage, and logical ID. Changing it replaces the
   * image.
   * @default a unique name generated from the app, stage, and logical ID
   */
  name?: string;
  /**
   * Language of the image. Changing it replaces the image.
   * @default "Python"
   */
  language?: "Python";
  /**
   * Language version, e.g. `3.10.8`. Set either `languageVersion` or
   * `baseImageName`.
   * @default unset
   */
  languageVersion?: string;
  /**
   * Base image to extend, e.g. `Python3_10_8` or another custom image's
   * name. Set either `languageVersion` or `baseImageName`.
   * @default unset
   */
  baseImageName?: string;
  /**
   * Contents of a pip `requirements.txt` with the packages to install, one
   * per line. Azure fails the build with a bare "Internal Server Error" for
   * pins that conflict with the packages the base image already ships
   * (e.g. `six==1.16.0`), so prefer unpinned names.
   * @default unset (no extra packages)
   */
  requirementsFileContent?: string;
}

export interface SandboxCustomImage extends Resource<
  "Azure.Kusto.SandboxCustomImage",
  SandboxCustomImageProps,
  {
    /** Name of the image. */
    sandboxCustomImageName: string;
    /** ARM resource ID of the image. */
    sandboxCustomImageId: string;
    /** Cluster that owns the image. */
    cluster: string;
    /** Resource group of the cluster. */
    resourceGroup: string;
    /** Language of the image. */
    language: string;
    /** Language version, if set. */
    languageVersion: string | undefined;
    /** Base image, if set. */
    baseImageName: string | undefined;
  },
  never,
  Providers
> {}

/**
 * A custom Python sandbox image for an Azure Data Explorer (Kusto)
 * cluster (`Microsoft.Kusto/clusters/sandboxCustomImages`): a language
 * version or base image plus extra pip packages, used by the `python()`
 * plugin. Building an image takes several minutes.
 *
 * @see https://learn.microsoft.com/azure/data-explorer/language-extensions#create-a-custom-image
 *
 * ### Custom Python Images
 * **Example:** Python image with extra packages
 * ```typescript
 * const cluster = yield* Azure.Kusto.Cluster("adx", {
 *   // Sandboxes need a VM size with nested virtualization.
 *   sku: { name: "Standard_E2ads_v5", tier: "Standard", capacity: 2 },
 *   languageExtensions: [{ name: "PYTHON", imageName: "Python3_10_8" }],
 * });
 * const image = yield* Azure.Kusto.SandboxCustomImage("ml", {
 *   cluster: cluster.clusterName,
 *   languageVersion: "3.10.8",
 *   requirementsFileContent: "scikit-learn\nlightgbm",
 * });
 * ```
 *
 * :::caution
 * The cluster must have the Python language extension enabled, on a SKU
 * whose VM supports nested virtualization (e.g. `Standard_E2ads_v5`).
 * :::
 *
 * :::caution
 * Changing `name`, `cluster`, `resourceGroup`, or `language` replaces the
 * image.
 * :::
 *
 * @resource
 */
export const SandboxCustomImage = GroupedResource<SandboxCustomImage>(
  "Azure.Kusto.SandboxCustomImage",
);

const getImage = (
  subscriptionId: string,
  resourceGroupName: string,
  clusterName: string,
  sandboxCustomImageName: string,
) =>
  orUndefinedIfNotFound(
    kusto.GetSandboxCustomImage({
      subscriptionId,
      resourceGroupName,
      clusterName,
      sandboxCustomImageName,
    }),
  );

const toAttrs = (
  resourceGroup: string,
  cluster: string,
  name: string,
  image: kusto.GetSandboxCustomImageResponse,
): SandboxCustomImage["Attributes"] => ({
  sandboxCustomImageName: name,
  sandboxCustomImageId: image.id ?? "",
  cluster,
  resourceGroup,
  language: image.properties?.language ?? "",
  languageVersion: image.properties?.languageVersion,
  baseImageName: image.properties?.baseImageName,
});

/** Image names reject the hyphenated format other Kusto children use. */
const createImageName = Effect.fn(function* (id: string) {
  const name = yield* createPhysicalName({
    id,
    maxLength: 22,
    lowercase: true,
    delimiter: "",
  });
  const clean = name.replace(/[^a-z0-9]/g, "");
  return /^[a-z]/.test(clean) ? clean : `i${clean}`.slice(0, 22);
});

export const SandboxCustomImageProvider = () =>
  Provider.succeed(SandboxCustomImage, {
    stables: ["sandboxCustomImageName", "sandboxCustomImageId", "cluster", "resourceGroup"],

    // Images live inside a cluster; nuke removes them with it.
    list: Effect.fn(function* () {
      return [];
    }),

    diff: Effect.fn(function* ({ news, output }) {
      if (output === undefined) return undefined;
      if (!isResolved(news)) return replaceOnMove(news, output, ["resourceGroup"]);
      if (
        lower(news.resourceGroup) !== lower(output.resourceGroup) ||
        news.cluster !== output.cluster ||
        (news.name !== undefined && news.name !== output.sandboxCustomImageName) ||
        // Azure echoes the language upper-cased (`PYTHON`).
        (output.language !== "" && lower(news.language ?? "Python") !== lower(output.language))
      ) {
        return { action: "replace" } as const;
      }
      return undefined;
    }),

    read: Effect.fn(function* ({ id, olds, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      const resourceGroup = output?.resourceGroup ?? olds?.resourceGroup;
      const cluster = output?.cluster ?? olds?.cluster;
      if (resourceGroup === undefined || cluster === undefined) {
        return undefined;
      }
      const name = output?.sandboxCustomImageName ?? olds?.name ?? (yield* createImageName(id));
      const observed = yield* getImage(subscriptionId, resourceGroup, cluster, name);
      if (observed === undefined) return undefined;
      const attrs = toAttrs(resourceGroup, cluster, name, observed);
      return output !== undefined ||
        (yield* isClusterOwnedByStack(subscriptionId, resourceGroup, cluster))
        ? attrs
        : Unowned(attrs);
    }),

    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ensureRegistered(subscriptionId, "Microsoft.Kusto");
      const { resourceGroup, cluster } = news;
      const name = news.name ?? output?.sandboxCustomImageName ?? (yield* createImageName(id));
      const where = {
        subscriptionId,
        resourceGroupName: resourceGroup,
        clusterName: cluster,
        sandboxCustomImageName: name,
      };
      const properties: kusto.SandboxCustomImageProperties = {
        language: news.language ?? "Python",
        languageVersion: news.languageVersion,
        baseImageName: news.baseImageName,
        requirementsFileContent: news.requirementsFileContent,
      };
      const get = getImage(subscriptionId, resourceGroup, cluster, name);
      // Image builds take several minutes.
      const waitReady = waitForProvisioned(
        `kusto sandbox custom image ${name}`,
        get,
        (i) => i.properties?.provisioningState,
        { interval: "15 seconds", times: 160 },
      );

      // Observe.
      let observed = yield* get;

      // Ensure.
      if (observed === undefined) {
        yield* kusto
          .SandboxCustomImagesCreateOrUpdate({ ...where, properties })
          .pipe(Effect.retry(whileClusterBusy));
      }
      observed = yield* waitReady;

      // Sync version, base image, and requirements against observed state.
      const drifted = (image: NonNullable<typeof observed>) => {
        const props = image.properties;
        return (
          (news.languageVersion !== undefined && props?.languageVersion !== news.languageVersion) ||
          (news.baseImageName !== undefined && props?.baseImageName !== news.baseImageName) ||
          (news.requirementsFileContent !== undefined &&
            props?.requirementsFileContent !== news.requirementsFileContent)
        );
      };
      if (drifted(observed)) {
        yield* kusto
          .UpdateSandboxCustomImage({ ...where, properties })
          .pipe(Effect.retry(whileClusterBusy));
        observed = yield* waitForProvisioned(
          `kusto sandbox custom image ${name}`,
          get,
          untilConverged(
            (i) => i.properties?.provisioningState,
            (i) => !drifted(i),
          ),
          { interval: "15 seconds", times: 160 },
        );
      }

      return toAttrs(resourceGroup, cluster, name, observed);
    }),

    delete: Effect.fn(function* ({ output }) {
      const { subscriptionId } = yield* AzureEnvironment.current;
      yield* ignoreNotFound(
        kusto
          .DeleteSandboxCustomImage({
            subscriptionId,
            resourceGroupName: output.resourceGroup,
            clusterName: output.cluster,
            sandboxCustomImageName: output.sandboxCustomImageName,
          })
          .pipe(Effect.retry(whileClusterBusy)),
      );
      yield* waitUntilGone(
        `kusto sandbox custom image ${output.sandboxCustomImageName}`,
        getImage(
          subscriptionId,
          output.resourceGroup,
          output.cluster,
          output.sandboxCustomImageName,
        ),
        { interval: "10 seconds", times: 60 },
      );
    }),
  });
