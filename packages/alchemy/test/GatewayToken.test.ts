import { describe, expect, it } from "@alchemy.run/test";
import { originOf, originToken } from "@/Gateway.ts";

const secret = "the-gateway-secret";
const origin = "GitHub.PushRepository(Repo)";

describe("a gateway's token for one origin", { tags: ["unit"] }, () => {
  it("names its origin until it expires", async () => {
    const token = await originToken(secret, origin, 2_000);
    expect(await originOf(secret, token, 1_999)).toBe(origin);
    expect(await originOf(secret, token, 2_000)).toBeUndefined();
    expect(await originOf(secret, token, 9_000)).toBeUndefined();
  });

  it("is refused by a gateway that did not make it", async () => {
    const token = await originToken(secret, origin, 2_000);
    expect(await originOf("another-secret", token, 1_000)).toBeUndefined();
  });

  it("is refused once its origin or its expiry is changed", async () => {
    const token = await originToken(secret, origin, 2_000);
    const [version, , signature] = token.split(".");
    const later = (await originToken("guess", origin, 9_000_000)).split(".")[1];
    const other = (await originToken("guess", "AWS.S3.GetObject(Bucket)", 2_000)).split(".")[1];
    expect(await originOf(secret, `${version}.${later}.${signature}`, 1_000)).toBeUndefined();
    expect(await originOf(secret, `${version}.${other}.${signature}`, 1_000)).toBeUndefined();
  });

  it("is not the gateway's own secret, nor anything else", async () => {
    for (const presented of ["", secret, "agt1", "agt1..", "agt1.e30.x", "a.b.c.d"]) {
      expect(await originOf(secret, presented, 1_000)).toBeUndefined();
    }
  });
});
