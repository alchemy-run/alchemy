# TLA+ and Quint in practice: what engineers actually specify

Extra page, unique to this folder. TLA+ has the longest public industrial record of any formal method for distributed systems, and it is the best evidence available about what infrastructure engineers will write, check and maintain. The pattern across AWS, MongoDB, Microsoft and Informal Systems is consistent: engineers specify replication, consensus, consistency and concurrency *designs* (not code), check *safety invariants* on *small fixed instances*, rarely check liveness, rarely prove anything, learn the language in two to three weeks, and then struggle for years with keeping the spec connected to the implementation. The 2025–2026 evidence adds that LLMs can now draft specs and test glue, that they still fail most benchmarks for correct specs, and that the deterministic checkers are what make their output trustworthy. Back to [overview](overview.md). Techniques mentioned here are explained on [verification](verification.md).

---

## AWS (2014/2015)

"Use of Formal Methods at Amazon Web Services" (Newcombe, Rath, Zhang, Munteanu, Brooker, Deardeuff; tech report 2014, CACM 2015) is the founding document. Its table (real, from the report):

| System | Components | Line count (excl. comments) | Benefit |
| --- | --- | --- | --- |
| S3 | Fault-tolerant low-level network algorithm | 804 PlusCal | Found 2 bugs. Found further bugs in proposed optimizations |
| S3 | Background redistribution of data | 645 PlusCal | Found 1 bug, and found a bug in the first proposed fix |
| DynamoDB | Replication & group-membership system | 939 TLA+ | Found 3 bugs, some requiring traces of 35 steps |
| EBS | Volume management | 102 PlusCal | Found 3 bugs |
| Internal distributed lock manager | Lock-free data structure | 223 PlusCal | Improved confidence. Failed to find a liveness bug as we did not check liveness |
| (same) | Fault tolerant replication and reconfiguration algorithm | 318 TLA+ | Found 1 bug. Verified an aggressive optimization |

Other numbers and claims (real quotes):

- Scale of use: "So far we have used TLA+ on 10 large complex real-world systems... We now have 7 teams using TLA+".
- Learning: "Engineers from entry level to Principal have been able to learn TLA+ from scratch and get useful results in 2 to 3 weeks, in some cases just in their personal time on weekends and evenings".
- The DynamoDB bug: "the shortest error trace exhibiting the bug contained 35 high level steps... The bug had passed unnoticed through extensive design reviews, code reviews, and testing".
- Hardware: "a cluster of ten cc1.4xlarge EC2 instances, each with 8 cores plus hyperthreads, and 23 GB of RAM".
- Pitch: engineers "more readily grasp the concept and practical value of TLA+ if we dub it: Exhaustively testable pseudo-code"; "We initially avoid the words 'formal', 'verification', and 'proof'".
- PlusCal vs TLA+: "engineers often find it easier to begin with PlusCal"; "in other cases, the additional flexibility of plain TLA+ has been very useful".
- Why not Alloy: "we could not find a practical way in Alloy to represent rich data structures such as dynamic sequences containing nested records".
- The code gap: "How do we know that the executable code correctly implements the verified design? The answer is that we don't."
- A use beyond bugs: specs gave "enough understanding and confidence to make aggressive performance optimizations without sacrificing correctness".

## AWS (2024/2025)

"Systems Correctness Practices at Amazon Web Services" (Brooker, Desai; ACM Queue 22(6), 2024; CACM 68(6), 2025). The full text was not reachable for this page (HTTP 403); the following is from search-result excerpts and secondary summaries, so treat it as unverified detail. It covers about fifteen years: TLA+, the P language (communicating state machines, closer to how AWS engineers think about microservices), PObserve (2023; checks structured production and test logs against P specs after the fact, i.e. trace validation), property-based testing (S3 ShardStore), deterministic simulation (a single-threaded simulator controlling scheduling, timing and message order), fuzzing, and formal proofs for security boundaries. The excerpts say TLA+'s learning curve was a barrier as adoption spread beyond the first teams. P is covered in its own folder ([P overview](../p/overview.md)).

The direction of travel at AWS is away from "a separate spec checked once" and toward models that run continuously against logs and simulations.

## MongoDB (2020)

"eXtreme Modelling in Practice" (Davis, Hirschhorn, Schvimer; PVLDB 13(9), 2020) tried two ways to keep a TLA+ spec and code in conformance.

**Model-based trace checking (MBTC) on the server's Raft-based replication: abandoned.** Effort table (real):

| Task | Effort | Lines of code |
| --- | --- | --- |
| Event tracing | 4 weeks | 570 C++ |
| Update RaftMongo.tla | 3 weeks | 252 TLA+ |
| Python post-processor | 3 weeks | 484 Python |
| Total | 10 weeks | |

"The effort to implement MBTC proved so costly, we abandoned the project after 10 weeks of engineering effort. We faced complexities with concurrency and locking, discrepancies between our models and implementation, and incomplete support in TLC." The root cause: "the MongoDB Server is hundreds of thousands of lines of code; the replication protocol alone is tens of thousands of lines. Any close correspondence with the MongoDB Server's implementation would have made the specification overly complicated for its purpose, and likely it would have inflated the state space beyond what is feasible to model-check." Making the spec closer to the code grew it "from 42,034 states to 371,368, and model-checking time from 2 seconds to 14 minutes". They also estimated "the marginal cost of checking each additional specification would approach the cost of the first".

**Model-based test-case generation (MBTCG) on Realm Sync's operational transformation: success.** "Writing the TLA+ specification took approximately 40 hours over the course of two weeks" (array OT: 795 lines of TLA+; generator 755 lines of Go; 4 weeks total). For three elements and three clients, "the Golang program generated 4,913 C++ test cases", which "covered all 86 branches (100%)", against 18 of 86 for 36 handwritten tests and 79 of 86 for ~8 million AFL executions. The spec work itself found a bug: the `ArraySwap`/`ArrayMove` merge "never terminate[s]... This issue was found to also exist in the C++ code; the bug had faithfully been transcribed from C++ to TLA+", which led to deprecating `ArraySwap`.

Their advice for the failed case, still the best guidance on trace validation: "consider logging only those state variables the implementation can access at the moment it executes a state transition", and "Bugs in post-processing could mask implementation bugs".

## Microsoft: Azure Cosmos DB and CCF

**Cosmos DB** (Hackett, Rowe, Kuppe, "Understanding Inconsistency in Azure Cosmos DB with TLA+", ICSE-SEIP 2023; abstract via search). The spec models user-observable behaviour across five consistency levels with non-atomic writes, rather than the implementation. It found two problems in the public documentation (later fixed), explained the root cause of a 28-day outage, used a refinement spec (`CosmosDBLinearizability`) to relate strong consistency to linearizability, and showed by refinement that older internal specs allow only a subset of the new spec's behaviours.

**CCF** (Howard, Kuppe, Ashton, Chamayou, Crooks, "Smart Casual Verification of the Confidential Consortium Framework", NSDI 2025). TLA+ specs bound to the C++ implementation by trace validation, run in CI: "integrated into CCF's CI pipeline so contributors can continuously validate changes". Six "subtle bugs in the design and implementation before they could impact production". The trace-validation paper adds that the CCF spec "was reverse-engineered from the source code and corrected through trace validation against the existing test suite" before model checking found "serious violations of key safety properties".

## Informal Systems and Quint users

Most Quint use is blockchain consensus and protocol design. The Quint site lists "10+ bugs found and fixed in SQLite (Turso post)" and "10 gaps found in Ethereum's SEACAST, 8 already fixed" (marketing page; the underlying posts were not read).

| Case | What was done | Reported outcome |
| --- | --- | --- |
| Malachite, Fast Tendermint (2025) | Existing Choreo spec changed by an LLM from an English design; validated with witnesses; code generated from spec diff; MBT with Quint Connect | "two small bugs in Manu's English spec in one afternoon"; ~2 days spec + ~1 week code/testing vs "a couple of months" estimated |
| Emerald | LLM-written Choreo spec + Quint Connect | Found a known issue "in less than 1 person/week"; a crash scenario run hit "a different bug in a similar scenario" |
| Alpenglow (Solana), MonadBFT | Specs written from papers | Agreement violation reproduced in a deliberately over-faulty model; message-soup refactoring "at least 3x faster" |

## What engineers specify

Across these sources:

| Pattern | Evidence |
| --- | --- |
| Replication, consensus, membership, consistency models, locks, lock-free structures, OT/CRDT merges, transaction commit | AWS table; MongoDB; Cosmos DB; CCF; every Quint case study |
| Designs and protocols, abstracted from code | MongoDB: close correspondence "would have made the specification overly complicated"; Cosmos DB modelled user-visible behaviour |
| Safety invariants, not liveness | AWS missed a liveness bug by not checking it; Quint: "In the far majority of Quint usage, writing only invariants is enough" |
| Small instances: 2–3 processes, 1–3 values, bounded logs | MongoDB 3 nodes/3 terms/3 entries; TLC models in Examples; Quint's `two_phase_commit_3` |
| Specs of hundreds of lines | AWS 102–939 lines; MongoDB 345 and 795 lines |
| Reachability checks to avoid vacuity | Quint observations; "too many Byzantine nodes" model |
| Proofs rarely | No proof reported in the AWS or MongoDB papers; TLAPS proofs mostly in academic examples; Quint's Lean path is new |

For Alchemy this is direct evidence about the Domain verifier's audience: the properties `crates/symbolic` already checks (aggregate invariants, transitions, relations, `eventually` once nothing is scheduled, reachability with `sometimes`) are the same kinds of properties these teams wrote. The difference is that Domain models *are* the code, so the effort that MongoDB spent and lost on conformance does not arise for the model itself, only for the platform underneath it.

## LLMs writing specs

| Source | Finding |
| --- | --- |
| AWS DynamoDB outage, Oct 2025 (talk, quoted by Quint) | Amazon Q helped build a TLA+ model and invariants post-incident; asked to compare model and production code, it "did show us differences that were critical and that led to this latent race condition" |
| SysMoBench (Cheng et al., arXiv 2509.23130, v3 Jan 2026) | Eleven system artifacts (Etcd and Redis Raft, ZooKeeper leader election, Asterinas spinlock, mutex, ringbuffer); graded by SANY, TLC, trace conformance and invariants; a third-party review reports that nontrivial artifacts defeated most models (scores not read) |
| TLA+-Bench (Bisharat et al., arXiv 2607.23425, v2 Dec 2026) | 1,300 specs, 342 gold; "no model produces correct specifications for a majority of the gold set"; best setting (Claude Opus 5.5, config-aware prompt) "69% pass TLC, but only 41% also have the same behaviors as their gold specification"; "A TLC pass alone therefore overstates how often LLMs write correct specifications" |
| "Can LLMs Write Correct TLA+ Specifications?" (arXiv 2606.05792) | Per search summary: 205 TLA+ Foundation specs, 30 models, best 26.6% SANY and 8.6% TLC; not opened, unverified |
| TLAPS-Bench (arXiv 2611.02849, Nov 2026) | 265 proof targets from 95 specs; best agent proved 31 of 70 (44.3%) |
| TLA+ Foundation GenAI challenge (2025) | Specula (code-to-spec) first; a TLA+-to-Rust entry third (search results only) |
| FuzzTLA (Konnov, Dec 2026) | Checkers matter more now: "a false positive... may give designers false confidence in a protocol, which an attacker's AI tool can exploit" |
| Quint (2025–2026) | Skills, Quint Studio, Quint Connect; "LLMs don't think, they translate. Quint's deterministic tools do the reasoning." |

The reading across them: LLMs are useful at translating (English → spec, spec diff → code, spec → test glue) and weak at producing a spec whose *behaviour* is right; the behaviour check needs a reference (a gold spec, the code via conformance, or human-chosen reachability witnesses). That argues for designs where the model and the code are the same artifact, and where an agent's output is judged by the deterministic engines, which is the arrangement [design §3](../../design.md#3-principles) already describes.

## Sources

- Newcombe, Rath, Zhang, Munteanu, Brooker, Deardeuff, "Use of Formal Methods at Amazon Web Services", 2014, https://lamport.azurewebsites.net/tla/formal-methods-amazon.pdf (full text via local text extraction; quotes and table)
- Brooker, Desai, "Systems Correctness Practices at Amazon Web Services", https://dl.acm.org/doi/10.1145/3729175 and https://queue.acm.org/detail.cfm?id=3712057 (403; search excerpts only)
- Davis, Hirschhorn, Schvimer, "eXtreme Modelling in Practice", PVLDB 13(9) 2020, https://arxiv.org/abs/2006.00915 (full text via local text extraction)
- Hackett, Rowe, Kuppe, ICSE-SEIP 2023, https://arxiv.org/abs/2210.13661 (abstract via search)
- Howard et al., NSDI 2025, https://arxiv.org/abs/2406.17455 (abstract)
- Cirstea, Kuppe, Loillier, Merz, https://arxiv.org/abs/2404.16075 (HTML v2)
- Quint posts in the repo: `llm_era.mdx`, `quint_connect.mdx`, `soup.mdx`, `alpenglow.mdx`; https://quint.sh/
- SysMoBench https://arxiv.org/abs/2509.23130 (abstract); TLA+-Bench https://arxiv.org/abs/2607.23425 (abstract); TLAPS-Bench https://arxiv.org/abs/2611.02849 (abstract); "Can LLMs Write Correct TLA+ Specifications?" https://arxiv.org/pdf/2606.05792 (search summary only); review https://emptysqua.re/blog/review-sysmobench/ (search summary only)
- Konnov, https://arxiv.org/abs/2612.06013 (abstract)
- `crates/symbolic/README.md` in this repo (what Domain's verifier checks)
