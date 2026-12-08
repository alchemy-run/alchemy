import * as previews from "@distilled.cloud/daytona/v2/previews";
import * as sandboxes from "@distilled.cloud/daytona/v2/sandboxes";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { declarable } from "./internal/Declared.ts";
import { parsePortsLabel, PORTS_LABEL } from "./internal/Labels.ts";
import { parentPending } from "./internal/Pending.ts";
import { resolved, type Ref } from "./internal/Ref.ts";
import type { Providers } from "./Providers.ts";

/** A sandbox, by id. Accepts a `DaytonaV2.Sandbox` or `{ sandboxId }`. */
export type SandboxPortTargetRef = { readonly sandboxId: string };

export interface SandboxPortProps {
  /** Sandbox whose port to expose. Changing it replaces the port exposure. */
  sandbox: Ref<SandboxPortTargetRef>;
  /** TCP port number inside the sandbox. Changing it replaces the port exposure. */
  port: number;
  /** Whether preview URLs work without a preview token. Updated in place. @default false */
  public?: boolean;
}

export interface SandboxPortAttributes {
  /** Sandbox ID. */
  sandboxId: string;
  /** Exposed TCP port number. */
  port: number;
  /** Whether the port is publicly accessible. */
  public: boolean;
  /** Host-based preview URL (`<scheme>://<port>-<sandbox_id>.<domain>/`). */
  url: string;
  /** When the port was first exposed. */
  createdAt: string;
}

export type SandboxPort = Resource<
  "DaytonaV2.SandboxPort",
  SandboxPortProps,
  SandboxPortAttributes,
  never,
  Providers
>;

/**
 * Exposes a TCP port on a Daytona v2 {@link Sandbox} with a host-based preview
 * URL (`PUT /sandboxes/{sandbox_id}/ports/{port}`).
 *
 * ### Exposing a Port
 * **Example:** Expose a dev server on port 8080 publicly
 * ```typescript
 * import { DevBox } from "./sandboxes.ts";
 *
 * export const WebPreview = DaytonaV2.SandboxPort("WebPreview", {
 *   sandbox: DevBox,
 *   port: 8080,
 *   public: true,
 * });
 * ```
 *
 * @resource
 * @product Sandbox
 */
export const SandboxPort = declarable<SandboxPort>()(
  Resource<SandboxPort>("DaytonaV2.SandboxPort"),
);

/** The port is one a `DaytonaV2.Sandbox`'s `ports` (or its program) claims. */
export class PortClaimedBySandbox extends Data.TaggedError("DaytonaV2.PortClaimedBySandbox")<{
  readonly sandboxId: string;
  readonly port: number;
}> {
  override get message() {
    return `Port ${this.port} on sandbox ${this.sandboxId} is claimed by its DaytonaV2.Sandbox resource (its \`ports\` prop or program port). Manage each port in only one place.`;
  }
}

/**
 * A computed `sandbox` or `port` resolved to another identity during an update.
 * Deploy again: the next diff sees the change and replaces the exposure.
 */
export class SandboxPortIdentityChanged extends Data.TaggedError(
  "DaytonaV2.SandboxPortIdentityChanged",
)<{
  readonly from: { readonly sandboxId: string; readonly port: number };
  readonly to: { readonly sandboxId: string; readonly port: number };
}> {
  override get message() {
    return `DaytonaV2.SandboxPort changed from port ${this.from.port} on ${this.from.sandboxId} to port ${this.to.port} on ${this.to.sandboxId} during this deploy; deploy again to replace it (the old port stays exposed until then)`;
  }
}

const toAttributes = (sandboxId: string, p: previews.SandboxPort): SandboxPortAttributes => ({
  sandboxId,
  port: p.port,
  public: p.public,
  url: p.url,
  createdAt: p.created_at,
});

export const SandboxPortProvider = () =>
  Provider.effect(
    SandboxPort,
    Effect.succeed({
      stables: ["sandboxId", "port", "url", "createdAt"],
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as SandboxPortProps;
        // A pending direct ref to a sandbox being created or replaced (or a port
        // read from one) may resolve to a new identity. Replace through
        // the engine (so removal policies apply), deleting first so a replacement
        // that resolves to the same identity can't delete the port it confirmed.
        if (parentPending(props.sandbox) || parentPending(props.port)) {
          return { action: "replace", deleteFirst: true } as const;
        }
        // A computed ref pending through an in-place update: update, and reconcile
        // refuses it if it resolves to another identity.
        if (!isResolved(props.port) || !isResolved(props.sandbox)) return undefined;
        if (props.port !== output.port) return { action: "replace" } as const;
        if (resolved(props.sandbox).sandboxId !== output.sandboxId) {
          return { action: "replace" } as const;
        }
      }),
      read: Effect.fn(function* ({ olds, output, previous }) {
        const sandboxId =
          output?.sandboxId ?? (olds ? resolved(olds.sandbox).sandboxId : undefined);
        const port = output?.port ?? olds?.port;
        if (sandboxId === undefined || port === undefined) return undefined;
        const found = yield* previews
          .getSandboxPort({ sandbox_id: sandboxId, port })
          .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
        if (found === undefined) return undefined;
        const attrs = toAttributes(sandboxId, found);
        if (output !== undefined) return attrs;
        if (previous !== undefined && previous.sandboxId === sandboxId && previous.port === port) {
          return attrs;
        }
        // A port its Sandbox claims is never offered for adoption: reconcile
        // then refuses it as a create would.
        const sandbox = yield* sandboxes.getSandbox({ sandbox_id: sandboxId });
        if (parsePortsLabel(sandbox.labels?.[PORTS_LABEL]).includes(port)) return undefined;
        return Unowned(attrs);
      }),
      reconcile: Effect.fn(function* ({ news, olds, output }) {
        const sandboxId = resolved(news.sandbox).sandboxId;
        // The identity is fixed: a computed ref that resolved to another one
        // fails here, before any write, so state keeps the old exposure and the
        // next deploy's diff replaces it.
        if (output !== undefined && (output.sandboxId !== sandboxId || output.port !== news.port)) {
          return yield* new SandboxPortIdentityChanged({
            from: { sandboxId: output.sandboxId, port: output.port },
            to: { sandboxId, port: news.port },
          });
        }
        const desiredPublic = news.public ?? false;
        const current = yield* previews
          .getSandboxPort({ sandbox_id: sandboxId, port: news.port })
          .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
        // The Sandbox resource claims its ports before exposing them, and
        // removes the ones it claims; refuse them on create or adoption, so
        // neither resource deletes the other's.
        if (output === undefined || olds === undefined) {
          const sandbox = yield* sandboxes.getSandbox({ sandbox_id: sandboxId });
          if (parsePortsLabel(sandbox.labels?.[PORTS_LABEL]).includes(news.port)) {
            return yield* new PortClaimedBySandbox({ sandboxId, port: news.port });
          }
        }
        if (current !== undefined && current.public === desiredPublic) {
          return toAttributes(sandboxId, current);
        }
        const saved = yield* previews.setSandboxPort({
          sandbox_id: sandboxId,
          port: news.port,
          public: desiredPublic,
        });
        return toAttributes(sandboxId, saved);
      }),
      delete: Effect.fn(function* ({ output }) {
        // A sandbox already gone took its ports with it; Daytona may not answer
        // port calls on a deleting sandbox with a plain 404.
        const status = yield* sandboxes.getSandbox({ sandbox_id: output.sandboxId }).pipe(
          Effect.map((s) => s.status),
          Effect.catchTag("NotFound", () => Effect.undefined),
        );
        if (status === undefined || ["deleted", "deleting", "lost"].includes(status)) return;
        yield* previews
          .deleteSandboxPort({ sandbox_id: output.sandboxId, port: output.port })
          .pipe(Effect.catchTag("NotFound", () => Effect.void));
      }),
    }),
  );
