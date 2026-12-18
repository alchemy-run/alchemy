import { AuthError } from "alchemy/Auth/AuthProvider";
import { getEnv } from "alchemy/Auth/Env";
import { makeStoredAuthProvider, type StoredAuthConfig } from "alchemy/Auth/StoredAuthProvider";
import { reveal } from "alchemy/Util/Redaction";
import * as Effect from "effect/Effect";

export const GOOGLE_WORKSPACE_AUTH_PROVIDER_NAME = "GoogleWorkspace";
export const GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV = "GOOGLE_WORKSPACE_SERVICE_ACCOUNT";
export const GOOGLE_WORKSPACE_SUBJECT_ENV = "GOOGLE_WORKSPACE_SUBJECT";

export type GoogleWorkspaceAuthConfig = StoredAuthConfig;

/**
 * Who Alchemy acts as in Google Workspace. Tokens are minted for
 * `serviceAccount` without a key: the GCP profile's credentials ask IAM
 * Credentials to sign a JWT whose `sub` is `subject`, so the GCP principal
 * needs `roles/iam.serviceAccountTokenCreator` on `serviceAccount`.
 */
export interface GoogleWorkspaceResolvedCredentials {
  /** Service account a Workspace admin allowed through domain-wide delegation. */
  readonly serviceAccount: string;
  /** Workspace administrator the service account acts as. */
  readonly subject: string;
  readonly source: { readonly type: "stored" | "env"; readonly details?: string };
}

const readEnvironment = Effect.gen(function* () {
  const serviceAccount = yield* getEnv(GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV);
  const subject = yield* getEnv(GOOGLE_WORKSPACE_SUBJECT_ENV);
  if (!serviceAccount || !subject) {
    return yield* AuthError.make({
      message: `Google Workspace credentials not found. Set ${GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV} and ${GOOGLE_WORKSPACE_SUBJECT_ENV}.`,
    });
  }
  return {
    serviceAccount: serviceAccount.trim(),
    subject: subject.trim(),
    source: { type: "env" as const, details: `${serviceAccount} as ${subject}` },
  };
});

const googleWorkspaceAuth = makeStoredAuthProvider<GoogleWorkspaceResolvedCredentials>({
  provider: GOOGLE_WORKSPACE_AUTH_PROVIDER_NAME,
  fields: [
    {
      name: "serviceAccount",
      label: "Service account email",
      description:
        "Service account a Workspace admin authorized under Security > API controls > Domain-wide delegation",
    },
    {
      name: "subject",
      label: "Workspace admin to act as",
      description: "Email of a Workspace administrator, e.g. admin@example.com",
    },
  ],
  toResolved: (values, source) => {
    const serviceAccount = (reveal(values.serviceAccount) ?? "").trim();
    const subject = (reveal(values.subject) ?? "").trim();
    return {
      serviceAccount,
      subject,
      source: { type: source, details: `${serviceAccount} as ${subject}` },
    };
  },
  readEnvironment,
  environment: [
    {
      name: GOOGLE_WORKSPACE_SERVICE_ACCOUNT_ENV,
      required: true,
      description: "Service account allowed through domain-wide delegation.",
    },
    {
      name: GOOGLE_WORKSPACE_SUBJECT_ENV,
      required: true,
      description: "Workspace administrator the service account acts as.",
    },
  ],
});

/**
 * Registers the Google Workspace auth provider, so
 * `alchemy profile edit --add GoogleWorkspace` can configure it.
 */
export const GoogleWorkspaceAuth = googleWorkspaceAuth.layer;
