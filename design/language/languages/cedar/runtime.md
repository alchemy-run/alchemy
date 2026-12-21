# Cedar: runtime

Back to [overview](overview.md).

The reference implementation is a Rust library (`cedar-policy`, built on `cedar-policy-core`) that parses policies to an AST, optionally validates them, and evaluates requests with a tree-walking evaluator over an in-memory entity store whose ancestor sets are precomputed as a transitive closure. It forbids `unsafe` code workspace-wide. The OOPSLA paper measured median authorization times of a few microseconds to tens of microseconds and 28–80× speedups over OpenFGA and Rego on the same models. Other targets are a Wasm build for JavaScript/TypeScript, Java bindings, and a native Go reimplementation; the Lean model itself is executable and is used as a test oracle. The hosted form is Amazon Verified Permissions. Policy **slicing** (selecting only policies whose scope can match) and **level-based entity slicing** (loading only entities within n dereferences) are the two scaling mechanisms, both proved sound; type-aware partial evaluation supports permission queries and data filtering.

Snippets are **(real)** or **(sketch)**.

---

## 1. Pipeline

```
text ─parse→ CST ─→ AST (Expr) ─validate (optional)→ typed AST
                         │                              │
JSON (EST) ─────────────┘                              ├─ symbolic compiler → SMT-LIB → cvc5
                                                        └─ TPE → residual policies
request + entities ─→ evaluator (tree walk) per policy ─→ authorizer ─→ Response
```

Entities are stored with precomputed ancestors. **(real)** `cedar-policy-core/src/ast/entity.rs` (abridged):

```rust
pub struct Entity {
    uid: EntityUID,
    // …
    indirect_ancestors: HashSet<EntityUID>,
    parents: HashSet<EntityUID>,
    // …
}
```

Values share structure through `Arc`. **(real)** `cedar-policy-core/src/ast/value.rs`:

```rust
pub enum ValueKind {
    Lit(Literal),
    Set(Set),
    Record(Arc<BTreeMap<SmolStr, Value>>),
    ExtensionValue(Arc<RepresentableExtensionValue>),
}
```

Recursion depth is guarded with the `stacker` crate in the evaluator, typechecker and transitive-closure computation; 4.15.0 added `*_with_depth_limit` parsers "to avoid stack overflows on deeply nested input".

**(real)** `Cargo.toml`:

```toml
[workspace.lints.rust]
unsafe_code = "forbid"
```

## 2. Performance evidence

| Measurement | Number | Source |
| --- | --- | --- |
| gdrive model, 5→50 users/groups/docs/folders | Cedar median 4.0 µs → 5.0 µs; p99 under 10 µs | OOPSLA §5.2, Cedar 3.0.1, m5.4xlarge |
| github model | median ~11.0 µs; p99 under 20 µs | same |
| Speedup over OpenFGA (median, averaged over sizes) | 28.7× gdrive, 34.4× github, 35.2× TinyTodo | same; in-memory OpenFGA store "not optimized" per its developers |
| Speedup over Rego | 60.4× gdrive, 80.8× github, 42.8× TinyTodo | same; Rego needed `graph.reachable` for transitivity |
| Hand-translated AWS IAM sample policies | 14 µs (random queries), 15 µs (well-formed), 950 entities | OOPSLA §6 |
| Policy slicing on template encodings | "authorization is 10.0×-18.0× faster on average" than templates without slicing | OOPSLA §1, §5.3 |
| Lean model vs Rust on DRT inputs | 5 µs vs 7 µs (Lean blog); 6 µs vs 10 µs (FSE paper) | |
| Complexity | "Cedar policies generally have linear-time performance; set containment operations can make running times quadratic in the worst case" | OOPSLA §6 |

These are the authors' benchmarks on their own examples. The `cedar-spec/cedar-benchmarking` tool now exists to track parse/validate/authorize regressions; its README example output is illustrative, not a published result.

## 3. Slicing, indexing and level validation

The scope restriction (`==`/`in`/`is` against literals or slots) exists so a store can index policies by principal and resource. The paper's slicing key is ⟨principal entity or Any, resource entity or Any⟩; for a request, the store fetches keys from the cross product of the principal's and resource's ancestors plus Any. Soundness: `isAuthorized_eq_for_scope_based_policy_slice` ([verification](verification.md#3-validator-slicing-and-level-theorems)). The Rust library evaluates the policies it is given; indexing is the store's job (AVP, or the application) **(the absence of a built-in index in `cedar-policy` was not exhaustively verified)**.

The best-practice docs turn this into advice: populate the scope, use `is` and synthetic group entities, use typed per-resource actions, because "If, when using Cedar, all your policies are unconstrained, then _every bit of authorization logic in your application will run for every request_."

Level validation bounds entity dereferences so that a request needs only entities reachable in `n` steps, and the docs give the slicing algorithm the application implements against its database ([type-system](type-system.md#8-level-validation)). The older `entity-manifest` feature is deprecated in favour of `PolicySet::is_authorized_batch` (TPE), which loads entities on demand.

## 4. Partial evaluation for data filtering

TPE answers "which resources may Alice view?" by returning residual policies in the unknown resource, which an application can translate into a database query ([type-system](type-system.md#11-partial-evaluation-and-residual-policies)). The CLI exposes it as `cedar tpe`. `query_actions` lists actions that may be allowed for a principal/resource pair.

## 5. Bindings and other implementations

| Target | Form | Notes |
| --- | --- | --- |
| Rust | `cedar-policy` crate | Reference implementation |
| JavaScript/TypeScript | `@cedar-policy/cedar-wasm`, Rust compiled to Wasm | ES module, CommonJS (`/nodejs`) and `/web` builds (`cedar-wasm/README.md`) |
| Java | `cedar-java` bindings over the Rust engine | Listed under the `cedar-policy` organization; not read |
| Go | `cedar-go`, a native reimplementation (started by StrongDM, now under `cedar-policy`) | No cgo or Wasm; per a fork README it lacked templates; not read |
| Lean | The executable model, compiled natively | Test oracle; analysis CLI (`cedar-lean-cli`) calls it via FFI and protobuf |

A second implementation in Go is not covered by the Lean-vs-Rust DRT in `cedar-spec` **(analysis based on the DRT target list, which names only Rust and Lean)**.

## 6. Amazon Verified Permissions: the hosted form

AVP is a managed service: a **policy store** holds a schema, static policies, templates and links; applications call `IsAuthorized`, `BatchIsAuthorized`, or the `…WithToken` variants that take an identity-provider token and derive principal attributes from it. Facts from the AVP docs and API references found in this research: Cedar 2 policy stores lost the four authorization operations in April 2026 (Cedar 4 FAQ); `BatchIsAuthorizedWithToken` is capped at 30 requests; batch calls are authorized by the single-request IAM actions. AVP is the hosted product the paper's "used at scale" refers to; its internal indexing and evaluation design was not found in public sources.

## 7. Serialization

Policies, templates, policy sets, schemas, entities and requests all have JSON forms; an experimental protobuf encoding (with linear-size shared record types since 4.15.0) is used between the Rust frontend and the Lean backend of the analysis CLI. There are no closures to serialize.

## 8. Memory

No heap a policy author can observe; see [memory](memory.md).

## 9. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| A tree-walking evaluator is enough for a first-order total fragment | Microsecond decisions without a compiler | Not reusable for general code |
| Precomputed transitive closure of hierarchies | O(1) `in` | Updates must repair the closure (a 4.14.1 bug was a stale ancestor in batch upserts) |
| Scope restrictions that make policies indexable | Large policy stores stay fast | Users must structure policies for the index |
| Ship the prover's executable model as a test oracle | Cheap parity checking | Two implementations to maintain |

## Sources

- `cedar/Cargo.toml`, `cedar-policy-core/src/ast/{entity,value}.rs`, `evaluator.rs`, `transitive_closure.rs`, `validator/typecheck.rs` (`stacker` uses), `cedar-policy/CHANGELOG.md` (4.14.1, 4.15.0, 4.8.x entity-manifest deprecation), `cedar-wasm/README.md`, `cedar-policy-cli/src/command.rs`
- `cedar-spec/cedar-lean-cli/README.md`, `cedar-benchmarking/README.md`, `cedar-drt/README.md`
- `cedar-docs/docs/collections/_bestpractices/bp-populate-policy-scope.md`, `_policies/level-validation.md`
- OOPSLA 2024 §3.3, §5, §6: https://arxiv.org/abs/2403.04651
- Lean blog (timings): https://aws.amazon.com/blogs/opensource/lean-into-verified-software-development/
- cedar-go: https://github.com/cedar-policy/cedar-go , https://pkg.go.dev/github.com/cedar-policy/cedar-go (search summary only)
- AVP: https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/cedar4-faq.html , https://docs.aws.amazon.com/verifiedpermissions/latest/apireference/API_BatchIsAuthorizedWithToken.html , https://docs.aws.amazon.com/verifiedpermissions/latest/apireference/API_IsAuthorizedWithToken.html (facts via search summaries; pages not read in full)
