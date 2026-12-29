import * as GCP from "@alchemy.run/gcp";
import { certificateBody, encodePublicKeyData } from "@alchemy.run/gcp/IAM/internal";
import { describe, expect, it } from "@alchemy.run/test";
import * as Test from "@alchemy.run/test/Alchemy";
import * as iam from "@distilled.cloud/gcp/iam_v1";
import { adopt } from "alchemy/AdoptPolicy";
import * as Effect from "effect/Effect";
import { MinimumLogLevel } from "effect/References";
import * as Schedule from "effect/Schedule";

const { test } = Test.make({ providers: GCP.providers() });

const logLevel = Effect.provideService(MinimumLogLevel, process.env.DEBUG ? "Debug" : "Info");

// Self-signed RSA-2048 X.509 v3 fixtures generated once with openssl (not at test time).
//
//   openssl req -x509 -newkey rsa:2048 -nodes -keyout /dev/null -out a.crt \
//     -days 3650 -subj "/CN=alchemy-sa-key-a.test"
const CERT_A = `-----BEGIN CERTIFICATE-----
MIIDADCCAeigAwIBAgIUW5wess2L09PHstUqIAosaaETTKEwDQYJKoZIhvcNAQEL
BQAwIDEeMBwGA1UEAwwVYWxjaGVteS1zYS1rZXktYS50ZXN0MB4XDTI2MTIxMTEx
MzI1MloXDTM2MTIwODExMzI1MlowIDEeMBwGA1UEAwwVYWxjaGVteS1zYS1rZXkt
YS50ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxfzspKOIz0KW
FRZmC6HrSVyQsPp7zm8pzGkFFD+RuQKsYw80QrJAv5B1CD8+cIjEhAnqC22d7aKF
wAXtV2REUYs4D8rIYml8k00okt0gYmwHeAH4Qmhr0XeSSJWyUz1jnRWaGe4Y/1fw
3EcGc9bMocKPArS+NsqgmgTqgnWm2O5EnQtE1uPY10vD2EFzwT1AK+XPfB7bMBxt
r9nQYvKx5v+qHuCkD/lld9zzkYT+VuYabWDh44uUAFvo3s77m8XcnVfzHE8cb+qT
XtT2FSO9bvleLCPHwLKW+rZZJdouEUUGzUKjd67mJLi9eBo8Evx7l5bUZiSEaaZN
rYmNXiT8qwIDAQABozIwMDAdBgNVHQ4EFgQUaYQd17kPghUE/i54HTj/cIkhwP8w
DwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAjK10SGi88PilJic+
DDeunWHnlDkKYyWhlsIOZ+rQWurY6HZIg2bXmMbNnWQe58q2/l9QZhO4v05XtQ3z
tNHS08sPfLGSmGdTq4qt+WXc8Oi3NRRJWUEybVXYDCMOTJhd/07wuHx2sdrbp13m
G2GjnYaVLknJ6u45YNBEj3amGLrbw7f8VXksUU3lzKBv8+vsOQeoqbXjVduL2N70
z8jeLST7H/YgR9upNy6KZXXsYkJ/1CDPZk4HK+HISVhA8rMA+qYltUbzPMgdeNpZ
CQMjhthUnofM3nfRjSEBxQARuyQSleNNIqzirZUsLiQi68zAH7ZGFwrL1mgb30oT
+TEFow==
-----END CERTIFICATE-----`;

const CERT_B = `-----BEGIN CERTIFICATE-----
MIIDADCCAeigAwIBAgIUSpN5p/hgVFgq1tweyvCzkhPK2HwwDQYJKoZIhvcNAQEL
BQAwIDEeMBwGA1UEAwwVYWxjaGVteS1zYS1rZXktYi50ZXN0MB4XDTI2MTIxMTEx
MzI1MloXDTM2MTIwODExMzI1MlowIDEeMBwGA1UEAwwVYWxjaGVteS1zYS1rZXkt
Yi50ZXN0MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAonmjkj850jyE
3q1m+3SYegl1gx3fyZ9idnkTBgLzH1X2NFK1cnIwNAE3iIvcZNu4DpF6qc+ALQ5b
ChlOsj05P8g2wJ4hT2LI+YjxEsHRMt/BTN2wD3HXWF+NcmYIqB3z2ltFkYgyBAFF
FF2T2s+trauU0Y2hmywER16geSmn864fLit/IP1VbN8jbDB2ZrRGPVGAbd/RXbRf
Do0pQigK3nMYZXeGLCOYgkkfwf6oGZFi0YvLeTdgHRRU2OoQh5nm6DeRbpB8mbKi
Oy6zeXCxD3bVwCKU3XLR3HQn+wjyd5vMd59zMi2v10e96vSJJ/NylxBGV1TZc1zi
uawnori73QIDAQABozIwMDAdBgNVHQ4EFgQUg2Uv/wPsoSN0K2IxBHMrRNyiWycw
DwYDVR0TAQH/BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEASFHkcg+dmI0giCb1
Z7pCjTLtUn40fuR7yQ0BwxKZMVaNmkO+Yl6XlcxzLFEtmbbnspaECdEnnGFmzhCy
i9GeHj6iqNMO67229mi/ff6U4dFTMYwUa8rz7NRte6wmnDrn+PTs/txbTf3ieTBI
i23zI64bBLylbYuF/7bS6vUqRhXpoLhudLqjJcJhbTZr6m3yrCxsLvLFUuJTe5Xs
TyqPeFURsr/IaW1IuucresjgchQPOeFAsVA0LyiBke8uZ34BpMhiV6/aogmiedpU
m7R2tRSjsrS17aGoDj8fqFsmBLy6MrSRqB20kexpBK2qxgIegz+8W35xqqX/4X3M
UE+YoQ==
-----END CERTIFICATE-----`;

describe("encodePublicKeyData", { tags: ["unit", "provider:gcp", "provider:gcp:iam"] }, () => {
  it.effect("base64-encodes PEM input and trims surrounding whitespace", () =>
    Effect.gen(function* () {
      const expected = yield* Effect.sync(() =>
        Buffer.from(CERT_A.trim(), "utf8").toString("base64"),
      );
      expect(yield* encodePublicKeyData(CERT_A)).toEqual(expected);
      expect(yield* encodePublicKeyData(`\n  ${CERT_A}\n\n`)).toEqual(expected);
    }),
  );

  it.effect("passes already base64-encoded input through trimmed and matches PEM form", () =>
    Effect.gen(function* () {
      const base64 = yield* Effect.sync(() =>
        Buffer.from(CERT_A.trim(), "utf8").toString("base64"),
      );
      expect(yield* encodePublicKeyData(`  ${base64}\n`)).toEqual(base64);
      expect(yield* encodePublicKeyData(base64)).toEqual(yield* encodePublicKeyData(CERT_A));
    }),
  );
});

describe("certificateBody", { tags: ["unit", "provider:gcp", "provider:gcp:iam"] }, () => {
  it.effect("matches a certificate however it is encoded or wrapped", () =>
    Effect.gen(function* () {
      const body = yield* certificateBody(CERT_A);
      // The same certificate as base64 of a 76-column PEM with CRLF endings.
      const rewrapped = yield* Effect.sync(() => {
        const body64 = CERT_A.split("\n").slice(1, -1).join("");
        const pem = [
          "-----BEGIN CERTIFICATE-----",
          ...body64.match(/.{1,76}/g)!,
          "-----END CERTIFICATE-----",
          "",
        ];
        return Buffer.from(pem.join("\r\n"), "utf8").toString("base64");
      });
      expect(yield* certificateBody(rewrapped)).toEqual(body);
      expect(yield* certificateBody(yield* encodePublicKeyData(CERT_A))).toEqual(body);
      expect(yield* certificateBody(CERT_B)).not.toEqual(body);
    }),
  );
});

// New keys read inconsistently for a few seconds after create — as 404, or
// as a 403 "Permission iam.serviceAccountKeys.get is required".
const getKey = (name: string) =>
  iam.getProjectsServiceAccountsKeys({ name }).pipe(
    Effect.retry({
      while: (error) => error._tag === "NotFound" || error._tag === "Forbidden",
      schedule: Schedule.exponential("500 millis"),
      times: 8,
    }),
  );

// Once the owning account is deleted too, reading its key is a 403, not a 404.
const waitUntilGone = (name: string, options?: { accountDeleted?: boolean }) =>
  iam.getProjectsServiceAccountsKeys({ name }).pipe(
    Effect.as("found" as const),
    Effect.catchTag("NotFound", () => Effect.succeed("gone" as const)),
    Effect.catchTag("Forbidden", (error) =>
      options?.accountDeleted ? Effect.succeed("gone" as const) : Effect.fail(error),
    ),
    Effect.repeat({
      schedule: Schedule.spaced("1 second"),
      until: (status) => status === "gone",
      times: 15,
    }),
  );

const signerKey = Effect.fn(function* (publicKeyData: string) {
  const account = yield* GCP.IAM.ServiceAccount("Signer", {});
  const key = yield* GCP.IAM.ServiceAccountPublicKey("SignerKey", {
    serviceAccount: account.email,
    publicKeyData,
  });
  return { account: account.email, key };
});

test.provider(
  "upload, keep, rotate, and delete a public key",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(signerKey(CERT_A));
      expect(created.key.serviceAccount).toEqual(created.account);
      expect(created.key.name).toMatch(
        new RegExp(`^projects/[^/]+/serviceAccounts/${created.account}/keys/${created.key.keyId}$`),
      );
      expect(created.key.validAfterTime).toEqual(expect.any(String));
      expect(created.key.validBeforeTime).toEqual(expect.any(String));
      expect(created.key).not.toHaveProperty("privateKey");
      const fetched = yield* getKey(created.key.name);
      expect(fetched.keyOrigin).toEqual("USER_PROVIDED");
      expect(fetched.keyType).toEqual("USER_MANAGED");

      // The same certificate, base64-encoded instead of PEM, is no change.
      const certABase64 = yield* Effect.sync(() =>
        Buffer.from(CERT_A.trim(), "utf8").toString("base64"),
      );
      expect((yield* stack.plan(signerKey(certABase64))).resources.SignerKey?.action).toEqual(
        "noop",
      );
      const kept = yield* stack.deploy(signerKey(certABase64));
      expect(kept.key.name).toEqual(created.key.name);

      // A new certificate replaces the key: upload the new one, delete the old.
      expect((yield* stack.plan(signerKey(CERT_B))).resources.SignerKey?.action).toEqual("replace");
      const rotated = yield* stack.deploy(signerKey(CERT_B));
      expect(rotated.key.name).not.toEqual(created.key.name);
      expect(rotated.key.keyId).not.toEqual(created.key.keyId);
      expect((yield* getKey(rotated.key.name)).keyOrigin).toEqual("USER_PROVIDED");
      expect(yield* waitUntilGone(created.key.name)).toEqual("gone");

      yield* stack.destroy();
      expect(yield* waitUntilGone(rotated.key.name, { accountDeleted: true })).toEqual("gone");
    }).pipe(logLevel),
  // Four deploys of IAM writes; under a shared project's write quota a
  // single key delete has taken ~55s of throttled retries.
  { timeout: 300_000, tags: ["provider:gcp", "provider:gcp:iam", "live"] },
);

test.provider(
  "takes over a key with the same certificate only with adopt",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      // Upload the certificate outside Alchemy, to an account the stack owns.
      const account = yield* stack.deploy(
        Effect.gen(function* () {
          return (yield* GCP.IAM.ServiceAccount("Signer", {})).email;
        }),
      );
      const foreign = yield* iam
        .uploadProjectsServiceAccountsKeys({
          name: `projects/-/serviceAccounts/${account}`,
          publicKeyData: yield* encodePublicKeyData(CERT_A),
        })
        .pipe(
          Effect.retry({
            while: (error) => error._tag === "NotFound",
            schedule: Schedule.exponential("500 millis"),
            times: 8,
          }),
        );
      const foreignName = foreign.name!;
      yield* getKey(foreignName);

      const refused = yield* stack.deploy(signerKey(CERT_A)).pipe(Effect.flip);
      expect(refused._tag).toEqual("OwnedBySomeoneElse");

      const adopted = yield* stack.deploy(signerKey(CERT_A).pipe(adopt(true)));
      expect(adopted.key.name).toEqual(foreignName);

      yield* stack.destroy();
      expect(yield* waitUntilGone(foreignName, { accountDeleted: true })).toEqual("gone");
    }).pipe(logLevel),
  { timeout: 180_000, tags: ["provider:gcp", "provider:gcp:iam", "live"] },
);

test.provider(
  "destroys a key whose account was deleted out of band",
  (stack) =>
    Effect.gen(function* () {
      yield* stack.destroy();

      const created = yield* stack.deploy(signerKey(CERT_A));
      const accountName = created.key.name.replace(/\/keys\/[^/]+$/, "");
      // Deleting the account takes its keys with it; deleting the key
      // afterwards is a 403, which destroy must treat as gone.
      yield* iam.deleteProjectsServiceAccounts({ name: accountName });
      expect(yield* waitUntilGone(created.key.name, { accountDeleted: true })).toEqual("gone");

      yield* stack.destroy();
    }).pipe(logLevel),
  { timeout: 180_000, tags: ["provider:gcp", "provider:gcp:iam", "live"] },
);
