import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import { isGeneratedName, physicalName } from "./internal/Ownership.ts";
import type { Providers } from "./Providers.ts";

/** Every MCP tunnel request names this beta. */
export const MCP_TUNNELS_BETA = ["mcp-tunnels-2026-06-22"];

export interface TunnelProps {
  /**
   * The tunnel's name. If omitted, a unique name is generated from the
   * stack, stage and logical ID. The API cannot rename a tunnel: changing
   * it replaces the tunnel, which gets a new domain and token.
   */
  name?: string;
  /**
   * Change this value to rotate the tunnel's token: the old token stops
   * working, and `tunnelToken` is the new one. Any string does; a date
   * reads well.
   */
  tokenRotation?: string;
}

export interface TunnelAttributes {
  /** The tunnel's id (`tnl_…`). */
  tunnelId: string;
  /** The tunnel's name. */
  name: string;
  /**
   * The tunnel's domain. An MCP server behind the tunnel is reached at a
   * host under it: use that URL as an agent's MCP server URL.
   */
  domain: string;
  /**
   * The token your tunnel client authenticates to Anthropic with. Give it
   * to the client that runs inside your network, as a secret.
   */
  tunnelToken: Redacted.Redacted<string>;
  /** When the tunnel was created, RFC 3339. */
  createdAt: string;
}

/** Props for {@link Tunnel.lookup}: find a tunnel this stack doesn't manage. */
export interface TunnelLookup {
  /** The tunnel's id (`tnl_…`). */
  tunnelId: string;
}

export interface Tunnel extends Resource<
  "Anthropic.Tunnel",
  TunnelProps,
  TunnelAttributes,
  never,
  Providers,
  TunnelLookup
> {}

/**
 * An MCP tunnel: a private path from Anthropic to MCP servers inside your
 * network. A tunnel client you run dials out to Anthropic, so an agent can
 * call an MCP server that has no public address, and nothing listens for
 * inbound connections on your side.
 *
 * Run the client with the tunnel's `tunnelToken`, and upload the CA that
 * signs your MCP servers' certificates as a {@link TunnelCertificate}, so
 * Anthropic can verify the server at the far end.
 *
 * Managing tunnels takes an OAuth access token (`authToken` in the
 * Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`): the API refuses any API
 * key. Destroying the resource archives the tunnel: the API has no delete.
 * @see https://platform.claude.com/docs/en/agents-and-tools/mcp-tunnels/overview
 *
 * ### Creating a Tunnel
 * **Example:** A tunnel to the internal tools network
 * ```typescript
 * const tunnel = yield* Anthropic.Tunnel("Internal", {});
 * ```
 *
 * ### Rotating the token
 * **Example:** Issue a new token and retire the old one
 * ```typescript
 * const tunnel = yield* Anthropic.Tunnel("Internal", { tokenRotation: "2026-06-01" });
 * ```
 *
 * ### Running the tunnel client
 * **Example:** Hand the token to a container that runs the client
 * ```typescript
 * yield* AWS.ECS.Task("TunnelClient", {
 *   image: "ghcr.io/acme/mcp-tunnel-client@sha256:…",
 *   env: { TUNNEL_TOKEN: tunnel.tunnelToken },
 * });
 * ```
 *
 * ### Trusting your MCP servers
 * **Example:** Upload the CA that signs their certificates
 * ```typescript
 * yield* Anthropic.TunnelCertificate("InternalCa", {
 *   tunnel: tunnel.tunnelId,
 *   caCertificatePem: Config.String("INTERNAL_CA_PEM"),
 * });
 * ```
 *
 * @resource
 * @product MCP Tunnel
 */
export const Tunnel = Resource<Tunnel>("Anthropic.Tunnel");

const toAttributes = (
  tunnel: tunnels.BetaTunnel,
  token: Redacted.Redacted<string>,
): TunnelAttributes => ({
  tunnelId: tunnel.id,
  name: tunnel.display_name ?? "",
  domain: tunnel.domain,
  tunnelToken: token,
  createdAt: tunnel.created_at,
});

/** An active tunnel by id; `undefined` when it is missing or archived. */
const observeTunnel = (tunnelId: string) =>
  tunnels.getTunnel({ tunnel_id: tunnelId, anthropicBeta: MCP_TUNNELS_BETA }).pipe(
    Effect.map((tunnel): tunnels.BetaTunnel | undefined =>
      tunnel.archived_at === null ? tunnel : undefined,
    ),
    Effect.catchTag("NotFound", () => Effect.undefined),
    asOAuth,
  );

const findByName = (name: string) =>
  tunnels.listTunnels.items({ anthropicBeta: MCP_TUNNELS_BETA }).pipe(
    Stream.filter((tunnel) => tunnel.display_name === name && tunnel.archived_at === null),
    Stream.runHead,
    Effect.map(Option.getOrUndefined),
    asOAuth,
  );

/** The tunnel's current token. It is revealed on request, never listed. */
const revealToken = (tunnelId: string) =>
  tunnels.revealTunnelToken({ tunnel_id: tunnelId, anthropicBeta: MCP_TUNNELS_BETA }).pipe(
    Effect.map((revealed) =>
      Redacted.isRedacted(revealed.tunnel_token)
        ? revealed.tunnel_token
        : Redacted.make(revealed.tunnel_token),
    ),
    asOAuth,
  );

export const TunnelProvider = () =>
  Provider.effect(
    Tunnel,
    Effect.gen(function* () {
      return {
        stables: ["tunnelId", "name", "domain", "createdAt"],
        diff: Effect.fn(function* ({ id, news, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          // The API has no rename.
          if ((yield* physicalName(id, news.name)) !== output.name) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ tunnelId }) {
          const tunnel = yield* observeTunnel(tunnelId);
          return tunnel === undefined
            ? undefined
            : toAttributes(tunnel, yield* revealToken(tunnel.id));
        }),
        read: Effect.fn(function* ({ id, olds, output }) {
          const name = yield* physicalName(id, olds?.name);
          const tunnel =
            output !== undefined ? yield* observeTunnel(output.tunnelId) : yield* findByName(name);
          if (tunnel === undefined) return undefined;
          const attrs = toAttributes(tunnel, yield* revealToken(tunnel.id));
          // A tunnel has no metadata to stamp: one this stack has no record
          // of creating is somebody else's until adopted.
          return output !== undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, olds, output, session }) {
          const name = yield* physicalName(id, news.name);

          // Observe — the id in state, else the active tunnel of this name.
          let tunnel =
            output !== undefined ? yield* observeTunnel(output.tunnelId) : yield* findByName(name);

          // Ensure — a tunnel has nothing to update: its name is its identity.
          if (tunnel === undefined) {
            yield* session.note(`Creating MCP tunnel ${name}...`);
            tunnel = yield* tunnels
              .createTunnel({ display_name: name, anthropicBeta: MCP_TUNNELS_BETA })
              .pipe(asOAuth);
          }

          // Sync — a changed `tokenRotation` on a tunnel this stack already
          // had is a request for a new token.
          if (
            olds !== undefined &&
            output !== undefined &&
            olds.tokenRotation !== news.tokenRotation
          ) {
            yield* session.note(`Rotating the token of MCP tunnel ${name}...`);
            const rotated = yield* tunnels
              .rotateTunnelToken({ tunnel_id: tunnel.id, anthropicBeta: MCP_TUNNELS_BETA })
              .pipe(asOAuth);
            return toAttributes(
              tunnel,
              Redacted.isRedacted(rotated.tunnel_token)
                ? rotated.tunnel_token
                : Redacted.make(rotated.tunnel_token),
            );
          }
          return toAttributes(tunnel, yield* revealToken(tunnel.id));
        }),
        // The API has no delete: archiving is as far as a tunnel goes.
        delete: Effect.fn(function* ({ output }) {
          const tunnel = yield* observeTunnel(output.tunnelId);
          if (tunnel === undefined) return;
          yield* tunnels
            .archiveTunnel({ tunnel_id: output.tunnelId, anthropicBeta: MCP_TUNNELS_BETA })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        list: Effect.fn(function* () {
          const all = yield* Stream.runCollect(
            tunnels.listTunnels.items({ anthropicBeta: MCP_TUNNELS_BETA }),
          ).pipe(asOAuth);
          const owned = Array.from(all).filter(
            (tunnel) => tunnel.archived_at === null && isGeneratedName(tunnel.display_name),
          );
          return yield* Effect.forEach(owned, (tunnel) =>
            Effect.map(revealToken(tunnel.id), (token) => toAttributes(tunnel, token)),
          );
        }),
      };
    }),
  );
