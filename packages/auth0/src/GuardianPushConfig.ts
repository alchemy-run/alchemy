import * as auth0 from "@distilled.cloud/auth0";
import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { sha256 } from "alchemy/Util/sha256";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { planWrite, restoreAll } from "./internal/Settings.ts";
import type { Providers } from "./Providers.ts";

/**
 * Who delivers MFA push notifications: Auth0's Guardian app (`guardian`),
 * your own app through Amazon SNS (`sns`), or your own app directly through
 * APNs and FCM (`direct`).
 */
export type GuardianPushProviderName = "guardian" | "sns" | "direct";

export interface GuardianPushConfigProps {
  /**
   * Who delivers push notifications. `sns` uses the `sns` block; `direct`
   * uses the `apns` and `fcm`/`fcmv1` blocks (in this stack or set before).
   */
  provider?: GuardianPushProviderName;
  /** Apple Push Notification service credentials, for `direct`. */
  apns?: {
    /** The iOS app's bundle identifier. */
    bundleId: string;
    /**
     * The Apple Push Services certificate and key, as a base64-encoded
     * PKCS #12 (`.p12`) without a password. Auth0 never returns it, so
     * Alchemy detects a change against a hash of what it last sent.
     */
    p12: string | Redacted.Redacted<string>;
    /** Whether to use the APNs sandbox (development) environment. */
    sandbox: boolean;
  };
  /** Amazon SNS credentials and platform applications, for `sns`. */
  sns?: {
    /** The AWS access key ID Auth0 publishes with. */
    awsAccessKeyId: string;
    /** The AWS secret access key. Auth0 never returns it. */
    awsSecretAccessKey: string | Redacted.Redacted<string>;
    /** The AWS region of the platform applications. */
    awsRegion: string;
    /** The ARN of the SNS platform application for APNs (iOS). */
    snsApnsPlatformApplicationArn?: string;
    /** The ARN of the SNS platform application for FCM (Android). */
    snsGcmPlatformApplicationArn?: string;
  };
  /**
   * Firebase Cloud Messaging legacy server key, for `direct`. Auth0 has no
   * way to read FCM settings back, so a change is detected against a hash
   * of what Alchemy last sent, and destroying the stack clears the key.
   */
  fcm?: {
    /** The FCM server key. */
    serverKey: string | Redacted.Redacted<string>;
  };
  /**
   * Firebase Cloud Messaging HTTP v1 credentials, for `direct`. Auth0
   * checks them with Google and refuses unusable ones
   * (`GuardianFcmCredentialsInvalid`). Write-only like `fcm`.
   */
  fcmv1?: {
    /** The Firebase service account key, as its JSON text. */
    serverCredentials: string | Redacted.Redacted<string>;
  };
}

export interface GuardianPushConfigAttributes {
  /** Who delivers push notifications. */
  provider: string | undefined;
  /** The APNs settings Auth0 returns (never the certificate). */
  apns: { bundleId: string | undefined; sandbox: boolean | undefined } | undefined;
  /** The SNS settings Auth0 returns (never the secret access key). */
  sns:
    | {
        awsAccessKeyId: string | undefined;
        awsRegion: string | undefined;
        snsApnsPlatformApplicationArn: string | undefined;
        snsGcmPlatformApplicationArn: string | undefined;
      }
    | undefined;
  /**
   * SHA-256 of the credentials Alchemy last sent. Auth0 never returns
   * them, so a change is detected against this hash; the credentials
   * themselves are never stored.
   */
  secretsHash: string | undefined;
  /**
   * The value each managed setting had before this stack first set it,
   * keyed by Management API name (a credential block without its secret).
   * `delete` writes these back.
   */
  captured: Record<string, unknown>;
}

export type GuardianPushConfig = Resource<
  "Auth0.GuardianPushConfig",
  GuardianPushConfigProps,
  GuardianPushConfigAttributes,
  never,
  Providers
>;

/**
 * The push notification settings of the `push-notification` MFA factor:
 * whether Auth0's Guardian app or your own app receives the push, and the
 * APNs, Amazon SNS and Firebase credentials your own app needs. Enable the
 * factor with {@link GuardianFactor}.
 *
 * The settings always exist, so the resource never creates or deletes
 * them. On the first deploy it records the provider and the readable part
 * of each credential block it sets, and destroying the stack writes them
 * back. Auth0 never returns a credential, so an APNs or SNS block is
 * written back only when it was empty before (it is cleared); one that
 * held other credentials keeps the ones this stack set. FCM settings can't
 * be read at all, so destroying the stack clears the FCM blocks it set.
 * `alchemy nuke` never resets the settings.
 *
 * @see https://auth0.com/docs/secure/multi-factor-authentication/multi-factor-authentication-factors/configure-push-notifications-for-mfa
 *
 * ### Choosing who delivers pushes
 * **Example:** Auth0's Guardian app
 * ```typescript
 * yield* Auth0.GuardianFactor("Push", { name: "push-notification", enabled: true });
 * yield* Auth0.GuardianPushConfig("Push", { provider: "guardian" });
 * ```
 *
 * ### Using your own app
 * **Example:** Direct APNs and FCM delivery
 * ```typescript
 * yield* Auth0.GuardianPushConfig("Push", {
 *   provider: "direct",
 *   apns: {
 *     bundleId: "com.example.app",
 *     p12: yield* Config.Redacted("APNS_P12_BASE64"),
 *     sandbox: false,
 *   },
 *   fcmv1: { serverCredentials: yield* Config.Redacted("FCM_SERVICE_ACCOUNT_JSON") },
 * });
 * ```
 *
 * **Example:** Delivery through Amazon SNS
 * ```typescript
 * yield* Auth0.GuardianPushConfig("Push", {
 *   provider: "sns",
 *   sns: {
 *     awsAccessKeyId: "AKIA...",
 *     awsSecretAccessKey: yield* Config.Redacted("SNS_SECRET_ACCESS_KEY"),
 *     awsRegion: "us-east-1",
 *     snsApnsPlatformApplicationArn: "arn:aws:sns:us-east-1:123456789012:app/APNS/my-app",
 *     snsGcmPlatformApplicationArn: "arn:aws:sns:us-east-1:123456789012:app/GCM/my-app",
 *   },
 * });
 * ```
 *
 * @resource
 * @product Multi-factor Authentication
 */
export const GuardianPushConfig = Resource<GuardianPushConfig>("Auth0.GuardianPushConfig");

type Secret = string | Redacted.Redacted<string>;

/** The credential blocks, by Management API name. */
const BLOCKS = ["apns", "sns", "fcm", "fcmv1"] as const;
type Block = (typeof BLOCKS)[number];

/** The blocks `GET` can show part of; FCM has no `GET`. */
const READABLE = ["apns", "sns"] as const;
type ReadableBlock = (typeof READABLE)[number];

/** The fields of a block that hold a secret. */
const SECRET_FIELDS: Record<Block, ReadonlyArray<string>> = {
  apns: ["p12"],
  sns: ["aws_secret_access_key"],
  fcm: ["server_key"],
  fcmv1: ["server_credentials"],
};

/** The public fields `GET` shows of each readable block. */
const PUBLIC_FIELDS: Record<ReadableBlock, ReadonlyArray<string>> = {
  apns: ["bundle_id", "sandbox"],
  sns: [
    "aws_access_key_id",
    "aws_region",
    "sns_apns_platform_application_arn",
    "sns_gcm_platform_application_arn",
  ],
};

/** The field whose value says a readable block holds credentials. */
const KEY_FIELD: Record<ReadableBlock, string> = {
  apns: "bundle_id",
  sns: "aws_access_key_id",
};

const isReadable = (block: Block): block is ReadableBlock =>
  (READABLE as ReadonlyArray<string>).includes(block);

const plainValue = (value: Secret) => (Redacted.isRedacted(value) ? Redacted.value(value) : value);

const withoutUndefined = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/** The credential blocks the props set, in Management API shape (secrets included). */
const credentialBlocks = (
  props: GuardianPushConfigProps,
): Partial<Record<Block, Record<string, unknown>>> =>
  withoutUndefined({
    apns: props.apns && {
      bundle_id: props.apns.bundleId,
      p12: props.apns.p12,
      sandbox: props.apns.sandbox,
    },
    sns:
      props.sns &&
      withoutUndefined({
        aws_access_key_id: props.sns.awsAccessKeyId,
        aws_secret_access_key: props.sns.awsSecretAccessKey,
        aws_region: props.sns.awsRegion,
        sns_apns_platform_application_arn: props.sns.snsApnsPlatformApplicationArn,
        sns_gcm_platform_application_arn: props.sns.snsGcmPlatformApplicationArn,
      }),
    fcm: props.fcm && { server_key: props.fcm.serverKey },
    fcmv1: props.fcmv1 && { server_credentials: props.fcmv1.serverCredentials },
  }) as Partial<Record<Block, Record<string, unknown>>>;

/** A readable block's public part: what `GET` can show. */
const publicPart = (block: ReadableBlock, values: Record<string, unknown> | undefined) =>
  Object.fromEntries(
    PUBLIC_FIELDS[block].map((field) => [field, values?.[field] ?? null] as const),
  );

/** A hash of the credentials the props set. */
const hashSecrets = (blocks: Partial<Record<Block, Record<string, unknown>>>) =>
  sha256(
    JSON.stringify([
      "alchemy:auth0-guardian-push-secrets",
      BLOCKS.flatMap((block) => {
        const values = blocks[block];
        if (values === undefined) return [];
        return [[block, SECRET_FIELDS[block].map((field) => plainValue(values[field] as Secret))]];
      }),
    ]),
  );

/** The block that clears a credential block. */
const CLEARED: Record<Block, Record<string, unknown>> = {
  apns: { bundle_id: null, p12: null },
  sns: {
    aws_access_key_id: null,
    aws_secret_access_key: null,
    aws_region: null,
    sns_apns_platform_application_arn: null,
    sns_gcm_platform_application_arn: null,
  },
  fcm: { server_key: null },
  fcmv1: { server_credentials: null },
};

/**
 * The block that writes a captured block back, or `undefined` to leave it:
 * a readable block that was empty is cleared (APNs keeps its captured
 * `sandbox`); one that held credentials can't be restored (they were never
 * returned). FCM blocks can't be read, so they are always cleared.
 */
const restoreBlock = (block: Block, captured: unknown): Record<string, unknown> | undefined => {
  if (!isReadable(block)) return CLEARED[block];
  const values = (captured ?? {}) as Record<string, unknown>;
  const key = values[KEY_FIELD[block]];
  if (typeof key === "string" && key !== "") return undefined;
  return block === "apns" ? { ...CLEARED.apns, sandbox: values.sandbox ?? false } : CLEARED[block];
};

const observe = Effect.all([auth0.getPnProviders({}), auth0.getApns({}), auth0.getSns({})]).pipe(
  Effect.map(([selected, apns, sns]): Record<string, unknown> => ({
    provider: selected.provider,
    apns,
    sns,
  })),
);

/** Writes one credential block (`PUT` replaces it whole). */
const writeBlock = Effect.fn(function* (block: Block, values: Record<string, unknown>) {
  switch (block) {
    case "apns":
      yield* auth0.putApns(values as unknown as auth0.PutApnsRequest);
      return;
    case "sns":
      yield* auth0.putSns(values as unknown as auth0.PutSnsRequest);
      return;
    case "fcm":
      yield* auth0.putFcm(values as unknown as auth0.PutFcmRequest);
      return;
    case "fcmv1":
      yield* auth0.putFcmv1(values as unknown as auth0.PutFcmv1Request);
      return;
  }
});

const writeProvider = (body: Record<string, unknown>) =>
  auth0.putPnProviders({ provider: body.provider as GuardianPushProviderName }).pipe(Effect.asVoid);

const pick = (record: Record<string, unknown> | undefined, keep: (key: string) => boolean) =>
  Object.fromEntries(Object.entries(record ?? {}).filter(([key]) => keep(key)));

const isBlock = (key: string): key is Block => (BLOCKS as ReadonlyArray<string>).includes(key);

const toAttrs = (
  observed: Record<string, unknown>,
  captured: Record<string, unknown>,
  secretsHash: string | undefined,
): GuardianPushConfigAttributes => {
  const apns = observed.apns as auth0.GetGuardianFactorsProviderApnsResponseContent | undefined;
  const sns = observed.sns as auth0.GetGuardianFactorsProviderSnsResponseContent | undefined;
  return {
    provider: observed.provider as string | undefined,
    apns: apns && { bundleId: apns.bundle_id ?? undefined, sandbox: apns.sandbox },
    sns: sns && {
      awsAccessKeyId: sns.aws_access_key_id ?? undefined,
      awsRegion: sns.aws_region ?? undefined,
      snsApnsPlatformApplicationArn: sns.sns_apns_platform_application_arn ?? undefined,
      snsGcmPlatformApplicationArn: sns.sns_gcm_platform_application_arn ?? undefined,
    },
    secretsHash,
    captured,
  };
};

/** What a first reconcile captures for the props: the provider and each block's readable part. */
const captureOf = (
  props: GuardianPushConfigProps | undefined,
  observed: Record<string, unknown>,
): Record<string, unknown> => {
  if (props === undefined) return {};
  const captured: Record<string, unknown> = {};
  for (const block of BLOCKS) {
    if (credentialBlocks(props)[block] === undefined) continue;
    captured[block] = isReadable(block)
      ? publicPart(block, observed[block] as Record<string, unknown>)
      : null;
  }
  if (props.provider !== undefined) captured.provider = observed.provider ?? null;
  return captured;
};

/**
 * Writes back every block captured that `keep` no longer sets, and returns
 * what it wrote. Guardian reads can lag a write by seconds, so nothing is
 * skipped on what a read shows.
 */
const restoreBlocks = Effect.fn(function* (
  captured: Record<string, unknown>,
  keep: Partial<Record<Block, unknown>>,
) {
  const written: Partial<Record<Block, Record<string, unknown>>> = {};
  for (const block of BLOCKS) {
    if (!(block in captured) || keep[block] !== undefined) continue;
    const restored = restoreBlock(block, captured[block]);
    if (restored === undefined) continue;
    yield* writeBlock(block, restored);
    written[block] = restored;
  }
  return written;
});

/** The observed settings with the blocks and provider just written over them. */
const afterWrites = (
  observed: Record<string, unknown>,
  written: Partial<Record<Block, Record<string, unknown>>>,
  provider: unknown,
): Record<string, unknown> => {
  const current = { ...observed };
  for (const block of READABLE) {
    const values = written[block];
    if (values !== undefined) {
      current[block] = { ...(observed[block] as object), ...publicPart(block, values) };
    }
  }
  if (provider !== undefined) current.provider = provider;
  return current;
};

export const GuardianPushConfigProvider = () =>
  Provider.succeed(GuardianPushConfig, {
    // The settings always exist: nuke never resets them.
    nuke: { singleton: true },

    diff: Effect.fn(function* ({ news }) {
      if (!isResolved(news)) return undefined;
      // Every setting updates in place.
      return undefined;
    }),

    read: Effect.fn(function* ({ olds, output }) {
      const observed = yield* observe;
      // A singleton always exists and has no owner to check. Without state
      // (a first deploy, or one that failed before saving), capture now,
      // before reconcile writes anything.
      return toAttrs(observed, output?.captured ?? captureOf(olds, observed), output?.secretsHash);
    }),

    // Singletons are never listed: nuke never resets them.
    list: () => Effect.succeed([]),

    reconcile: Effect.fn(function* ({ news, output }) {
      const observed = yield* observe;
      const previous = output?.captured ?? {};
      const blocks = credentialBlocks(news);
      const secretsHash = yield* hashSecrets(blocks);
      const captured: Record<string, unknown> = {};
      const written: Partial<Record<Block, Record<string, unknown>>> = {};

      // Credential blocks first (Auth0 checks APNs and FCM v1 credentials,
      // so a refusal leaves the provider untouched). Each block the props
      // set is captured the first time and written: Guardian reads can lag
      // a write by seconds, so a read never decides to skip one, and
      // reconcile runs only when the props changed.
      for (const block of BLOCKS) {
        const values = blocks[block];
        if (values === undefined) continue;
        captured[block] = block in previous ? previous[block] : captureOf(news, observed)[block];
        yield* writeBlock(block, values);
        written[block] = values;
      }
      // Blocks the props no longer set are written back.
      Object.assign(written, yield* restoreBlocks(previous, blocks));

      // The provider: capture, release, write.
      const plan = planWrite(
        news.provider === undefined ? {} : { provider: news.provider },
        observed,
        pick(previous, (key) => !isBlock(key)),
      );
      Object.assign(captured, plan.captured);
      if (plan.body !== undefined) yield* writeProvider(plan.body);

      return toAttrs(
        afterWrites(observed, written, plan.body?.provider),
        captured,
        Object.keys(blocks).length > 0 ? secretsHash : undefined,
      );
    }),

    delete: Effect.fn(function* ({ output }) {
      const captured = output.captured ?? {};
      yield* restoreBlocks(captured, {});
      const body = restoreAll(pick(captured, (key) => !isBlock(key)));
      if (body !== undefined) yield* writeProvider(body);
    }),
  });
