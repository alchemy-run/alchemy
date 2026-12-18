import { GcpAuth } from "@alchemy.run/gcp/AuthProvider";
import { Retry as GcpRetry } from "@distilled.cloud/gcp/Retry";
import { CredentialsStoreLive } from "alchemy/Auth/Credentials";
import { ProfileStoreLive } from "alchemy/Auth/Profile";
import * as DeployRetry from "alchemy/DeployRetry";
import * as Provider from "alchemy/Provider";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GoogleWorkspaceAuth } from "./AuthProvider.ts";
import * as Credentials from "./Credentials.ts";
import { Domain, DomainProvider } from "./Domain.ts";
import { Group, GroupProvider } from "./Group.ts";
import { GroupMember, GroupMemberProvider } from "./GroupMember.ts";
import { OrgUnit, OrgUnitProvider } from "./OrgUnit.ts";
import { User, UserProvider } from "./User.ts";

export class Providers extends Provider.ProviderCollection<Providers>()("GoogleWorkspace") {}

export type ProviderRequirements = Layer.Services<ReturnType<typeof providers>>;

/**
 * Google Workspace providers and their delegated credentials. Registers
 * the `GoogleWorkspace` auth provider (and GCP's, whose credentials sign
 * the delegated tokens) so `alchemy profile edit` can configure them.
 */
export const providers = () =>
  Layer.effect(Providers, Provider.collection([Domain, Group, GroupMember, OrgUnit, User])).pipe(
    Layer.provide(
      Layer.mergeAll(
        DomainProvider(),
        GroupProvider(),
        GroupMemberProvider(),
        OrgUnitProvider(),
        UserProvider(),
      ),
    ),
    Layer.provideMerge(Credentials.fromAuthProvider()),
    Layer.provideMerge(Layer.succeed(GcpRetry, DeployRetry.policy)),
    Layer.provideMerge(GoogleWorkspaceAuth),
    Layer.provideMerge(GcpAuth),
    Layer.provideMerge(ProfileStoreLive),
    Layer.provideMerge(CredentialsStoreLive),
    Layer.provideMerge(FetchHttpClient.layer),
    Layer.orDie,
  );
