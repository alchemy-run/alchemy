# Cedar: memory model

Back to [overview](overview.md).

Cedar has no memory model a policy author can see: no allocation, references, mutation, closures, resources or concurrency in the language. A policy is a pure, terminating expression over immutable values supplied by the host. Memory is an implementation concern of the Rust engine (ordinary Rust ownership, `Arc`-shared values, no `unsafe`) and of the Lean model (Lean's reference counting). Most sections below are one line for that reason; the Rosetta tasks are mostly "not expressible", shown where Cedar rejects them.

| | |
| --- | --- |
| Mechanism | None in the language; Rust ownership + `Arc` in the engine |
| Decided when | n/a for policies; Rust compile time for the engine |
| GC / RC | No GC; `Arc` reference counting for shared values in the Rust engine; Lean RC in the model |
| Annotations the programmer writes | None |
| What can go wrong at run time | Stack exhaustion on deeply nested input (guarded by `stacker` and depth-limited parsers); memory exhaustion on very large inputs ("place a bound on input sizes") |

---

## 1. The model in one example

**(real)** `cedar-docs`, TinyTodo policy:

```cedar
permit (principal, action, resource is List)
when { resource.owner == principal };
```

`principal`, `resource` and the entity store are built by the host before evaluation and are read-only during it; evaluating `resource.owner` looks up an attribute map and returns a shared value; nothing is allocated that outlives the call; the host drops everything after `isAuthorized` returns.

## 2. Where values live

Host-provided `Entities` (hash maps of entities with precomputed ancestor sets) and request values; records and extension values are `Arc`-shared in Rust ([runtime](runtime.md#1-pipeline)); no layout control in the language.

## 3. Who frees, and when

The host and Rust's ownership; nothing in the language.

## 4. Static vs runtime: what is checked when

| Property | When |
| --- | --- |
| Termination | By construction (no loops/recursion); proved for the Lean model |
| Absence of use-after-free, data races in the engine | Rust compile time; `unsafe_code = "forbid"` |
| Stack depth | Run time (`stacker` checks; depth-limited parsers) |
| Input size | Not at all by Cedar; the docs make it the caller's job |

## 5. Aliasing, sharing and mutation

No mutation; sharing is invisible (values have no identity; entity equality is by type and id).

## 6. Linearity, affinity, uniqueness in the types

None.

## 7. Closures

None: there are no function values.

## 8. Cyclic and shared data

The entity hierarchy must be acyclic; cycles are rejected when the store is built (transitive-closure computation detects them, fuzzed by `tc-repair-equivalence`), and the symbolic encoding adds acyclicity constraints ([verification](verification.md#ground-hierarchy-constraints-instead-of-quantifiers)). Attributes may reference other entities by id, so cyclic references through attributes are fine (they are ids, not pointers).

## 9. Resources that are not memory

None in the language.

## 10. Effects, continuations and async

None ([effects](effects.md)).

## 11. Concurrency

None in the language; the engine's types are ordinary Rust and can be shared across threads by the host (not further investigated).

## 12. Escape hatches

None in the language. Extension types are implemented in the engine; the plugin mechanism mentioned in the OOPSLA paper is not exposed to policy authors.

## 13. What can still go wrong

**(real)** `cedar-docs/.../_other/security.md`: "The Cedar spec places no restrictions on the size of Cedar policies, schemas, or requests. It is important for services accepting arbitrary Cedar inputs to place a bound on input sizes to protect against memory exhaustion." Stack overflow on deep nesting was addressed in 4.15.0/4.16.0 (`*_with_depth_limit`, `stacker` in transitive closure). Exponential blow-up in schema type printing was fixed in 4.16.0 ("no longer take time or space exponential in the size of a schema whose common types refer to each other").

## 14. Proofs and erasure

The Lean model reasons about values, not memory; no proofs about the engine's memory.

## 15. Other targets

Wasm (JS) and Java bindings run the same Rust engine; Go is a separate implementation with Go's GC ([runtime](runtime.md#5-bindings-and-other-implementations)).

## 16. Performance evidence

Microsecond authorization times are on [runtime](runtime.md#2-performance-evidence); no memory measurements were found.

## 17. What it costs the programmer

Nothing: there is nothing to annotate.

## 18. Rosetta: six small tasks

| Task | Cedar |
| --- | --- |
| 1. In-place map over an array | Not expressible: no mutation, no map, no loops; the closest construct, `any?`/`all?`, was rejected (RFC 21) |
| 2. Call a closure twice | Not expressible: no functions |
| 3. Tree with parent pointers | Entities with `in` parents form the hierarchy; the host builds and frees it; cycles are rejected |
| 4. Open a file and guarantee close | Not expressible: no I/O |
| 5. Share a large immutable value between two tasks | Not expressible in the language; the host may share an `Entities` store across threads |
| 6. Use after free / move | Not expressible: no ownership |

**(real)** The rejected quantifier proposal is the nearest to task 1, from archived RFC 21:

```cedar
["a", "ab", "abc"].all? like "a*"
```

**(real)** Task 3's structure, as entity data (`cedar-docs`, `entities-syntax.md`):

```json
"parents": [
    { "type": "UserGroup", "id": "aliceFriends" },
    { "type": "UserGroup", "id": "bobFriends" }
]
```

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| A policy fragment with no memory model at all | Nothing to check; trivially analysable | All data preparation lives in the host |
| Precomputed closures for hierarchies held by the host | Constant-time `in` | Incremental repair must be correct |
| Depth and size limits as part of the API | Robust against hostile inputs | Callers must choose limits |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

None. `memory-concepts.md` does not mention Cedar.

## Sources

- `cedar-docs/docs/collections/_other/security.md`, `_auth/entities-syntax.md`
- `cedar/Cargo.toml`, `cedar-policy-core/src/ast/{value,entity}.rs`, `evaluator.rs`, `transitive_closure.rs`, `cedar-policy/CHANGELOG.md` (4.15.0, 4.16.0)
- `cedar-spec/cedar-drt/README.md` (`tc-repair-equivalence`)
- Archived RFC 21
- OOPSLA 2024 §3.6: https://arxiv.org/abs/2403.04651
