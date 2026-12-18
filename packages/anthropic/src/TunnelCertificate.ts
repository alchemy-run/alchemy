import * as tunnels from "@distilled.cloud/anthropic/unstable/beta_tunnels";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { base64ToBytes, bytesToBase64 } from "alchemy/Util/base64";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { asOAuth } from "./Credentials.ts";
import type { Providers } from "./Providers.ts";
import { MCP_TUNNELS_BETA } from "./Tunnel.ts";

export interface TunnelCertificateProps {
  /** The tunnel's id (`tnl_…`). Changing it replaces the certificate. */
  tunnel: string;
  /**
   * The CA certificate, PEM-encoded, that signs your MCP servers' TLS
   * certificates. A certificate cannot be edited: changing it replaces it.
   */
  caCertificatePem: string;
}

export interface TunnelCertificateAttributes {
  /** The certificate's id. */
  certificateId: string;
  /** The tunnel's id. */
  tunnelId: string;
  /** The certificate's SHA-256 fingerprint. */
  fingerprint: string;
  /** When the certificate expires, RFC 3339, if it does. */
  expiresAt: string | undefined;
}

export interface TunnelCertificate extends Resource<
  "Anthropic.TunnelCertificate",
  TunnelCertificateProps,
  TunnelCertificateAttributes,
  never,
  Providers
> {}

/**
 * A CA certificate a {@link Tunnel} trusts: Anthropic accepts an MCP
 * server behind the tunnel only if a certificate uploaded here signed the
 * server's TLS certificate.
 *
 * To rotate a CA without an outage, add the new certificate as a second
 * resource, move your servers to it, then remove the old one.
 *
 * Managing certificates takes an OAuth access token (`authToken` in the
 * Anthropic profile, or `ANTHROPIC_AUTH_TOKEN`). Destroying the resource
 * archives the certificate: the API has no delete.
 * @see https://platform.claude.com/docs/en/agents-and-tools/mcp-tunnels/overview
 *
 * ### Trusting a CA
 * **Example:** The CA that signs your internal MCP servers
 * ```typescript
 * const tunnel = yield* Anthropic.Tunnel("Internal", {});
 * yield* Anthropic.TunnelCertificate("InternalCa", {
 *   tunnel: tunnel.tunnelId,
 *   caCertificatePem: Config.String("INTERNAL_CA_PEM"),
 * });
 * ```
 *
 * @resource
 * @product MCP Tunnel
 */
export const TunnelCertificate = Resource<TunnelCertificate>("Anthropic.TunnelCertificate");

const toAttributes = (certificate: tunnels.BetaTunnelCertificate): TunnelCertificateAttributes => ({
  certificateId: certificate.id,
  tunnelId: certificate.tunnel_id,
  fingerprint: certificate.fingerprint,
  expiresAt: certificate.expires_at ?? undefined,
});

/** An active certificate by id; `undefined` when it is missing or archived. */
const observeCertificate = (tunnelId: string, certificateId: string) =>
  tunnels
    .getTunnelCertificate({
      tunnel_id: tunnelId,
      certificate_id: certificateId,
      anthropicBeta: MCP_TUNNELS_BETA,
    })
    .pipe(
      Effect.map((certificate): tunnels.BetaTunnelCertificate | undefined =>
        certificate.archived_at === null ? certificate : undefined,
      ),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asOAuth,
    );

/**
 * The tunnel's active certificate with the same SHA-256 fingerprint as this
 * PEM, so an upload whose state write was lost is found instead of repeated.
 * The fingerprint is compared as hex and as base64, without separators.
 */
const findByPem = Effect.fn(function* (tunnelId: string, pem: string) {
  const der = base64ToBytes(pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, ""));
  const hex = yield* sha256(der);
  const bytes = Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  const base64 = bytesToBase64(bytes).replace(/=+$/, "");
  const bare = (fingerprint: string) =>
    fingerprint
      .replace(/^sha-?256[:=]/i, "")
      .replace(/[:\s]/g, "")
      .replace(/=+$/, "");
  return yield* tunnels.listTunnelCertificates
    .items({ tunnel_id: tunnelId, anthropicBeta: MCP_TUNNELS_BETA })
    .pipe(
      Stream.filter((certificate) => {
        const fingerprint = bare(certificate.fingerprint);
        return (
          certificate.archived_at === null &&
          (fingerprint.toLowerCase() === hex || fingerprint === base64)
        );
      }),
      Stream.runHead,
      Effect.map(Option.getOrUndefined),
      Effect.catchTag("NotFound", () => Effect.undefined),
      asOAuth,
    );
});

export const TunnelCertificateProvider = () =>
  Provider.effect(
    TunnelCertificate,
    Effect.gen(function* () {
      return {
        stables: ["certificateId", "tunnelId", "fingerprint"],
        diff: Effect.fn(function* ({ news, olds, output }) {
          if (output === undefined || !isResolved(news)) return undefined;
          if (
            news.tunnel !== output.tunnelId ||
            (olds !== undefined && news.caCertificatePem.trim() !== olds.caCertificatePem.trim())
          ) {
            return { action: "replace" } as const;
          }
        }),
        read: Effect.fn(function* ({ output }) {
          if (output === undefined) return undefined;
          const certificate = yield* observeCertificate(output.tunnelId, output.certificateId);
          return certificate === undefined ? undefined : toAttributes(certificate);
        }),
        reconcile: Effect.fn(function* ({ news, output, session }) {
          // Observe — the id in state, else the tunnel's certificate with this fingerprint.
          const observed =
            output === undefined
              ? yield* findByPem(news.tunnel, news.caCertificatePem)
              : yield* observeCertificate(output.tunnelId, output.certificateId);
          if (observed !== undefined) return toAttributes(observed);

          // Ensure — a certificate has nothing to update.
          yield* session.note(`Uploading a CA certificate to tunnel ${news.tunnel}...`);
          const created = yield* tunnels
            .createTunnelCertificate({
              tunnel_id: news.tunnel,
              ca_certificate_pem: news.caCertificatePem,
              anthropicBeta: MCP_TUNNELS_BETA,
            })
            .pipe(asOAuth);
          return toAttributes(created);
        }),
        // The API has no delete: archiving is as far as a certificate goes.
        delete: Effect.fn(function* ({ output }) {
          const certificate = yield* observeCertificate(output.tunnelId, output.certificateId);
          if (certificate === undefined) return;
          yield* tunnels
            .archiveTunnelCertificate({
              tunnel_id: output.tunnelId,
              certificate_id: output.certificateId,
              anthropicBeta: MCP_TUNNELS_BETA,
            })
            .pipe(
              Effect.catchTag("NotFound", () => Effect.void),
              asOAuth,
            );
        }),
        // A certificate carries no marker of who uploaded it, so nothing is
        // listed: archiving a tunnel takes its certificates with it.
        list: Effect.fn(function* () {
          return yield* Stream.runCollect(Stream.empty).pipe(
            Effect.map((none): TunnelCertificateAttributes[] => Array.from(none)),
          );
        }),
      };
    }),
  );
