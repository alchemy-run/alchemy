import { hostIdentity, normalizeHost } from "@alchemy.run/quadlet/internal/host";
import { parseMarker, renderMarker } from "@alchemy.run/quadlet/internal/quadlet";
import { mergeSections, renderContainer } from "@alchemy.run/quadlet/internal/typed";
import { describe, expect, it } from "@alchemy.run/test";

const tags = ["unit", "provider:quadlet", "local"];

describe("the ownership marker", () => {
  it(
    "round-trips its tags and the instance id",
    () => {
      const marker = renderMarker({ "alchemy::app": "demo", "alchemy::id": "Web" }, "inst-1");
      expect(parseMarker(`${marker}\n\n[Container]\nImage=x\n`)).toEqual({
        "alchemy::app": "demo",
        "alchemy::id": "Web",
        "alchemy::instance": "inst-1",
      });
    },
    { tags },
  );

  it(
    "ignores lines that are not markers",
    () => expect(parseMarker("[Unit]\nDescription=a=b\n")).toEqual({}),
    { tags },
  );
});

describe("hosts", () => {
  it(
    "normalizes every spelling of one machine to the same value",
    () => {
      const expected = { address: "box.example", user: "deploy", port: 2222 };
      expect(normalizeHost("ssh://deploy@box.example:2222/")).toEqual(expected);
      expect(normalizeHost("deploy@box.example:2222")).toEqual(expected);
      expect(normalizeHost(expected)).toEqual(expected);
    },
    { tags },
  );

  it(
    "reads bracketed IPv6 addresses and leaves bare ones whole",
    () => {
      expect(normalizeHost("root@[::1]:2200")).toEqual({
        address: "::1",
        user: "root",
        port: 2200,
      });
      expect(normalizeHost("fe80::1")).toEqual({ address: "fe80::1" });
    },
    { tags },
  );

  it(
    "identifies the local machine and defaults the port",
    () => {
      expect(normalizeHost(undefined)).toBeUndefined();
      expect(hostIdentity(undefined)).toBe("local");
      expect(hostIdentity("deploy@box.example")).toBe("deploy@box.example:22");
    },
    { tags },
  );
});

describe("typed sections", () => {
  it(
    "lets a raw section override a typed key",
    () => {
      expect(mergeSections({ Image: "a", Exec: "run" }, { Image: "b" })).toEqual({
        Image: "b",
        Exec: "run",
      });
      expect(mergeSections({ Image: "a" }, undefined)).toEqual({ Image: "a" });
    },
    { tags },
  );

  it(
    "renders the typed container props as Quadlet keys",
    () => {
      const section = renderContainer({
        user: "app",
        workdir: "/srv",
        readOnly: true,
        memory: "256m",
        capabilities: { drop: ["ALL"] },
      });
      expect(section.User).toBe("app");
      expect(section.WorkingDir).toBe("/srv");
      expect(section.ReadOnly).toBe("true");
      expect(section.Memory).toBe("256m");
      expect(section.DropCapability).toEqual(["ALL"]);
      expect(section.Exec).toBeUndefined();
    },
    { tags },
  );
});
