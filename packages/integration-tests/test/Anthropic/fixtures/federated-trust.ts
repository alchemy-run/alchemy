import * as Anthropic from "@alchemy.run/anthropic";
import { CloudflareEnvironment } from "@alchemy.run/cloudflare/CloudflareEnvironment";
import * as organizations from "@distilled.cloud/anthropic/organizations";
import { adopt } from "alchemy/AdoptPolicy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { StandingWorkspace } from "./standing.ts";

/**
 * The audience the suite's Workers ask their identity tokens for. No other
 * Worker in the account asks for it, so the standing rule matches only them.
 */
export const FEDERATION_TEST_AUDIENCE = "alchemy-test-federation";

/** The organization the deploying Admin API key belongs to. Read at deploy only. */
export const organizationId = Output.fromEffect(
  organizations.getCurrentOrganization({}).pipe(
    Anthropic.asAdmin,
    Effect.map((organization) => organization.id),
    Effect.orDie,
  ),
);

/** Cloudflare signs every Worker's identity token as the account's own issuer. */
const workersIssuerUrl = Output.fromEffect(
  Effect.gen(function* () {
    const { accountId } = yield* yield* CloudflareEnvironment;
    return `https://oidc.cloudflare.com/accounts/${accountId}`;
  }),
);

/**
 * The trust a keyless Worker signs in through. An issuer, a service account
 * and a rule can be archived but never deleted, so the suite owns one
 * standing set that every run adopts and retains. The rule accepts any
 * Worker of the testing account that asks for the suite's own audience.
 */
export const WorkerTrust = Effect.gen(function* () {
  const workspace = yield* StandingWorkspace;
  const account = yield* Anthropic.ServiceAccount("Deployer", {
    name: "alchemy-test-deployer",
    description: "alchemy test",
  }).pipe(adopt(true), RemovalPolicy.retain());
  yield* Anthropic.ServiceAccountWorkspaceMember("DeployerInStanding", {
    workspace: workspace.workspaceId,
    serviceAccount: account.serviceAccountId,
    role: "workspace_developer",
  });
  const issuer = yield* Anthropic.FederationIssuer("CloudflareWorkers", {
    name: "alchemy-test-cloudflare-workers",
    issuerUrl: workersIssuerUrl,
  }).pipe(adopt(true), RemovalPolicy.retain());
  return yield* Anthropic.FederationRule("TestWorkers", {
    name: "alchemy-test-workers",
    issuer: issuer.federationIssuerId,
    serviceAccount: account.serviceAccountId,
    match: { audience: FEDERATION_TEST_AUDIENCE, subjectPrefix: "worker:*" },
    oauthScope: "workspace:developer",
    workspaces: [workspace.workspaceId],
  }).pipe(adopt(true), RemovalPolicy.retain());
});
