import * as GCP from "@alchemy.run/gcp";
import { describe, expect, it } from "@alchemy.run/test";

/**
 * Compile-time pins for GCP.Website prop surfaces:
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
          serviceId: "docs",
          iapEnabled: true,
          defaultUriDisabled: true,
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
  },
);
