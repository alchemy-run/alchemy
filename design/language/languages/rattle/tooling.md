# Rattle: tooling

Crate layout, the build and CLI, incremental queries and early cutoff, build times, and the AI workflow the repo is designed around. Back to [overview](overview.md). The proof machinery is on [verification](verification.md); runtime performance on [runtime](runtime.md#6-performance). Code is quoted from `anthropics/rattle` at commit `3237c14`.

---

## 1. Crate layout

A crate keeps code, specifications and proofs apart, so a reviewer reads `src/` contracts and `specs/` and never `proofs/` (`rattle/docs/GUIDE.md`). The threat model treats this split as a security boundary ([verification](verification.md#the-adversary)).

| Path | Holds | Who reads it |
| --- | --- | --- |
| `src/*.rt` | Code + contracts (`.rs` for the Rust dialect, no contracts) | Human |
| `specs/*.antt` | The vocabulary contracts use, in AnTT | Human |
| `proofs/*.antt` | Answers to goals, loop invariants (`Invariants.antt`) | Nobody: AnTT checks them |
| `lemmas/*.antt` | Proofs other crates may import | Human, like `specs/` |
| `BUILD.bazel` | `rattle_library` / `rattle_binary`; axioms, `o3`, `proved` | Human |

```
load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(name = "sift", deps = ["@rattle//library/std"])
```

There is no package manager or registry, and a Bazel monorepo is assumed.

---

## 2. Build and CLI

```sh
bazel run //PACKAGE:NAME.dev -- --only PREFIX   # incremental: recheck what changed, print open goals
bazel build //PACKAGE:NAME                       # full verdict; prints only axioms if it passes
rattle build --unproved --watch …                # skip proofs; patches the executable in place
```

Other commands mentioned in the docs: `rattle expand ROOT --crate-name NAME --output FILE` (macro expansions, [metaprogramming](metaprogramming.md#1-macro_rules-which-may-write-contracts)), `rattle object`/`link` (trusted, no theorem), `antt report` (JSON report, [verification](verification.md#the-elaborator-seven-principles-for-predictable-automation)), and `antt-core --show NAME` (the verdict of record, [verification](verification.md#6-an-unusually-honest-soundness-record)).

### Build times and limits

| Claim / figure | Source | Status |
| --- | --- | --- |
| First build checks logic + std in ~5 min on 12 cores | `rattle/README.md` | Stated |
| Bootstrap 4–6 h, 32 GiB; rebuild from existing compiler ~45 min | `rattle/README.md` | Stated |
| Small crate `.dev` check "takes seconds" | `skills/rattle/SKILL.md` | Stated |
| AnTT step limit 50M steps per task (tactic calls get their own 10M), 8 GiB per task, 1 GiB stack per thread; Rattle can't raise it | Skill, reference, `antt/docs/primer.md` §6.2 | A real ceiling: "One of 3,000 generated functions takes over half of AnTT's step limit" |

---

## 3. Incremental queries

The driver runs the front end as engine queries, after *Build Systems à la Carte* and Salsa's red-green scheme. The query keys show the granularity (`rattle/compiler/driver/src/query.rt`):

```rattle
pub enum Key {
    /// An input: a batch's items, and their file.
    Batch(ItemId),
    Generators,
    Imported,
    /// The engine keeps an old batch here while its items' text is the same, so moving them changes nothing.
    Text(ItemId),
    Mir(ItemId),
    Mentions(ItemId),
    Code(ItemId),
    Owners,
    MadeUp,
    // These are of one item, so that code depends on no more than it names.
    Layout(ItemId),
    Header(ItemId),
}
```

Spans count from the start of their item, "so editing another item changes no body" (`compiler/body/README.md`). Item ids are FNV hashes of paths, and "the compiler must never take two things for one because their hashes are equal" (`driver/tests/collisions/README.md`).

### Early cutoff

Early cutoff exists at three levels:

- **Front end.** Queries per batch and item (above); spans relative to their item.
- **Proofs.** "A goal lists what it uses", so editing a body re-proves that body only. Editing a law's proof doesn't recheck dependents.
- **AnTT.** Groups cached by SHA-256, validated by a trace of interface hashes plus body hashes of only what was unfolded ([verification](verification.md#6-an-unusually-honest-soundness-record)).

Definitions are shut by default "so that they are not unexpectedly unfolded in such a way as to inhibit caching" ([verification](verification.md#opacity-is-sealing)). That is the same early cutoff idea as our `sig_hash` ([§13.1](../../design.md#131-identity)), done at the type-theory level. Neither AnTT's Bazel-level cutoff nor a package format is built (`antt/docs/packaging.md`).

---

## 4. The AI workflow

The repo ships two Agent Skills (`skills/rattle/SKILL.md`, `skills/antt/SKILL.md`, each with `references/`), and `AGENTS.md` tells an agent to read them before writing any `.rt` or `.antt`. The skills are terse, rule-dense and anti-hallucination:

```md
## The loop
1. Write the spec, the code and its contracts. Put the default tactic's line in `proofs/Lib.antt`.
2. … run `bazel run //PACKAGE:NAME.dev` … A small crate takes seconds, so run it after each edit.
3. The output names each open goal, the facts that it may use, and the text to paste. Never guess a name: copy it.
4. Give every loop its invariant first. Then see what the tactic leaves.
5. For each goal that is left, ask whether it is true from the printed facts. If not, strengthen an
   invariant or a callee's `ensures`, since a caller never sees a body. …
6. You are done when `bazel build` exits with 0.

Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`,
`unproved` or `axioms`, unless you were asked to.
```

The division of labour:

| Human | Agent | Machine |
| --- | --- | --- |
| Contracts in `src/`, definitions in `specs/`, `BUILD.bazel` axioms | Code, `proofs/`, `Invariants.antt`, lemmas | AnTT checks; the threat model treats `proofs/` as adversarial |

Supporting pieces:

- A **"Habits to drop"** table mapping Lean/Agda syntax to AnTT (`by omega` → `omega`, `rfl` → `refl`, `∧` → `×`, `p.1` → `p.0`), because "Lean and Agda habits give wrong text often".
- **`references/large.md`**, a methodology for fast code under a simple spec: "Run, test and time before proving … Write the plain version first … Keep heuristics out of the proof … Finish by planting bugs."
- **`references/errors.md`**, a symptom → cause → fix table for some 40 messages.
- AnTT's elaborator side of the same stance (habits table in `habits.rs`, paste-back terms, 200-byte messages) is on [verification](verification.md#the-elaborator-seven-principles-for-predictable-automation).

### Demos: plain, then fast, same contract

The demos follow the "plain version, then fast version, same contract" recipe. zlib has three implementations (lean-zip translation, faster, AVX-512 assembly) against one ~500-line reference decoder. The ray tracer has a direct implementation and a SIMD+BVH+threads one, both refining an idealized spec over the reals that is itself proved to converge to the rendering equation.

```rattle
// rattle/examples/zlib/zip/src/lib.rt
pub fn decompress(stream: &[u8], out: &mut [u8]) -> Result<usize, Error>
    ensures {
        elim result [
          | Ok n ↦ (n ≤ length out.new) × (twin.decode stream.now ≡ Some (take n out.new))
          | Err Error.Invalid ↦ twin.decode stream.now ≡ None
          | Err Error.TooSmall ↦ (all : List ℕ) → twin.decode stream.now ≡ Some all → length out.new < length all
        ]
    }
```

The compressor shows how to keep heuristics out of the proof. It can emit output only through `Blocks::repeat`, whose `requires next { specs.IsMatch … }` forces each token to describe the next bytes of the input. So "A poor heuristic can then produce a larger stream, but never a wrong one" (`examples/zlib/README.md`). Formalizing the ray tracer found real scene bugs: z-fighting, and 675 white-reflecting shapes in the demo scenes. A proved `ordinary` checker now gates rendering.

The repo's own warning against over-reading demos: several test programs' claims are vacuous. "a `main` that does nothing and exits with 0 meets their claims" for `cp/named`, `replace` and others. Each program has "must not prove" variants, and "A variant shows where a proof gets stuck, not that there is none" (`tests/programs/README.md`).

---

## What we take

- **Agent Skills as first-class release artefacts.** A loop, a "habits to drop" table and a symptom → fix table. Our language should ship its skill with the compiler.

## What we leave

No tooling-specific items; see the other pages.

## Sources

- `rattle/docs/GUIDE.md`, `rattle/README.md`, top-level `README.md`, `AGENTS.md`
- `skills/rattle/SKILL.md`, `skills/rattle/references/*` (`large.md`, `errors.md`), `skills/antt/SKILL.md`
- `rattle/compiler/driver/src/query.rt`, `compiler/body/README.md`, `driver/tests/collisions/README.md`
- `antt/docs/packaging.md`, `antt/docs/primer.md` §6.2
- `rattle/examples/zlib/README.md`, `examples/zlib/zip/src/lib.rt`, `examples/ray_tracer/README.md`, `tests/programs/README.md`
- Full list and coverage notes: [overview](assessment.md#sources)
