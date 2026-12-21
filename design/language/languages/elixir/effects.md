# Elixir: effects, errors, concurrency

Back to [overview](overview.md).

Elixir has no effect system: any function may do I/O, send messages, raise, throw or exit, and nothing in its type says so. What it has instead is a **runtime structure** for effects: every effectful thing is a **process** (an isolated green thread with a mailbox), failures travel as **exit signals** along **links** and as `:DOWN` messages to **monitors**, and **supervisors** start, stop and restart processes in a declared order. This page shows that structure, compares it with effect-ts fibers, `Scope` and `Layer` (what Alchemy uses), and ends with two ways BEAM code outlives or leaves its process: durable jobs (Oban) and closures shipped to another machine (FLAME).

## 1. Processes and messages

`spawn` runs a function in a new process; `send` never blocks; `receive` searches the mailbox for the first message matching any clause, with an optional `after` timeout. **(real, getting-started "Processes")**

```elixir
iex> send(self(), {:hello, "world"})
iex> receive do
...>   {:hello, msg} -> msg
...>   {:world, _msg} -> "won't match"
...> end
"world"

iex> receive do
...>   {:hello, msg}  -> msg
...> after
...>   1_000 -> "nothing after 1s"
...> end
"nothing after 1s"
```

**Selective receive** (skipping messages that do not match) is the BEAM's synchronization primitive: a request/response is "send a request tagged with a fresh reference, then receive only messages carrying that reference". The compiler optimizes this case so `receive` skips messages that arrived before the reference was made (efficiency guide; [runtime](runtime.md#2-schedulers-reductions-and-preemption)). A mailbox is unbounded; a slow receiver with a selective `receive` over a long queue is a classic performance bug.

State lives in a process's recursion: **(real, same guide)**

```elixir
defmodule KV do
  def start_link do
    Task.start_link(fn -> loop(%{}) end)
  end

  defp loop(map) do
    receive do
      {:get, key, caller} ->
        send(caller, Map.get(map, key))
        loop(map)
      {:put, key, value} ->
        loop(Map.put(map, key, value))
    end
  end
end
```

## 2. Links, monitors, exit signals

A **link** is bidirectional: when one linked process exits abnormally, the other receives an exit signal and dies too, unless it **traps exits** (`Process.flag(:trap_exit, true)`), in which case the signal arrives as a `{:EXIT, pid, reason}` message. A **monitor** is unidirectional and never kills: the watcher gets `{:DOWN, ref, :process, pid, reason}`. **(real, getting-started "Processes")**

```elixir
iex> spawn(fn -> raise "oops" end)
#PID<0.58.0>
[error] Process #PID<0.58.00> raised an exception
** (RuntimeError) oops

iex> spawn_link(fn -> raise "oops" end)
** (EXIT from #PID<0.41.0>) evaluator process exited with reason: an exception was raised:
    ** (RuntimeError) oops
```

> Elixir processes are isolated and don't share anything by default. Therefore, a failure in a process will never crash or corrupt the state of another process. Links, however, allow processes to establish a relationship in case of failure.

Armstrong's thesis states the requirements these primitives answer: "R2. Error encapsulation — Errors occurring in one process must not be able to damage other processes", "R3. Fault detection — It must be possible to detect exceptions both locally … and remotely", "R4. Fault identification — We should be able to identify why an exception occurred". The same signals work across nodes; a lost connection is reported as the exit reason `:noconnection` (the thesis notes "we might receive a message informing us that a process has died, when in fact a network error has occurred").

OTP 23.3 replaced the link protocol between nodes; Ericsson model-checked the new protocol in TLA+ (`erts/emulator/internal_doc/NewLinking.tla`, see [verification](verification.md#5-tla-in-the-erlang-world)).

## 3. Errors: three kinds, plus tuples

The BEAM has three exception classes: **errors** (`raise`, VM errors like `ArithmeticError`), **throws** (non-local return, `throw/catch`), and **exits** (`exit(reason)`, signals). Elixir's guide is explicit that most failures are *values*, not exceptions. **(real, "try, catch, and rescue")**

```elixir
iex> :foo + 1
** (ArithmeticError) bad argument in arithmetic expression
     :erlang.+(:foo, 1)

iex> try do
...>   raise "oops"
...> rescue
...>   e in RuntimeError -> e
...> end
%RuntimeError{message: "oops"}

iex> File.read("hello")
{:error, :enoent}
```

Conventions: `{:ok, value} | {:error, reason}` for expected failures; `fun!` variants raise. `with` chains the happy path and falls through to an `else`. **(sketch)**

```elixir
with {:ok, user} <- fetch_user(id),
     {:ok, order} <- place_order(user, cart) do
  {:ok, order}
else
  {:error, :not_found} -> {:error, :no_user}
  {:error, reason} -> {:error, reason}
end
```

| | Elixir | effect-ts |
| --- | --- | --- |
| Expected errors | `{:error, reason}` tuples, by convention; untyped (the type checker infers their shape) | `E` channel, typed, `catchTag` removes members |
| Defects | Raised exceptions, VM errors | `Effect.die`, defects in `Cause` |
| Interrupt | `exit(pid, :kill)` / `:shutdown` signals | `Fiber.interrupt`, `Cause.Interrupt` |
| Cause trees | Exit reason is one term (often a `{reason, stacktrace}`) | `Cause` keeps parallel/sequential failures |
| Recovery | Supervisor restarts the process | `retry`, `catch*`, `orElse` in the same fiber |

The design anti-patterns guide names "Exceptions for control-flow" and "Alternative return types" (options that change a function's return shape) as anti-patterns, which the type system now partly detects.

## 4. Supervision trees: lifecycle as structure

A **supervisor** is a process whose only job is to start children from **child specifications**, watch them through links, and restart them by a **strategy**. **(real, `Supervisor` moduledoc)**

> When the supervisor starts, it traverses all child specifications and then starts each child in the order they are defined.
> The shutdown process happens in reverse order. … The termination happens by sending a shutdown exit signal, via `Process.exit(child_pid, :shutdown)`, to the child process and then awaiting for a time interval for the child process to terminate. This interval defaults to 5000 milliseconds. If the child process does not terminate in this interval, the supervisor abruptly terminates the child with reason `:kill`.

| Strategy | On a child's abnormal exit |
| --- | --- |
| `:one_for_one` | Restart that child |
| `:one_for_all` | Terminate all others, restart all |
| `:rest_for_one` | Terminate and restart that child and every child started after it |

Each child spec also sets `:restart` (`:permanent`, `:transient` — only on abnormal exit, `:temporary`), `:shutdown` (`:brutal_kill`, milliseconds, `:infinity`), and `:significant` with `auto_shutdown`. A supervisor itself gives up after `max_restarts` in `max_seconds` (defaults 3 in 5) and exits, escalating to its parent. An **application** is a top-level supervision tree with a start/stop callback; a **release** boots applications in dependency order.

### Compared with effect-ts `Layer` and `Scope`

**(sketch, side by side)**

```elixir
# Elixir: application.ex
children = [
  MyApp.Repo,                                   # started first
  {Phoenix.PubSub, name: MyApp.PubSub},         # may use Repo
  MyAppWeb.Endpoint                             # started last, stopped first
]
Supervisor.start_link(children, strategy: :rest_for_one)
```

```ts
// effect-ts: a Layer graph built inside a Scope
const MainLive = EndpointLive.pipe(
  Layer.provide(PubSubLive),
  Layer.provide(RepoLive),
)
// build order follows dependencies; finalizers run in reverse when the Scope closes
```

| Concern | Supervision tree | `Layer` + `Scope` |
| --- | --- | --- |
| Start order | Declaration order in the child list | Dependency order of the Layer graph |
| Shutdown order | Reverse declaration order, per-child timeout, then `:kill` | Reverse acquisition order of finalizers; interruption is uninterruptible-region aware |
| Dependency declaration | Implicit (order + registered names); not checked | Explicit in types (`RIn`), checked by the compiler |
| Failure after start | **Restart** by strategy, with intensity limits and escalation | Not modelled; a failed service fails the program unless wrapped in `retry`/`Schedule` |
| Unit of isolation | A process with its own heap | A value in a shared heap |
| Sharing a built service | By name (`Registry`, `:global`, registered atom) | Memoized by reference in one graph |
| Distribution | Children can be on other nodes (distributed applications, `:global`) | Single process (effect `cluster` adds sharding on top) |

Neither has the other's strength: supervisors restart but do not type dependencies; Layers type dependencies but do not restart. An option for a new language is a Layer graph whose nodes carry restart strategies and shutdown budgets.

## 5. `GenServer`, `Task`, `Agent`

`GenServer` is the generic request/response server behind most state: `call` (synchronous, default 5-second timeout), `cast` (asynchronous), `handle_info` for other messages, `terminate` on shutdown when trapping exits. `Agent` is a GenServer holding one value. `Task` is a one-shot process. **(real, `Task` moduledoc)**

> `Task.async/1` … When invoked, a new process will be created, linked and monitored by the caller. … If you are using async tasks, you **must await** a reply as they are *always* sent. … Async tasks link the caller and the spawned process. This means that, if the caller crashes, the task will crash too and vice-versa.

> Tasks are processes and so data will need to be completely copied to them.

```elixir
large_data = fetch_large_data()
task = Task.async(fn -> do_some_work(large_data) end)    # copies large_data
res = do_some_other_work()
res + Task.await(task)
```

`Task.async_stream/3` maps over an enumerable with bounded concurrency (`max_concurrency`, `timeout`, `on_timeout: :kill_task`, `ordered`). `Task.Supervisor` starts tasks under a supervisor, including on other nodes (`Task.Supervisor.async({MySup, node}, fun)`).

## 6. Timeouts and cancellation

There is no cooperative cancellation token. Cancelling work means **killing its process**: `Process.exit(pid, :kill)` is untrappable; `:shutdown` lets a trapping process run `terminate/2`. Because a process owns its resources (ports, sockets, ETS tables, monitors), killing it releases them (see [memory](memory.md#9-resources-that-are-not-memory)). Timeouts are per call: `GenServer.call(pid, msg, 5_000)` exits the *caller* on timeout; `Task.await/2` exits and kills the task; `Task.yield/2` + `Task.shutdown/2` give the caller a choice.

| | Elixir | effect-ts |
| --- | --- | --- |
| Cancel a computation | Kill its process (preemptive, any time) | `Fiber.interrupt` (asynchronous, at yield points, honours uninterruptible regions) |
| Cleanup on cancel | `terminate/2` if trapping exits; linked resources die; no `finally` runs on `:kill` | Finalizers always run in reverse order |
| Structured concurrency | By convention (links, `Task.async` linking both ways, supervisors) | Built in (`forkChild` lifetimes) |
| Timeout of a region | Only around a message wait | `Effect.timeout` on any effect |

1.21 fixed `Task.ignore/1`, `Task.await/2` and `Task.await_many/2` leaving late replies in the caller's mailbox when they exit (`CHANGELOG-1.21`): stray messages after cancellation are the BEAM's version of a leaked fiber.

## 7. Back-pressure

Messages are unbounded, so back-pressure must be built. **GenStage** makes consumers ask for a number of events. **(real, GenStage 1.3.2 moduledoc)**

> Once demand arrives, the producer will emit events, never emitting more events than the consumer asked for. … A consumer must never receive more data than it has asked for from any given producer stage.

```elixir
defmodule A do
  use GenStage
  def start_link(number), do: GenStage.start_link(A, number)
  def init(counter), do: {:producer, counter}
  def handle_demand(demand, counter) when demand > 0 do
    events = Enum.to_list(counter..counter+demand-1)
    {:noreply, events, counter + demand}
  end
end
```

**Broadway** builds batching, acknowledgement and rate limiting for SQS, Kafka, RabbitMQ and Pub/Sub on GenStage (not read in detail for this page). Inside one process, `Stream` is lazy enumeration without concurrency.

## 8. Durable execution: Oban

Processes die with their node; durable work goes to a database. **Oban** stores jobs in PostgreSQL, MySQL or SQLite, so they survive crashes and can be enqueued in the same transaction as other writes. **(real, Oban README, `main`)**

```elixir
defmodule MyApp.MailerWorker do
  use Oban.Worker, queue: :mailers

  @impl Oban.Worker
  def perform(%Oban.Job{args: %{"email" => email} = _args}) do
    _ = Email.deliver(email)
    :ok
  end
end

%{email: %{to: "foo@example.com", body: "Hello from Oban!"}}
|> MyApp.MailerWorker.new()
|> Oban.insert()
```

Args are JSON (string keys on the way back), so a job references code by **module name** and data by value; it is not a serialized closure. Oban Pro adds workflows (DAGs of jobs) commercially (not read). Compared with effect `workflow` or Cloudflare Workflows, Oban is at-least-once job execution with retries and uniqueness, not a replayed journal of steps.

## 9. FLAME: shipping a closure to another machine

FLAME ("Fleeting Lambda Application for Modular Execution", Fly.io/Chris McCord, 0.5.4, 2026-08-05) runs an anonymous function on an ephemeral copy of the application. **(real, `FLAME` moduledoc)**

```elixir
def resize_video_quality(%Video{} = vid) do
  FLAME.call(MyApp.FFMpegRunner, fn ->
    path = "#{vid.id}_720p.mp4"
    System.cmd("ffmpeg", ~w(-i #{vid.url} -s 720x480 -c:a copy #{path}))
    VideoStore.put_file!("videos/#{path}", path)
    {1, _} = Repo.update_all(from v in Video, where v.id == ^vid.id, set: [file_720p: path])
    {:ok, path}
  end)
end

children = [
  {FLAME.Pool, name: MyApp.FFMpegRunner, min: 0, max: 10, max_concurrency: 5, idle_shutdown_after: 30_000}
]
```

> Using Elixir and Erlang's built-in distribution features, entire function closures, including any state they close over, can be sent and executed on a remote node … Repo calls Just Work because the new node booted your entire application.

How it works, from the source:

1. The backend boots a machine running **the same image** (`FLAME.FlyBackend` defaults `:image` to `System.get_env("FLY_IMAGE_REF")`, "the image of your running app") with `FLAME_PARENT` encoding the parent's pid and a reference.
2. The child connects back over Erlang distribution and starts the app; `FLAME.Parent.get/0` lets `application.ex` skip the web endpoint and shrink the DB pool there.
3. `remote_spawn_monitor` calls `Node.spawn_monitor(runner_node, func)`: the closure is encoded in the external term format (module, function index, MD5 of the module, captured values) and run on the child.
4. The caller is **linked** by default, so if the caller dies the remote work is killed; `link: false` lets it finish within the runner's `shutdown_timeout`.
5. Optional `code_sync` streams `.beam` files and paths to the runner for dev setups where the image differs from the parent's code.

Limits that follow from the closure format ([runtime](runtime.md#5-distribution-and-what-a-serialized-closure-is)):

| Limit | Why |
| --- | --- |
| The runner must run the same module version | A local fun names its module's MD5; a different loaded version yields `badfun` |
| Captured values are copied | Large captures (or accidental ones) cost network and memory; refc binaries are sent whole |
| Captured pids, refs, ports stay pointers to the parent node | They work over distribution but are not resources on the runner |
| The whole app boots per runner | Cold start is a node boot (seconds), amortized by pools and `idle_shutdown_after` |
| Trust | Distribution assumes full trust between nodes (a shared cookie gives remote code execution) |

This is the strongest existing example of "serialized closures shipped at run time" in a production ecosystem, and it works because code identity is "same image" rather than per-function hashing. Compare [Unison](../unison/runtime.md#serialization-of-values-and-closures) (closures by content hash) and [Wing phases](../wing/phases.md) (closures compiled to deployable bundles at deploy time).

## 10. What is absent

No effect types, no handlers or continuations (`receive` is the only suspension point; there is no `resume`), no typed messages, no compile-time knowledge of which processes a function talks to. The type-system papers list "typing processes with behavioral types … adapting the theory of Mailbox Types" as longer-term research.

## What to take / what to leave (options)

| Option | Cost |
| --- | --- |
| Processes as the unit of failure, with isolation enforced by the runtime | Every interaction is a copy and an async message |
| Links + monitors + supervisors: failure detection and restart as library structure | Restart correctness depends on idempotent `init` and on not losing in-flight messages |
| Ordered start / reverse shutdown with per-child budgets | Order is a list, not a checked dependency graph |
| Kill-based cancellation | Simple and total, but no cleanup on `:kill`; long-running NIFs cannot be killed promptly |
| Closures shipped to a clone of the app (FLAME) | Requires identical code on both sides and a fully trusted network |
| Durable jobs referencing code by name, data as JSON (Oban) | No closures, no replay; versioning of `perform` is manual |
| Leave: untyped mailboxes and selective receive as the main protocol tool | Protocol errors appear as unmatched messages and timeouts |

## Questions it raises

- A Layer graph with supervisor semantics: should restart strategies, intensity limits and shutdown budgets be part of a Layer's type or its runtime configuration?
- Can effect rows replace links for *structured* failure propagation while keeping process isolation for memory?
- FLAME's model is "ship a closure to the same binary". Is that enough for Alchemy's three stages, or must closures be portable across versions (content-addressed per function)?
- Should message protocols be typed by the set-theoretic types of `receive` patterns (the papers' "potentially accepted type" as a mailbox interface)?

## Sources

- Elixir guides (`main`), read in full: `getting-started/processes.md`, `try-catch-and-rescue.md`; `mix-and-otp/genservers.md`, `supervisor-and-application.md`, `dynamic-supervisor.md`, `task-and-gen-tcp.md`, `config-and-distribution.md`; `anti-patterns/process-anti-patterns.md`, `design-anti-patterns.md`.
- `lib/elixir/lib/supervisor.ex` (start/shutdown, strategies, shutdown values) and `lib/elixir/lib/task.ex` (async/await, copying) moduledocs.
- Armstrong thesis (2003) §2.4–2.5: COPL characteristics and requirements R1–R6.
- GenStage 1.3.2 docs: https://gen-stage.hexdocs.pm/GenStage.html — back-pressure quote and producer example.
- Oban README (`main`): https://github.com/oban-bg/oban — worker and insert example, engines, transactional enqueue.
- FLAME `main` (0.5.4): https://github.com/phoenixframework/flame — `lib/flame.ex` moduledoc, `lib/flame/backend.ex`, `fly_backend.ex` (image, `FLAME_PARENT`, `Node.spawn_monitor`), `code_sync.ex`, `CHANGELOG.md`.
- Erlang/OTP `erts/emulator/internal_doc/NewLinking.tla` header.
- `CHANGELOG-1.21`: Task late-reply fix, `Process.exit/2` change.
- Castagna, Duboc, Valim (2024) §7 "Message-passing" future work.
- Not read: Broadway documentation, Oban Pro, `GenServer` moduledoc in full (behaviour summarized from the Mix and OTP guides).
