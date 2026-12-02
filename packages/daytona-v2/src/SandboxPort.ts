import * as previews from "@distilled.cloud/daytona-v2/previews";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { declarable } from "./internal/Declared.ts";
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
      list: () => Effect.succeed([]),
      diff: Effect.fn(function* ({ news, output }) {
        if (output === undefined) return undefined;
        const props = news as SandboxPortProps;
        // A pending port may resolve to anything: update, keeping nothing stable.
        // Reconcile removes the old exposure if the identity moved.
        if (!isResolved(props.port)) return { action: "update", stables: [] } as const;
        if (props.port !== output.port) return { action: "replace" } as const;
        // The sandbox id is stable, so an unresolved one means the sandbox is
        // being replaced. Update in place and keep only `port` stable: reconcile
        // exposes the port on the new sandbox, and the old one takes its ports along.
        if (!isResolved(props.sandbox)) return { action: "update", stables: ["port"] } as const;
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
        return Unowned(attrs);
      }),
      reconcile: Effect.fn(function* ({ news, output }) {
        const sandboxId = resolved(news.sandbox).sandboxId;
        // Planned as an update while the target was pending, the port may have
        // moved: remove the old exposure so it doesn't leak.
        if (output !== undefined && (output.sandboxId !== sandboxId || output.port !== news.port)) {
          yield* previews
            .deleteSandboxPort({ sandbox_id: output.sandboxId, port: output.port })
            .pipe(Effect.catchTag("NotFound", () => Effect.void));
        }
        const desiredPublic = news.public ?? false;
        const current = yield* previews
          .getSandboxPort({ sandbox_id: sandboxId, port: news.port })
          .pipe(Effect.catchTag("NotFound", () => Effect.undefined));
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
        yield* previews
          .deleteSandboxPort({ sandbox_id: output.sandboxId, port: output.port })
          .pipe(Effect.catchTag("NotFound", () => Effect.void));
      }),
    }),
  );
