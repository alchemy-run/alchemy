/**
 * A fake Apple Push Services certificate for the Guardian push tests: a
 * self-signed certificate for the bundle `com.example.alchemy` with Apple's
 * push extensions, and its key, as a base64 PKCS #12 without a password.
 * Auth0 accepts its shape (it checks the bundle, not the issuer); Apple
 * would refuse it, so no notification can ever be sent with it. Generated
 * once with openssl (valid until 2126) and checked in; never regenerated at
 * test time.
 */
export const FAKE_APNS_BUNDLE_ID = "com.example.alchemy";

export const FAKE_APNS_P12 = [
  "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",
].join("");
