// Convex Auth, as its documentation sets it up. Its functions are ordinary Convex functions.
import * as Convex from "@alchemy.run/convex/Server";
import type { ComponentApi as AuthApi } from "@convex-dev/auth/_generated/component.js";
import type { ComponentApi as PasswordApi } from "@convex-dev/auth/components/password/_generated/component.js";
import type { ComponentApi as UsernameApi } from "@convex-dev/auth/components/username/_generated/component.js";
import { setupUsernamePassword } from "@convex-dev/auth/methods/username-password/server";
import { setupConvexAuth } from "@convex-dev/auth/server";
import { anyApi } from "convex/server";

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
export const authComponents = [Auth, Password, Username];

const auth = setupConvexAuth({ component: Auth.api });
export const { signOut, refreshSession } = auth;

export const { signUpWithUsernamePassword, signInWithUsernamePassword } = setupUsernamePassword(
  auth,
  { component: Password.api, usernameComponent: Username.api },
).attachUserCallbacks({ createUser: anyApi.users!.create! });

export const authFunctions = [
  Convex.serve("auth:signOut", signOut, here),
  Convex.serve("auth:refreshSession", refreshSession, here),
  Convex.serve("auth:signUp", signUpWithUsernamePassword, here),
  Convex.serve("auth:signIn", signInWithUsernamePassword, here),
] as const;
