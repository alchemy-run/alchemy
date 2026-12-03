import * as GCP from "@alchemy.run/gcp";
import { websiteServiceProps } from "@alchemy.run/gcp/Website/FrameworkSite";
import { describe, expect, it } from "@alchemy.run/test";

/**
 * Compile-time pins and unit tests for GCP.Website prop surfaces:
 * forwarded `GCP.Run.ServiceProps`, website shorthands, framework option
 * bags, omitted Service keys owned by the website build, and props that
 * other providers carry but GCP deliberately omits (`domain`, Fly deploy
 * policies).
 */
describe(
  "GCP.Website prop surfaces",
  { tags: ["unit", "provider:gcp", "provider:gcp:website", "local"] },
  () => {
    const _pins = [
      () =>
        GCP.Website.Vinext("Vinext", {
          rootDir: "./app",
          env: { GREETING: "Hello" },
          memo: { lockfile: true },
          assets: { notFoundHandling: "404-page" },
          dev: {},
        }),
      () =>
        GCP.Website.Vite("V", {
          public: false,
          ingress: "INGRESS_TRAFFIC_INTERNAL_ONLY",
          scaling: { minInstanceCount: 1, maxInstanceCount: 3 },
          resources: { limits: { cpu: "1", memory: "1Gi" } },
          timeout: "60s",
          maxInstanceRequestConcurrency: 40,
          serviceAccount: "site@project.iam.gserviceaccount.com",
          tags: { team: "web" },
          assets: { notFoundHandling: "single-page-application" },
          vite: { outDir: "build", base: "/docs/" },
        }),
      () =>
        GCP.Website.Vite("V", {
          serviceId: "docs-site",
          location: "europe-west1",
          description: "Public docs site",
          labels: { env: "prod" },
          annotations: { "example.com/owner": "web" },
          invokerIamDisabled: false,
          defaultUriDisabled: true,
          iapEnabled: true,
          customAudiences: ["https://docs.example.com"],
          traffic: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 }],
          startupProbe: { httpGet: { path: "/health" } },
          livenessProbe: { httpGet: { path: "/health" }, periodSeconds: 15 },
          template: {
            executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
            sessionAffinity: true,
            vpcAccess: { egress: "PRIVATE_RANGES_ONLY" },
            containers: [{ volumeMounts: [{ name: "data", mountPath: "/mnt/data" }] }],
          },
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error main is managed by the framework build
          main: "./server.ts",
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error handler is only for Effect-native services
          handler: "default",
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error runtime is fixed to the Node website image
          runtime: "bun",
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error port is managed by the website serve entry
          port: 3000,
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error build is managed by the framework site
          build: { install: ["next"] },
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error extraFiles is managed by the framework build
          extraFiles: [],
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error isExternal is always true for website images
          isExternal: false,
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error spa sugar replaced by assets.notFoundHandling
          spa: true,
        }),
      () =>
        GCP.Website.Vite("V", {
          // @ts-expect-error outDir lives on the vite bag
          outDir: "build",
        }),
      () =>
        GCP.Website.Astro("A", {
          // @ts-expect-error no Cloud Run domain-mapping resource yet
          domain: "app.example.com",
        }),
      () =>
        GCP.Website.Nextjs("N", {
          // @ts-expect-error Fly deploy policies do not apply to Cloud Run
          deploy: { strategy: "rolling" },
        }),
      () =>
        GCP.Website.Waku("W", {
          waku: { srcDir: "app", distDir: "build", basePath: "/docs/" },
        }),
      () =>
        GCP.Website.Astro("A", {
          astro: { output: "static" },
          assets: { notFoundHandling: "404-page" },
        }),
      () =>
        GCP.Website.Nuxt("N", {
          nuxt: { app: { baseURL: "/docs/" } },
        }),
      () =>
        GCP.Website.SvelteKit("S", {
          kit: { paths: { base: "/docs" } },
        }),
      () =>
        GCP.Website.SolidStart("So", {
          nitro: { prerender: { routes: ["/"] } },
        }),
      () => GCP.Website.ReactRouter("R", {}),
      () => GCP.Website.TanStackStart("T", {}),
      () => GCP.Website.Octane("O", {}),
      () => GCP.Website.Vocs("D", {}),
      () =>
        GCP.Website.Foldkit("F", {
          assets: { notFoundHandling: "404-page" },
        }),
      () =>
        GCP.Website.StaticSite("St", {
          build: { command: "hugo --minify", output: "public" },
          serviceId: "blog",
          location: "us-central1",
          iapEnabled: true,
          defaultUriDisabled: true,
          scaling: { minInstanceCount: 1 },
          assets: { notFoundHandling: "single-page-application" },
        }),
      () =>
        GCP.Website.StaticSite("St", {
          build: { command: "npm run build", output: "dist" },
          // @ts-expect-error command is nested under build
          command: "npm run build",
        }),
    ];

    it(
      "pins the GCP.Website prop surface at the type level",
      () => {
        expect(_pins.length).toBeGreaterThan(0);
      },
      { tags: ["provider:gcp", "provider:gcp:website", "live"] },
    );

    it("forwards Cloud Run ServiceProps and defaults to public", () => {
      const result = websiteServiceProps(
        {
          serviceId: "docs",
          location: "europe-west1",
          description: "Docs site",
          labels: { env: "prod" },
          annotations: { "example.com/team": "docs" },
          ingress: "INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER",
          defaultUriDisabled: true,
          iapEnabled: true,
          customAudiences: ["https://docs.example.com"],
          traffic: [{ type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 }],
          startupProbe: { httpGet: { path: "/health" } },
          livenessProbe: { httpGet: { path: "/health" }, periodSeconds: 15 },
          template: {
            executionEnvironment: "EXECUTION_ENVIRONMENT_GEN2",
            sessionAffinity: true,
            vpcAccess: { egress: "PRIVATE_RANGES_ONLY" },
          },
          env: { MODE: "prod" },
        },
        { main: "/app/serve.mjs", extraFiles: [], install: ["next"] },
      );

      expect(result.main).toBe("/app/serve.mjs");
      expect(result.isExternal).toBe(true);
      expect(result.port).toBe(8080);
      expect(result.invokerIamDisabled).toBe(true);
      expect(result.serviceId).toBe("docs");
      expect(result.location).toBe("europe-west1");
      expect(result.description).toBe("Docs site");
      expect(result.labels).toEqual({ env: "prod" });
      expect(result.annotations).toEqual({ "example.com/team": "docs" });
      expect(result.ingress).toBe("INGRESS_TRAFFIC_INTERNAL_LOAD_BALANCER");
      expect(result.defaultUriDisabled).toBe(true);
      expect(result.iapEnabled).toBe(true);
      expect(result.customAudiences).toEqual(["https://docs.example.com"]);
      expect(result.traffic).toEqual([
        { type: "TRAFFIC_TARGET_ALLOCATION_TYPE_LATEST", percent: 100 },
      ]);
      expect(result.startupProbe).toEqual({ httpGet: { path: "/health" } });
      expect(result.livenessProbe).toEqual({ httpGet: { path: "/health" }, periodSeconds: 15 });
      expect(result.template?.executionEnvironment).toBe("EXECUTION_ENVIRONMENT_GEN2");
      expect(result.template?.sessionAffinity).toBe(true);
      expect(result.template?.vpcAccess).toEqual({ egress: "PRIVATE_RANGES_ONLY" });
      expect(result.env).toEqual({ MODE: "prod" });
      expect(result.build).toEqual({ install: ["next"] });
    });

    it("merges website shorthands beneath explicit ServiceProps", () => {
      const result = websiteServiceProps(
        {
          public: true,
          invokerIamDisabled: false,
          tags: { team: "web", env: "staging" },
          labels: { env: "prod" },
          timeout: "60s",
          maxInstanceRequestConcurrency: 40,
          serviceAccount: "shorthand@project.iam.gserviceaccount.com",
          scaling: { minInstanceCount: 1, maxInstanceCount: 5 },
          resources: { limits: { cpu: "1", memory: "1Gi" }, cpuIdle: true },
          template: {
            timeout: "120s",
            scaling: { maxInstanceCount: 10 },
            containers: [
              {
                volumeMounts: [{ name: "cache", mountPath: "/cache" }],
                resources: { limits: { memory: "2Gi" } },
              },
              { name: "sidecar", image: "docker.io/library/redis:7" },
            ],
          },
        },
        { main: "/app/serve.mjs", extraFiles: [] },
      );

      expect(result.invokerIamDisabled).toBe(false);
      expect(result.labels).toEqual({ team: "web", env: "prod" });
      expect(result.template?.timeout).toBe("120s");
      expect(result.template?.maxInstanceRequestConcurrency).toBe(40);
      expect(result.template?.serviceAccount).toBe("shorthand@project.iam.gserviceaccount.com");
      expect(result.template?.scaling).toEqual({ minInstanceCount: 1, maxInstanceCount: 10 });
      expect(result.template?.containers).toEqual([
        {
          volumeMounts: [{ name: "cache", mountPath: "/cache" }],
          resources: { limits: { cpu: "1", memory: "2Gi" }, cpuIdle: true },
        },
        { name: "sidecar", image: "docker.io/library/redis:7" },
      ]);
      expect(result.build).toBeUndefined();
    });

    it("does not leak website or framework props onto ServiceProps", () => {
      const staticProps: GCP.Website.StaticSiteProps = {
        path: "./site",
        build: { command: "hugo --minify", output: "public" },
        memo: true,
        assets: { notFoundHandling: "single-page-application" },
        dev: { command: "hugo server" },
        public: false,
        tags: { suite: "static" },
        resources: { limits: { cpu: "1" } },
        serviceId: "blog",
      };

      const result = websiteServiceProps(staticProps, {
        main: "/app/serve.mjs",
        extraFiles: [],
      }) as Record<string, unknown>;

      expect(result.serviceId).toBe("blog");
      expect(result.invokerIamDisabled).toBe(false);
      expect(result.labels).toEqual({ suite: "static" });
      expect(result.build).toBeUndefined();
      expect("path" in result).toBe(false);
      expect("memo" in result).toBe(false);
      expect("assets" in result).toBe(false);
      expect("dev" in result).toBe(false);
      expect("public" in result).toBe(false);
      expect("tags" in result).toBe(false);
      expect("resources" in result).toBe(false);
    });
  },
);
