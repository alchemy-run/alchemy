import { buildHostRedirectInjection } from "@alchemy.run/aws/Website/cfcode";
import { describe, expect, it } from "@alchemy.run/test";

/**
 * Runs the injected viewer-request snippet against a request for `host` and
 * returns where it redirected to, or `undefined` when it let the request pass.
 */
const redirectFor = (injection: string, host: string): string | undefined =>
  new Function("event", "buildHostRedirectResponse", `${injection}\n  return undefined;`)(
    { request: { headers: { host: { value: host } } } },
    (to: string) => to,
  );

describe("buildHostRedirectInjection", { tags: ["unit", "provider:aws", "local"] }, () => {
  const injection = buildHostRedirectInjection({
    to: "www.example.com",
    hosts: ["example.com"],
    cloudfrontDefault: true,
  });

  for (const host of [
    "d111111abcdef8.cloudfront.net",
    "d111111abcdef8.cloudfront.eu",
    "d111111abcdef8.cloudfront.cn",
    "e111111abcdef8.cloudfront.localhost.floci.io",
    "example.com",
  ]) {
    it(`redirects ${host} to the canonical host`, () => {
      expect(redirectFor(injection, host)).toBe("www.example.com");
    });
  }

  it("serves the canonical host and other alternate domains", () => {
    expect(redirectFor(injection, "www.example.com")).toBeUndefined();
    expect(redirectFor(injection, "cloudfront.eu.example.com")).toBeUndefined();
  });

  it("keeps the default domain when cloudfrontUrl is not false", () => {
    const hostsOnly = buildHostRedirectInjection({
      to: "www.example.com",
      hosts: ["example.com"],
      cloudfrontDefault: false,
    });
    expect(redirectFor(hostsOnly, "d111111abcdef8.cloudfront.eu")).toBeUndefined();
  });
});
