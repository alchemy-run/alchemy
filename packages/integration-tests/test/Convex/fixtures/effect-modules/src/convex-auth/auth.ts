// Convex Auth, as its documentation sets it up. Its functions are ordinary Convex functions.
import * as Convex from "@alchemy.run/convex/Server";
import type { ComponentApi as AuthApi } from "@convex-dev/auth/_generated/component.js";
import type { ComponentApi as GitHubApi } from "@convex-dev/auth/components/github/_generated/component.js";
import type { ComponentApi as PasswordApi } from "@convex-dev/auth/components/password/_generated/component.js";
import type { ComponentApi as UsernameApi } from "@convex-dev/auth/components/username/_generated/component.js";
import { setupGithub } from "@convex-dev/auth/methods/github/server";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { CreateUser } from "./users.ts";

const here = { main: import.meta.url };

export const Auth = Convex.Component<AuthApi>("auth", {
  ...here,
  from: "@convex-dev/auth/convex.config",
});
const Password = Convex.Component<PasswordApi>("authPassword", {
  ...here,
  from: "@convex-dev/auth/components/password/convex.config",
});
const Username = Convex.Component<UsernameApi>("authUsername", {
  ...here,
  from: "@convex-dev/auth/components/username/convex.config",
});
const GitHub = Convex.Component<GitHubApi>("authGithub", {
  ...here,
  from: "@convex-dev/auth/components/github/convex.config",
  httpPrefix: "/oauth/github",
  env: { CLIENT_ID: "AUTH_GITHUB_CLIENT_ID", CLIENT_SECRET: "AUTH_GITHUB_CLIENT_SECRET" },
});
export const authComponents = [Auth, Password, Username, GitHub];

const auth = setupConvexAuth({ component: Auth.api });
export const { signOut, refreshSession } = auth;

export const { signUpWithUsernamePassword, signInWithUsernamePassword } = setupUsernamePassword(
  auth,
  { component: Password.api, usernameComponent: Username.api },
).attachUserCallbacks({ createUser: Convex.reference(CreateUser) });

export const { startSignInWithGithub, completeSignInWithGithub } = setupGithub(auth, {
  component: GitHub.api,
  allowedRedirectOrigins: ["http://localhost:5173"],
}).attachUserCallbacks({ createUser: Convex.reference(CreateUser) });

export const authFunctions = [
  Convex.serve("auth:signOut", signOut, here),
  Convex.serve("auth:refreshSession", refreshSession, here),
  Convex.serve("auth:signUp", signUpWithUsernamePassword, here),
  Convex.serve("auth:signIn", signInWithUsernamePassword, here),
  Convex.serve("auth:startGithub", startSignInWithGithub, here),
  Convex.serve("auth:completeGithub", completeSignInWithGithub, here),
] as const;
