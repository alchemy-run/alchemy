import * as Cognito from "@alchemy.run/aws/Cognito";
import * as IAM from "@alchemy.run/aws/IAM";
import * as Lambda from "@alchemy.run/aws/Lambda";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import path from "pathe";

const main = path.resolve(import.meta.dirname, "handler.ts");

const PASSWORD = "Alchemy-Test-Passw0rd!";
const NEW_PASSWORD = "Alchemy-Test-Passw0rd!2";

export class CognitoTestFunction extends Lambda.Function<Lambda.Function>()(
  "CognitoTestFunction",
) {}

export default CognitoTestFunction.make(
  {
    main,
    functionUrl: true,
    timeout: Duration.seconds(30),
  },
  Effect.gen(function* () {
    const pool = yield* Cognito.UserPool("BindingsUserPool", {
      passwordPolicy: {
        minimumLength: 12,
        requireSymbols: false,
      },
      accountRecovery: [{ name: "admin_only", priority: 1 }],
      tags: { Purpose: "cognito-bindings-fixture" },
    });
    const client = yield* Cognito.UserPoolClient("BindingsUserPoolClient", {
      userPoolId: pool.userPoolId,
      explicitAuthFlows: [
        "ALLOW_USER_PASSWORD_AUTH",
        "ALLOW_ADMIN_USER_PASSWORD_AUTH",
        "ALLOW_REFRESH_TOKEN_AUTH",
      ],
    });
    const group = yield* Cognito.Group("BindingsGroup", {
      userPoolId: pool.userPoolId,
      description: "cognito bindings fixture group",
    });

    const identities = yield* Cognito.IdentityPool("BindingsIdentityPool", {
      allowUnauthenticatedIdentities: true,
      allowClassicFlow: true,
      tags: { Purpose: "cognito-bindings-fixture" },
    });
    const guestRole = yield* IAM.Role("BindingsGuestRole", {
      assumeRolePolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: { Federated: "cognito-identity.amazonaws.com" },
            Action: ["sts:AssumeRoleWithWebIdentity"],
            Condition: {
              StringEquals: {
                "cognito-identity.amazonaws.com:aud": identities.identityPoolId,
              },
              "ForAnyValue:StringLike": {
                "cognito-identity.amazonaws.com:amr": "unauthenticated",
              },
            },
          },
        ],
      },
    });
    yield* Cognito.IdentityPoolRoleAttachment("BindingsIdentityRoles", {
      identityPoolId: identities.identityPoolId,
      roles: { unauthenticated: guestRole.roleArn },
    });

    const admin = yield* Cognito.UserPoolAdmin(pool);
    const auth = yield* Cognito.UserPoolAuth(client);
    const identityAuth = yield* Cognito.IdentityPoolAuth(identities);
    const identityAdmin = yield* Cognito.IdentityPoolAdmin(identities);
    // Output → deferred effect; resolved per-request inside the handler.
    const GroupName = yield* group.groupName;
    const UserPoolId = yield* pool.userPoolId;
    const ClientId = yield* client.clientId;

    return {
      fetch: Effect.gen(function* () {
        const request = yield* HttpServerRequest;
        const url = new URL(request.originalUrl);
        const pathname = url.pathname;
        const username = url.searchParams.get("username") ?? "missing-user";

        // Full password auth flow: create → set permanent password →
        // USER_PASSWORD_AUTH → getUser with the access token → delete.
        if (request.method === "POST" && pathname === "/auth-flow") {
          yield* admin
            .adminCreateUser({
              Username: Redacted.make(username),
              MessageAction: "SUPPRESS",
              UserAttributes: [
                { Name: "email", Value: Redacted.make(`${username}@example.com`) },
                { Name: "email_verified", Value: Redacted.make("true") },
              ],
            })
            .pipe(
              // rerun tolerance: an earlier partial run may have left the user
              Effect.catchTag("UsernameExistsException", () => Effect.void),
            );
          yield* admin.adminSetUserPassword({
            Username: Redacted.make(username),
            Password: Redacted.make(PASSWORD),
            Permanent: true,
          });
          const signIn = yield* auth.initiateAuth({
            AuthFlow: "USER_PASSWORD_AUTH",
            AuthParameters: {
              USERNAME: Redacted.make(username),
              PASSWORD: Redacted.make(PASSWORD),
            },
          });
          const accessToken = signIn.AuthenticationResult?.AccessToken?.pipe(Redacted.value);
          const me = accessToken
            ? yield* auth.getUser({ AccessToken: Redacted.make(accessToken) })
            : undefined;
          yield* admin.adminDeleteUser({ Username: Redacted.make(username) });
          return yield* HttpServerResponse.json({
            challengeName: signIn.ChallengeName,
            idToken: signIn.AuthenticationResult?.IdToken?.pipe(Redacted.value),
            accessToken,
            refreshToken: signIn.AuthenticationResult?.RefreshToken?.pipe(Redacted.value),
            tokenType: signIn.AuthenticationResult?.TokenType,
            getUserUsername: me?.Username?.pipe(Redacted.value),
          });
        }

        // Admin user lifecycle: create → get → disable → enable → group
        // membership → list → delete.
        if (request.method === "POST" && pathname === "/user-lifecycle") {
          yield* admin
            .adminCreateUser({
              Username: Redacted.make(username),
              MessageAction: "SUPPRESS",
              UserAttributes: [{ Name: "email", Value: Redacted.make(`${username}@example.com`) }],
            })
            .pipe(Effect.catchTag("UsernameExistsException", () => Effect.void));
          const created = yield* admin.adminGetUser({ Username: Redacted.make(username) });
          yield* admin.adminDisableUser({ Username: Redacted.make(username) });
          const disabled = yield* admin.adminGetUser({ Username: Redacted.make(username) });
          yield* admin.adminEnableUser({ Username: Redacted.make(username) });
          const groupName = yield* GroupName;
          yield* admin.adminAddUserToGroup({
            Username: Redacted.make(username),
            GroupName: groupName,
          });
          const inGroup = yield* admin.listUsersInGroup({
            GroupName: groupName,
          });
          yield* admin.adminRemoveUserFromGroup({
            Username: Redacted.make(username),
            GroupName: groupName,
          });
          const listed = yield* admin.listUsers({
            Filter: `username = "${username}"`,
          });
          yield* admin.adminDeleteUser({ Username: Redacted.make(username) });
          const gone = yield* admin.adminGetUser({ Username: Redacted.make(username) }).pipe(
            Effect.map(() => false),
            Effect.catchTag("UserNotFoundException", () => Effect.succeed(true)),
          );
          return yield* HttpServerResponse.json({
            createdStatus: created.UserStatus,
            disabledEnabled: disabled.Enabled,
            groupMembers: (inGroup.Users ?? []).map((u) => u.Username?.pipe(Redacted.value)),
            listedCount: (listed.Users ?? []).length,
            deleted: gone,
          });
        }

        // Public sign-up (admin-confirmed since we cannot receive the email
        // code) followed by password auth.
        if (request.method === "POST" && pathname === "/sign-up-flow") {
          const signedUp = yield* auth
            .signUp({
              Username: Redacted.make(username),
              Password: Redacted.make(PASSWORD),
              UserAttributes: [{ Name: "email", Value: Redacted.make(`${username}@example.com`) }],
            })
            .pipe(
              Effect.map((r) => ({
                userConfirmed: r.UserConfirmed,
                userSub: r.UserSub,
              })),
              Effect.catchTag("UsernameExistsException", () =>
                Effect.succeed({
                  userConfirmed: false,
                  userSub: "already-exists",
                }),
              ),
            );
          yield* admin.adminConfirmSignUp({ Username: Redacted.make(username) }).pipe(
            // NotAuthorizedException: already CONFIRMED on rerun
            Effect.catchTag("NotAuthorizedException", () => Effect.void),
          );
          const confirmed = yield* admin.adminGetUser({ Username: Redacted.make(username) });
          const signIn = yield* auth.initiateAuth({
            AuthFlow: "USER_PASSWORD_AUTH",
            AuthParameters: {
              USERNAME: Redacted.make(username),
              PASSWORD: Redacted.make(PASSWORD),
            },
          });
          yield* admin.adminDeleteUser({ Username: Redacted.make(username) });
          return yield* HttpServerResponse.json({
            userConfirmed: signedUp.userConfirmed,
            userSub: signedUp.userSub,
            confirmedStatus: confirmed.UserStatus,
            hasIdToken: signIn.AuthenticationResult?.IdToken !== undefined,
          });
        }

        // Self-service flows: change password, update/delete own attributes,
        // refresh-token exchange, self-deletion.
        if (request.method === "POST" && pathname === "/self-service") {
          yield* admin
            .adminCreateUser({
              Username: Redacted.make(username),
              MessageAction: "SUPPRESS",
              UserAttributes: [
                { Name: "email", Value: Redacted.make(`${username}@example.com`) },
                { Name: "email_verified", Value: Redacted.make("true") },
              ],
            })
            .pipe(Effect.catchTag("UsernameExistsException", () => Effect.void));
          yield* admin.adminSetUserPassword({
            Username: Redacted.make(username),
            Password: Redacted.make(PASSWORD),
            Permanent: true,
          });
          const signIn = yield* auth.initiateAuth({
            AuthFlow: "USER_PASSWORD_AUTH",
            AuthParameters: {
              USERNAME: Redacted.make(username),
              PASSWORD: Redacted.make(PASSWORD),
            },
          });
          const firstToken = signIn.AuthenticationResult?.AccessToken?.pipe(Redacted.value)!;
          yield* auth.changePassword({
            AccessToken: Redacted.make(firstToken),
            PreviousPassword: Redacted.make(PASSWORD),
            ProposedPassword: Redacted.make(NEW_PASSWORD),
          });
          const reAuth = yield* auth.initiateAuth({
            AuthFlow: "USER_PASSWORD_AUTH",
            AuthParameters: {
              USERNAME: Redacted.make(username),
              PASSWORD: Redacted.make(NEW_PASSWORD),
            },
          });
          const accessToken = reAuth.AuthenticationResult?.AccessToken?.pipe(Redacted.value)!;
          yield* auth.updateUserAttributes({
            AccessToken: Redacted.make(accessToken),
            UserAttributes: [{ Name: "nickname", Value: Redacted.make("self-service") }],
          });
          const me = yield* auth.getUser({ AccessToken: Redacted.make(accessToken) });
          const nickname = me.UserAttributes?.find((a) => a.Name === "nickname")?.Value?.pipe(
            Redacted.value,
          );
          yield* auth.deleteUserAttributes({
            AccessToken: Redacted.make(accessToken),
            UserAttributeNames: ["nickname"],
          });
          const meAfter = yield* auth.getUser({ AccessToken: Redacted.make(accessToken) });
          const nicknameAfter = meAfter.UserAttributes?.find(
            (a) => a.Name === "nickname",
          )?.Value?.pipe(Redacted.value);
          const refreshed = yield* auth.getTokensFromRefreshToken({
            RefreshToken: reAuth.AuthenticationResult?.RefreshToken!,
          });
          yield* auth.deleteUser({ AccessToken: Redacted.make(accessToken) });
          const gone = yield* admin.adminGetUser({ Username: Redacted.make(username) }).pipe(
            Effect.map(() => false),
            Effect.catchTag("UserNotFoundException", () => Effect.succeed(true)),
          );
          return yield* HttpServerResponse.json({
            changedPasswordAuth: reAuth.AuthenticationResult?.AccessToken !== undefined,
            nickname,
            nicknameAfter: nicknameAfter ?? null,
            refreshedHasAccessToken: refreshed.AuthenticationResult?.AccessToken !== undefined,
            deleted: gone,
          });
        }

        // Extended admin surface: attribute deletion, group listings,
        // device listing.
        if (request.method === "POST" && pathname === "/admin-extended") {
          yield* admin
            .adminCreateUser({
              Username: Redacted.make(username),
              MessageAction: "SUPPRESS",
              UserAttributes: [{ Name: "email", Value: Redacted.make(`${username}@example.com`) }],
            })
            .pipe(Effect.catchTag("UsernameExistsException", () => Effect.void));
          yield* admin.adminUpdateUserAttributes({
            Username: Redacted.make(username),
            UserAttributes: [{ Name: "nickname", Value: Redacted.make("admin-extended") }],
          });
          const withNickname = yield* admin.adminGetUser({
            Username: Redacted.make(username),
          });
          yield* admin.adminDeleteUserAttributes({
            Username: Redacted.make(username),
            UserAttributeNames: ["nickname"],
          });
          const withoutNickname = yield* admin.adminGetUser({
            Username: Redacted.make(username),
          });
          const groupName = yield* GroupName;
          yield* admin.adminAddUserToGroup({
            Username: Redacted.make(username),
            GroupName: groupName,
          });
          const userGroups = yield* admin.adminListGroupsForUser({
            Username: Redacted.make(username),
          });
          const allGroups = yield* admin.listGroups();
          const deviceCount = yield* admin
            .adminListDevices({ Username: Redacted.make(username) })
            .pipe(
              Effect.map((r) => (r.Devices ?? []).length),
              // device tracking is not configured on the fixture pool
              Effect.catchTag("InvalidUserPoolConfigurationException", () => Effect.succeed(-1)),
            );
          yield* admin.adminDeleteUser({ Username: Redacted.make(username) });
          const nicknameOf = (user: typeof withNickname): string | undefined =>
            user.UserAttributes?.find((a) => a.Name === "nickname")?.Value?.pipe(Redacted.value);
          return yield* HttpServerResponse.json({
            nickname: nicknameOf(withNickname),
            nicknameAfter: nicknameOf(withoutNickname) ?? null,
            userGroups: (userGroups.Groups ?? []).map((g) => g.GroupName),
            allGroups: (allGroups.Groups ?? []).map((g) => g.GroupName),
            deviceCount,
          });
        }

        // Identity pool data plane: guest identity → AWS credentials and
        // OIDC token, then identity administration.
        if (request.method === "POST" && pathname === "/identity-flow") {
          const got = yield* identityAuth.getId();
          const identityId = got.IdentityId!;
          const creds = yield* identityAuth.getCredentialsForIdentity({
            IdentityId: identityId,
          });
          const openId = yield* identityAuth.getOpenIdToken({
            IdentityId: identityId,
          });
          const described = yield* identityAdmin.describeIdentity({
            IdentityId: identityId,
          });
          const listed = yield* identityAdmin.listIdentities({
            MaxResults: 60,
          });
          yield* identityAdmin.deleteIdentities({
            IdentityIdsToDelete: [identityId],
          });
          return yield* HttpServerResponse.json({
            identityId,
            hasAccessKeyId: creds.Credentials?.AccessKeyId !== undefined,
            hasSessionToken: creds.Credentials?.SessionToken !== undefined,
            hasOpenIdToken: openId.Token !== undefined,
            describedIdentityId: described.IdentityId,
            listedContains: (listed.Identities ?? []).some(
              (identity) => identity.IdentityId === identityId,
            ),
          });
        }

        if (request.method === "GET" && pathname === "/config") {
          return yield* HttpServerResponse.json({
            ok: true,
            userPoolId: yield* UserPoolId,
            clientId: yield* ClientId,
          });
        }

        return yield* HttpServerResponse.json(
          { error: "Not found", method: request.method, pathname },
          { status: 404 },
        );
      }).pipe(
        // Surface typed operation failures in the 500 body so the test's
        // retry logging shows the real cause instead of a generic message.
        Effect.catch((error) => HttpServerResponse.json({ error: String(error) }, { status: 500 })),
        Effect.orDie,
      ),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cognito.UserPoolAdminHttp,
        Cognito.UserPoolAuthHttp,
        Cognito.IdentityPoolAuthHttp,
        Cognito.IdentityPoolAdminHttp,
      ),
    ),
  ),
);
