import { hostIdentity, normalizeHost } from "@alchemy.run/quadlet/internal/host";
import { parseMarker, renderFile, renderMarker } from "@alchemy.run/quadlet/internal/quadlet";
import {
  mergeSections,
  renderBuild,
  renderContainer,
  renderInstall,
  renderKube,
  renderQuadlet,
  renderNetwork,
  renderPod,
  renderVolume,
  subnetProblem,
} from "@alchemy.run/quadlet/internal/typed";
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

  it(
    "joins masked paths with a colon, as Podman reads them, and keeps ALL as one word",
    () => {
      expect(renderContainer({ mask: ["/proc/kcore", "/proc/keys"] }).Mask).toBe(
        "/proc/kcore:/proc/keys",
      );
      expect(renderContainer({ unmask: ["/proc/*", "/sys/x"] }).Unmask).toBe("/proc/*:/sys/x");
      expect(renderContainer({ unmask: "ALL" }).Unmask).toBe("ALL");
    },
    { tags },
  );

  it(
    "writes the SELinux label as one key per setting, and nothing for the ones left out",
    () => {
      const section = renderContainer({ securityLabel: { type: "spc_t", nested: true } });
      expect(section.SecurityLabelType).toBe("spc_t");
      expect(section.SecurityLabelNested).toBe("true");
      expect(section.SecurityLabelDisable).toBeUndefined();
      expect(section.SecurityLabelLevel).toBeUndefined();
      expect(renderContainer({ securityLabel: { disable: false } }).SecurityLabelDisable).toBe(
        "false",
      );
    },
    { tags },
  );

  it(
    "writes repeated keys for ID maps and exposed ports, and a root filesystem without an image",
    () => {
      const section = renderContainer({
        uidMap: ["0:1:1", "1:2:65535"],
        exposeHostPorts: [8080, "50-59"],
        rootfs: "/srv/rootfs",
      });
      expect(section.UIDMap).toEqual(["0:1:1", "1:2:65535"]);
      expect(section.ExposeHostPort).toEqual(["8080", "50-59"]);
      expect(section.Rootfs).toBe("/srv/rootfs");
      expect(section.Image).toBeUndefined();
    },
    { tags },
  );

  it(
    "writes nothing for props that are not set",
    () => {
      expect(renderContainer({})).toEqual({});
      expect(renderPod({ labels: {}, dns: [] })).toEqual({});
      expect(renderNetwork({ subnets: [] })).toEqual({});
      expect(renderVolume({})).toEqual({});
      expect(renderKube({})).toEqual({});
    },
    { tags },
  );

  it(
    "writes an entrypoint of several words as the JSON array Podman reads",
    () => {
      expect(renderContainer({ entrypoint: ["/bin/sh", "-c"] }).Entrypoint).toBe(
        '["/bin/sh","-c"]',
      );
      // A string is passed as is, and `%` in a JSON array is escaped for systemd.
      expect(renderContainer({ entrypoint: "/entry.sh" }).Entrypoint).toBe("/entry.sh");
      expect(renderContainer({ entrypoint: ["echo", "100%"] }).Entrypoint).toBe('["echo","100%%"]');
    },
    { tags },
  );

  it(
    "quotes raw podman arguments one word each, and keeps booleans and numbers",
    () => {
      const section = renderContainer({
        podmanArgs: ["--annotation=a b", "--oom-score-adj=100"],
        globalArgs: ["--log-level=debug"],
        notify: "healthy",
        runInit: false,
        stopTimeout: 0,
      });
      expect(section.PodmanArgs).toEqual(['"--annotation=a b"', "--oom-score-adj=100"]);
      expect(section.GlobalArgs).toEqual(["--log-level=debug"]);
      expect(section.Notify).toBe("healthy");
      // `false` and `0` are values, not absent.
      expect(section.RunInit).toBe("false");
      expect(section.StopTimeout).toBe("0");
    },
    { tags },
  );

  it(
    "writes the startup health check and the reload action",
    () => {
      const section = renderContainer({
        healthCheck: {
          command: ["curl", "-f", "http://localhost/"],
          startup: { command: "true", interval: "1s", retries: 5, successes: 2 },
          maxLogCount: 3,
        },
        reload: { command: ["nginx", "-s", "reload"] },
      });
      expect(section.HealthCmd).toBe("curl -f http://localhost/");
      expect(section.HealthStartupCmd).toBe("true");
      expect(section.HealthStartupInterval).toBe("1s");
      expect(section.HealthStartupRetries).toBe("5");
      expect(section.HealthStartupSuccess).toBe("2");
      expect(section.HealthMaxLogCount).toBe("3");
      expect(section.ReloadCmd).toBe("nginx -s reload");
      expect(section.ReloadSignal).toBeUndefined();
      expect(renderContainer({ reload: { signal: "SIGHUP" } }).ReloadSignal).toBe("SIGHUP");
    },
    { tags },
  );

  it(
    "writes one Options line per driver option, and pairs subnets with their gateways",
    () => {
      const section = renderNetwork({
        subnets: [
          { subnet: "10.1.0.0/24", gateway: "10.1.0.1" },
          { subnet: "10.2.0.0/24", gateway: "10.2.0.1" },
        ],
        options: { mtu: "1400", isolate: "true" },
        internal: true,
        disableDns: false,
      });
      expect(section.Subnet).toEqual(["10.1.0.0/24", "10.2.0.0/24"]);
      expect(section.Gateway).toEqual(["10.1.0.1", "10.2.0.1"]);
      expect(section.IPRange).toBeUndefined();
      expect(section.Options).toEqual(["isolate=true", "mtu=1400"]);
      expect(section.Internal).toBe("true");
      expect(section.DisableDNS).toBe("false");
    },
    { tags },
  );

  it(
    "refuses subnets whose gateways or ranges Podman would pair with the wrong subnet",
    () => {
      expect(subnetProblem(undefined)).toBeUndefined();
      expect(subnetProblem([{ subnet: "a" }, { subnet: "b" }])).toBeUndefined();
      expect(
        subnetProblem([
          { subnet: "a", gateway: "g1", ipRange: "r1" },
          { subnet: "b", gateway: "g2", ipRange: "r2" },
        ]),
      ).toBeUndefined();
      expect(subnetProblem([{ subnet: "a" }, { subnet: "b", gateway: "g2" }])).toContain(
        "set 'gateway' on every subnet",
      );
      expect(subnetProblem([{ subnet: "a", ipRange: "r1" }, { subnet: "b" }])).toContain(
        "set 'ipRange' on every subnet",
      );
    },
    { tags },
  );

  it(
    "writes the default install target, an override, or no [Install] section",
    () => {
      const base = { kind: "container", name: "a", body: { Exec: "x" }, scope: "system" } as const;
      const marker = "# m";
      expect(renderFile({ ...base, install: true }, marker)).toContain(
        "[Install]\nWantedBy=multi-user.target",
      );
      expect(renderFile({ ...base, install: true, scope: "user" }, marker)).toContain(
        "WantedBy=default.target",
      );
      // An override replaces the default whole, rather than adding to it.
      const custom = renderFile(
        { ...base, install: true, installKeys: renderInstall({ requiredBy: ["a.target"] }) },
        marker,
      );
      expect(custom).toContain("[Install]\nRequiredBy=a.target");
      expect(custom).not.toContain("WantedBy");
      expect(renderFile({ ...base, install: false }, marker)).not.toContain("[Install]");
      // With nothing to write, a disabled or empty section is left out.
      expect(
        renderFile({ ...base, install: true, installKeys: renderInstall({}) }, marker),
      ).not.toContain("[Install]");
    },
    { tags },
  );

  it(
    "writes the [Quadlet] section after [Unit], only when it has keys",
    () => {
      const base = {
        kind: "container",
        name: "a",
        body: { Exec: "x" },
        install: false,
        scope: "system",
      } as const;
      const file = renderFile(
        {
          ...base,
          unit: { After: "b.service" },
          quadlet: renderQuadlet({ defaultDependencies: false, setMountsDependency: "Wants" }),
        },
        "# m",
      );
      expect(file).toContain(
        "[Unit]\nAfter=b.service\n\n[Quadlet]\nDefaultDependencies=false\nSetMountsDependency=Wants",
      );
      expect(renderFile({ ...base, quadlet: renderQuadlet({}) }, "# m")).not.toContain("[Quadlet]");
    },
    { tags },
  );

  it(
    "writes a build's os through PodmanArgs, since a [Build] section has no OS key",
    () => {
      const section = renderBuild({
        os: "linux",
        podmanArgs: ["--squash"],
        secrets: [
          { id: "npm", src: "/etc/npmrc" },
          { id: "token", env: "TOKEN" },
        ],
        tlsVerify: false,
      });
      expect(section.OS).toBeUndefined();
      expect(section.PodmanArgs).toEqual(["--os=linux", "--squash"]);
      expect(section.Secret).toEqual(["id=npm,src=/etc/npmrc", "id=token,env=TOKEN"]);
      expect(section.TLSVerify).toBe("false");
    },
    { tags },
  );
});
