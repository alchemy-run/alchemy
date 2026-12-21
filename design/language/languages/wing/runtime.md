# Wing: runtime and compilation

Back to [overview](overview.md).

Wing compiles to JavaScript twice over. The Rust compiler `wingc` (built for `wasm32-wasi` and run inside the Node CLI) parses with a tree-sitter grammar, rewrites inflight closures into classes, type-checks (importing JSII manifests), runs the lifting analysis, and emits `preflight.cjs` plus one `inflight.<Class>-N.cjs` per class that has inflight code. The CLI then **runs** `preflight.cjs` in a forked Node process: it builds a CDK construct tree through the `@winglang/sdk`, lets the selected *platforms* choose resource implementations and hook synthesis, lifts every inflight closure into its host, bundles each host with esbuild, and synthesizes Terraform JSON (`tf-aws`, `tf-gcp`, `tf-azure`), a CloudFormation app (`@winglang/platform-awscdk`), or a simulator manifest (`sim`). Wing never deploys: state, diffing and apply are Terraform's or CloudFormation's job. Inflight code runs on Node 20 (Lambda `nodejs20.x` on AWS) or in the local simulator, which runs each host as a forked Node process and each resource behind a local RPC server that enforces lift-derived permissions.

Snippets are **(real)** (copied or abridged from the Wing repository at `bedcb17`, path given) or **(sketch)** (written here, not compiled).

---

## 1. Compiler pipeline

**(real)** `packages/@winglang/wingc/src/lib.rs` (`compile`, comments and calls abridged):

```rust
// -- PARSING PHASE --
let topo_sorted_files = parse_wing_project(source_path, source_text, &mut files, &mut file_graph, …);
// -- DESUGARING PHASE --
// Transform all inflight closures defined in preflight into single-method resources
let mut inflight_transformer = ClosureTransformer::new();
// -- TYPECHECKING PHASE --
// Type check all files in topological order (start with files that don't bring any other Wing files…)
// -- LIFTING PHASE --
let mut lift = LiftVisitor::new(&jsifier);
// bail out now (before jsification) if there are errors (no point in jsifying)
// -- STRUCT SCHEMA GENERATION PHASE --
// -- JSIFICATION PHASE --
jsifier.jsify(&file, &scope);
// -- DTSIFICATION PHASE --
// -- EXTERN DTSIFICATION PHASE --
```

| Stage | Module | Output |
| --- | --- | --- |
| Parse | `parser.rs` over `tree-sitter-wing` | AST per file; files topologically sorted by `bring`. `any`, `Promise`, `internal`, `await`, `defer` are parsed then rejected as unimplemented |
| Desugar | `closure_transform.rs` | Each preflight-scope inflight closure → `class $ClosureN { inflight handle(…) }` |
| Type check | `type_check.rs` (8 070 lines), `type_check/jsii_importer.rs` via `wingii` | Types, phases, symbol environments; JSII `.jsii` manifests read from `node_modules` |
| Lift | `lifting.rs`, `type_check/lifts.rs` | Per-class captures and `lifts_qualifications` |
| Struct schemas | `struct_schema.rs`, `json_schema_generator.rs` | JSON Schemas for referenced structs |
| JSify | `jsify.rs` (2 749 lines), `jsify/codemaker.rs` | `preflight.cjs`, `inflight.*.cjs`, `types.cjs`, source maps |
| DTSify | `dtsify/` | `.d.ts` for Wing libraries; `*.extern.d.ts` for each `extern` file |

**Where WASM is used.** `wingc` is a `cdylib` compiled with `cargo build --target wasm32-wasi --release`; `@winglang/compiler` loads `wingc.wasm` with `wasi-js`, preopening the project and `node_modules` directories, and receives diagnostics through an imported `send_diagnostic` function. The language server (`wing lsp`) loads the same WASM module. Rust's `rust-toolchain.toml` pins `1.82.0` with the `wasm32-wasi` target. The archived requirements RFC's motivation for WASM was not found in the files read; distributing one platform-independent compiler binary through npm is the likely reason (unverified).

---

## 2. Running preflight

Preflight is executed, not interpreted: the CLI forks a Node child process with a shim and environment variables, and the generated program ends by calling `synth()`.

**(real)** `packages/@winglang/compiler/src/compile.ts`:

```ts
env.WING_PREFLIGHT_ENTRYPOINT = JSON.stringify(entrypoint);
const worker = fork(join(__dirname, "..", "preflight.shim.cjs"), { env, stdio: "pipe" });
```

**(real)** the tail of every generated `preflight.cjs` (e.g. `hello.test.w_compile_tf-aws.md`):

```js
const $PlatformManager = new $stdlib.platform.PlatformManager({platformPaths: $platforms});
class $Root extends $stdlib.std.Resource {
  constructor($scope, $id) { super($scope, $id); /* user preflight code */ }
}
const $APP = $PlatformManager.createApp({ outdir: $outdir, name: "hello.test", rootConstruct: $Root,
  isTestEnvironment: $wing_is_test, entrypointDir: process.env['WING_SOURCE_DIR'], rootId: process.env['WING_ROOT_ID'] });
$APP.synth();
```

Every `new` of an SDK type goes through `globalThis.$ClassFactory.new("@winglang/sdk.cloud.Bucket", cloud.Bucket, this, "Bucket")`, which asks each platform's `newInstance` (last platform first) for an implementation. `synth()` calls `_preSynthesize` on every construct (where lifting, policy generation and bundling happen; [phases.md](phases.md#7-bundling-tree-shaking-and-cold-start)), then the platforms' `preSynth`, the engine's synthesis, `postSynth` and `validate`.

---

## 3. Platforms and the SDK

`@winglang/sdk` defines abstract resources in `cloud/` and implementations per target directory; the platform picks the directory.

| Directory | Contents |
| --- | --- |
| `cloud/` | Abstract preflight classes and inflight client interfaces: `Api`, `Bucket`, `Counter`, `Domain`, `Endpoint`, `Function`, `OnDeploy`, `Queue`, `Schedule`, `Secret`, `Service`, `Topic`, `Website` |
| `target-sim/` | Every resource, plus `sim.Resource`, `sim.State`, `sim.Container`, `sim.Policy` |
| `target-tf-aws/`, `shared-aws/` | Every `cloud` resource on Terraform AWS; IAM tables in `shared-aws/permissions.ts` |
| `target-tf-gcp/` | `Bucket`, `Counter`, `Function`, `Schedule` |
| `target-tf-azure/` | `Bucket`, `Counter`, `Function` |
| `@winglang/platform-awscdk` (separate package) | AWS via CloudFormation; "supported by the community" |
| `std/`, `util/`, `fs/`, `http/`, `math/`, `expect/`, `ui/` | Standard library, mostly phase-independent |

The FAQ grades AWS "Fully supported", GCP and Azure "Partial support. Not all Wing code that compiles for the simulator will compile for GCP" (`999-faq/020-…/021-supported-clouds.md`); a generated compatibility matrix (`docs/api/04-standard-library/compatibility/compatibility.json`) tracks per-method support. Resources not in the SDK come from any CDKTF provider library (`bring "@cdktf/provider-aws" as aws;`), at the cost of losing lifting unless wrapped in a class with inflight methods and `onLift`.

Defaults visible in generated Terraform for a `cloud.Function` on `tf-aws`: `runtime: "nodejs20.x"`, `architectures: ["arm64"]`, `memory_size: 1024`, JSON log format, a per-function CloudWatch log group with 30-day retention, and a separate S3 bucket for code (`hello.test.w_compile_tf-aws.md`).

---

## 4. Deployment and state are delegated

`wing compile -t tf-aws` writes `target/<entry>.tfaws/main.tf.json` plus assets; the user runs `terraform init/apply`. Logical names come from construct paths, so Terraform state keys follow the tree.

**(real)** `docs/docs/999-faq/071-state-handling.md`:

> each Wing resource has a path that represents its unique address within the resource tree. This path is used to produce a deterministic Terraform identifier for each resource … When refactoring code and resources are moved around, their Terraform identifier could change. In certain cases, especially for stateful resources with important data, this could be hazardous.

The FAQ promises explicit stateful/stateless marking and relocation (#901); neither is described elsewhere in the docs read. `wing test -t tf-aws` runs a full `terraform init`, `apply`, the tests through a `TestRunner` resource, and `destroy` (`--no-clean` keeps it). Backends (S3 + DynamoDB lock) are configured by a platform's `postSynth` (`docs/docs/08-guides/01-terraform-backend.md`).

---

## 5. The simulator and Console

The `sim` platform synthesizes `target/<entry>.wsim/` (a `simulator.json` model plus bundles). `@winglang/sdk`'s `testing.Simulator` starts it: each resource's inflight implementation starts in dependency order, hosts (functions, services, `sim.Resource` backends) run as forked Node processes (`shared/sandbox.ts`), and clients reach resources through an HTTP RPC server on localhost (`/v1/call`) that checks every call against the permissions lifting recorded ([phases.md](phases.md#8-the-simulator)).

**(real)** `docs/docs/02-concepts/05-simulator.md`:

```typescript
import { testing } from '@winglang/sdk';
const sim = new testing.Simulator({ simfile: "hello.wsim" });
await sim.start();
const fn = sim.getResource("root/Default/cloud.Function") as cloud.IFunctionClient;
const response = await fn.invoke("hello!");
console.log(JSON.stringify(sim.listTraces(), null, 2));
await sim.stop();
```

| Phase | `sim` mapping |
| --- | --- |
| Preflight | Same as any platform: runs once, synthesizes `simulator.json` |
| Tokens | `${wsim#path#attrs.name}` strings, replaced when the simulator starts |
| Inflight host | Forked Node process with env vars from `onLift` and `WING_SIMULATOR_URL` |
| Resource | In-process service object (where its state is persisted was not traced); `sim.State` for attributes known only at start |
| Permissions | Enforced on every RPC call |
| Secrets | `~/.wing/secrets.json` |
| Containers | `sim.Container` runs Docker images |

The **Wing Console** (`wing it` / `wing run`) is a web UI over the simulator: an explorer tree, a map of resources and their lift connections (`Node.addConnection` from `_liftMap`), per-resource panels (push to a queue, browse a bucket, call an API), logs, traces, tests, hot reload, and HTTPS tunnels to expose an API. It is source-available, not MIT. It required sign-in until 2025-10 (#7264).

---

## 6. Inflight runtime

Inflight code is ordinary Node.js: ESM bundles (since 2026-09, "Always emit ESM (.mjs) so Node treats the file as an ES module … and top-level await works"), `async` methods, `require` of inflight client files, `process.env` for lifted state. There is no Wing runtime library beyond `@winglang/sdk/lib/helpers` and `macros` (equality, assertions, container methods), and no scheduler: concurrency is Node's event loop ([effects.md](effects.md#2-inflight-is-implicitly-async)).

---

## 7. Performance facts

No benchmarks of the compiler, the simulator, bundle sizes or cold starts were found in the repository, docs or blog index. The only figures are illustrative CLI output in the docs.

| Claim | Source | Trust |
| --- | --- | --- |
| A simulator test file ran in `Duration 0m0.54s` | `04-tests.md` example output | One example |
| A `tf-aws` test with apply/destroy ran in `Duration 1m31.44s` | same | One example |
| Simulator iteration "at milliseconds latency" | `00-what-is-wing.md` | Marketing; no measurement |
| "7 lines vs 98 (Pulumi), 122 (Terraform), 72 (AWS CDK)" for one function + bucket app | `999-faq/005-why-a-language.md` | Line counts of one example |

---

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Ship the compiler as WASM inside a JS toolchain | One artifact for every OS; usable from an LSP and a browser playground | WASI file-system plumbing; no native speed comparison published |
| Execute the deploy stage as generated host-language code | Reuses Node and the CDK ecosystem | The deploy stage inherits JS's value model and I/O; reproducibility is lost |
| Delegate state and apply to Terraform/CloudFormation | No engine to write | Refactors rename state keys; no reconcile loop, no drift handling, no adoption in the language |
| A simulator per resource with permission enforcement | Fast local tests that check IAM-like grants | A second implementation of every resource; fidelity gaps (#7276 queue redelivery fixed only in 2026) |

---

## Sources

Repository `https://github.com/winglang/wing` at `bedcb175ec26`, read 2026-12-20:

- `rust-toolchain.toml`; `packages/@winglang/wingc/Cargo.toml`, `package.json`, `src/lib.rs` (`compile`, WASM exports), `src/comp_ctx.rs` (`CompilationPhase`), file list and line counts of `src/`
- `packages/@winglang/compiler/src/compile.ts` (preflight fork), `wingc.ts` (WASI loading)
- `packages/winglang/src/cli.ts` (commands), `src/commands/lsp.ts`
- `packages/@winglang/sdk/src/` directory listings (`cloud`, `target-sim`, `target-tf-aws`, `target-tf-gcp`, `target-tf-azure`, `shared-aws`), `platform/platform-manager.ts`, `shared/bundling.ts`, `shared/sandbox.ts`, `simulator/simulator.ts`, `target-sim/util.ts`, `target-sim/tokens.ts`, `target-tf-aws/function.ts`, `shared-aws/function.ts`
- Docs: `docs/docs/02-concepts/05-simulator.md`, `04-tests.md`, `03-platforms/*`, `06-tools/02-wing-console.md`, `08-guides/01-terraform-backend.md`, `999-faq/*`
- Snapshots: `tools/hangar/__snapshots__/test_corpus/valid/hello.test.w_compile_tf-aws.md`
- Commit log via the GitHub API (ESM bundling, console sign-in, queue redelivery fix)

Not verified: why `wingc` targets WASM (no design note found); actual simulator start-up and compile times; the current state of play.winglang.io.
