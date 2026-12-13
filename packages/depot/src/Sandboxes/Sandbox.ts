import { none } from "@distilled.cloud/depot/Retry";
import * as Api from "@distilled.cloud/depot/sandboxes";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { physicalName, requireResource, waitForReady } from "../internal.ts";
import type { Providers } from "../Providers.ts";

export interface SandboxProps {
  /** Depot Registry image to boot. Omit to use Depot's default image. */
  image?: string;
  /** CPU and memory configuration. */
  resources?: Api.Resources;
  /** Processor architecture. */
  architecture?: Api.Architecture;
  /** Non-secret command environment values. */
  env?: Record<string, string>;
  /** Depot CI secret references to expose at command time. */
  configuration?: Api.SandboxConfiguration;
  /** Keep the sandbox off the organization's configured Tailscale network. */
  disableTailnet?: boolean;
  /** Lifetime in minutes. Expired sandboxes can be recreated on a later deployment. */
  timeoutMinutes: number;
}

export type Sandbox = Resource<
  "Depot.Sandboxes.Sandbox",
  SandboxProps,
  Api.Sandbox,
  never,
  Providers,
  { sandboxId: string }
>;

const terminal = (status: Api.SandboxStatus) =>
  status === "SANDBOX_STATUS_FINISHED" ||
  status === "SANDBOX_STATUS_CANCELLED" ||
  status === "SANDBOX_STATUS_FAILED";

/**
 * An ephemeral Depot sandbox booted from an OCI image. Changing its configuration
 * replaces the instance. Destroy requests cancellation of a running sandbox.
 *
 * ### Booting an image
 * **Example:** Boot the Depot base image with a ten-minute lifetime
 * ```typescript
 * const sandbox = yield* Depot.Sandboxes.Sandbox("BuildEnvironment", {
 *   timeoutMinutes: 10,
 * });
 * ```
 *
 * @resource
 * @product Sandboxes
 */
export const Sandbox = Resource<Sandbox>("Depot.Sandboxes.Sandbox");

export const SandboxProvider = () =>
  Provider.effect(
    Sandbox,
    Effect.gen(function* () {
      const get = yield* Api.getSandbox;
      const create = yield* Api.createSandbox;
      const kill = yield* Api.killSandbox;
      const find = (sandboxId: string) =>
        get({ id: sandboxId }).pipe(
          Effect.map(({ sandbox }) => sandbox),
          Effect.catchTag("DepotNotFound", () => Effect.undefined),
        );
      const findByName = (name: string) =>
        Api.listSandboxes.items({}).pipe(
          Stream.filter((sandbox) => sandbox.name === name && !terminal(sandbox.status)),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        );
      const stop = (sandboxId: string) =>
        kill({ sandbox: { id: sandboxId } }).pipe(
          Effect.catchTags({
            DepotNotFound: () => Effect.void,
            DepotFailedPrecondition: (error) =>
              find(sandboxId).pipe(
                Effect.flatMap((current) =>
                  !current || terminal(current.status) ? Effect.void : Effect.fail(error),
                ),
              ),
          }),
        );
      const ready = (sandboxId: string) =>
        waitForReady(
          find(sandboxId),
          sandboxId,
          (sandbox) => sandbox.status,
          (sandbox) => sandbox.status === "SANDBOX_STATUS_RUNNING",
          (sandbox) => terminal(sandbox.status),
        );
      return {
        stables: ["sandboxId", "organizationId"],
        lookup: ({ sandboxId }) => find(sandboxId),
        diff: Effect.fn(function* ({ olds, news, output }) {
          if (!isResolved(news) || !deepEqual(olds, news)) return { action: "replace" } as const;
          if (
            output?.expiresAt !== undefined &&
            Date.parse(output.expiresAt) <= (yield* Clock.currentTimeMillis)
          )
            return { action: "replace" } as const;
        }),
        read: Effect.fn(function* ({ id, output }) {
          const name = yield* physicalName(id);
          const sandbox = yield* output ? find(output.sandboxId) : findByName(name);
          return sandbox && !terminal(sandbox.status) ? sandbox : undefined;
        }),
        reconcile: Effect.fn(function* ({ id, news, output }) {
          const name = yield* physicalName(id);
          const current = yield* output ? find(output.sandboxId) : findByName(name);
          if (current && !terminal(current.status)) return yield* ready(current.sandboxId);
          const { image, ...options } = news;
          const response = yield* create({
            name,
            runtime: image === undefined ? undefined : { imageRef: image },
            ...options,
          }).pipe(none);
          const sandbox = yield* requireResource(response.sandbox, "CreateSandbox");
          if (sandbox.status === "SANDBOX_STATUS_RUNNING") return sandbox;
          return yield* ready(sandbox.sandboxId).pipe(
            Effect.tapError(() => stop(sandbox.sandboxId)),
          );
        }),
        delete: Effect.fn(function* ({ output }) {
          const sandbox = yield* find(output.sandboxId);
          if (sandbox && !terminal(sandbox.status)) yield* stop(sandbox.sandboxId);
        }),
      };
    }),
  );
