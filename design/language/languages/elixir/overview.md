# Elixir

> A dynamically typed functional language on the Erlang virtual machine (the BEAM), built around one idea: a program is millions of tiny isolated **processes** that share nothing, talk by message, and are restarted by **supervisors** when they fail. A hygienic macro system and, since 2024, an inferred set-theoretic type checker sit on top.

José Valim, the Elixir core team and Dashbit · first release 2012 (v1.0 2014) / **v1.20.5** stable (2026-10-29), v1.21.0-rc.0 (2026-11-30) · runs on Erlang/OTP 27–29 (BEAM bytecode, JIT on x86-64 and AArch64) · production-mature; the type system infers and warns, user-written type signatures have **not shipped**

Snippets are labelled **(real)** when copied or lightly abridged from the cited source and **(sketch)** when written for this page and not compiled. The research behind every claim is in the pages linked at the end.

## The pitch in one program

A counter held by a process, hammered by 10,000 concurrent callers, crashed on purpose, and restarted by its supervisor. **(sketch; `GenServer`, `Supervisor`, `Task.async_stream` APIs real)**

```elixir
defmodule Counter do
  use GenServer                                     # macro: injects child_spec/1 and defaults

  def start_link(n), do: GenServer.start_link(__MODULE__, n, name: __MODULE__)
  def bump(by \\ 1), do: GenServer.call(__MODULE__, {:bump, by})   # send + wait for reply

  @impl true
  def init(n), do: {:ok, n}                         # runs inside the new process

  @impl true
  def handle_call({:bump, by}, _from, n) when is_integer(by),      # pattern + guard
    do: {:reply, n + by, n + by}                    # {reply, new state}
end

{:ok, _sup} = Supervisor.start_link([{Counter, 0}], strategy: :one_for_one)

1..10_000                                           # 10,000 callers, each its own process,
|> Task.async_stream(fn _ -> Counter.bump() end, max_concurrency: 1_000)
|> Stream.run()                                     # ...preempted fairly across all cores
Counter.bump(0)                                     #=> 10000: one process owns the state, no locks

try do
  Counter.bump(:oops)                               # no clause matches: the *server* crashes
catch
  :exit, _reason -> :caller_survives                # the caller sees an exit, not corruption
end

Process.sleep(10)
Counter.bump(0)                                     #=> 0: the supervisor restarted it from init(0)
```

The counter's state lives in one process, so 10,000 concurrent callers need no lock; each caller is itself a process with its own heap, and the runtime preempts them all on every core. The bad request killed only the server process: its heap was freed in one step, the supervisor noticed through a link and started a fresh one. The fault was contained by the runtime's structure. The program contains no `try` around the server's logic and no retry loop.

## What makes it different

### Concurrency is processes that share nothing

A process is a green thread with its own heap, mailbox and garbage collector (about 2.6 KB when spawned). `send` copies the message into the receiver; `receive` picks the first message matching a pattern. **(real, Elixir getting-started "Processes")**

```elixir
iex> parent = self()
iex> spawn(fn -> send(parent, {:hello, "world"}) end)
iex> receive do
...>   {:hello, msg} -> msg
...>   {:world, _msg} -> "won't match"
...> after
...>   1_000 -> "nothing after 1s"
...> end
"world"
```

What the runtime did: ran the function on a scheduler thread, preempted it after 4,000 reductions (roughly function calls) if it ran long, and garbage-collected each process separately, so there is no global pause and no data race on any value. → [runtime](runtime.md#2-schedulers-reductions-and-preemption), [memory](memory.md)

### Failure is handled by structure: links, monitors, supervisors

"Let it crash": code handles the errors it expects; a **supervisor** (a process that starts children in order and restarts them by a strategy) handles the rest. A **link** propagates a crash between two processes; a **monitor** only reports it. **(real, `Supervisor` moduledoc, abridged)**

```elixir
children = [
  MyApp.Repo,                              # started first
  {Phoenix.PubSub, name: MyApp.PubSub},
  MyAppWeb.Endpoint                        # started last, stopped first
]
Supervisor.start_link(children, strategy: :one_for_one)
# :one_for_all   - one crash restarts every child
# :rest_for_one  - restarts the crashed child and everything started after it
# max_restarts: 3 in max_seconds: 5, then the supervisor itself exits and its parent decides
```

What the runtime did: started children in list order, shut them down in reverse with a 5-second budget each, then `:kill`. This is Effect's `Layer` + `Scope` ordering plus a restart policy, but the dependencies between children are not typed. → [effects](effects.md#4-supervision-trees-lifecycle-as-structure)

### Pattern matching drives everything

`=` is a match, not an assignment. Functions are lists of clauses tried in order, each with a pattern and an optional guard (`when`), and data flows left to right with `|>`. **(sketch)**

```elixir
def area({:circle, r}), do: 3.14159 * r * r
def area({:rect, w, h}) when w > 0 and h > 0, do: w * h

{:ok, contents} = File.read("a.txt")       # crashes with MatchError on {:error, _}

"  Hello World  "
|> String.trim()
|> String.split()
|> Enum.map(&String.downcase/1)             #=> ["hello", "world"]

with {:ok, user} <- fetch_user(id),         # happy path; the first non-match falls out
     {:ok, order} <- place_order(user, cart) do
  {:ok, order}
end
```

What the runtime rejected: a call with no matching clause raises `FunctionClauseError` in the calling process. Sum types are a convention of atom-tagged tuples (`{:ok, v}` / `{:error, reason}`), not declarations.

### Types are inferred from patterns and guards, with no annotations

Since v1.17 the compiler checks code with **gradual set-theoretic types**: a type is a set of values, combined with `or`, `and` and `not`; every atom is its own type; `dynamic()` marks values it cannot know. In v1.20 it infers every construct and reads guards as type tests. **(real, `CHANGELOG-1.20`)**

```elixir
# lib/user.ex                                 # lib/calls_user.ex
defmodule User do                             defmodule CallsUser do
  def name(%{name: name}), do: name             def calls_name, do: User.name(%{})
end                                           end
```

```text
warning: incompatible types given to User.name/1:

    User.name(%{})

given types:

    %{name: not_set()}

but expected one of:

    dynamic(%{..., name: term()})
```

What the compiler did: inferred `User.name/1`'s domain from its pattern, inferred the literal's type, and found them disjoint. It inserts no runtime checks; it stays sound by counting the checks the VM already does ("strong arrows"). Users cannot yet write a signature. → [type-system](type-system.md#7-gradual-typing-dynamic-strong-arrows-safe-erasure)

### The syntax is macros over a data AST

Every expression quotes to plain data: `{name, metadata, args}`. `if`, `def`, `defmodule` and `|>` are macros in the standard library, so libraries ship compile-time DSLs that look like the language. **(real, "Quote and unquote" and "Macros" guides; `Ecto.Query` moduledoc; abridged)**

```elixir
iex> quote do: sum(1, 2, 3)
{:sum, [], [1, 2, 3]}
iex> quote do: x
{:x, [], Elixir}                           # a variable: the third element is its context

defmacro macro_unless(clause, do: expression) do
  quote do
    if(!unquote(clause), do: unquote(expression))   # arguments arrive unevaluated, as AST
  end
end

# Ecto: a macro escapes the query into data at compile time; ^ marks runtime values
from u in "users", where: u.age > ^age, select: u.name
```

What the compiler did: expanded macros hygienically (a macro's variables cannot clash with the caller's) and only where the caller explicitly `require`d or `import`ed them. → [metaprogramming](metaprogramming.md)

### Binaries are matched bit by bit

The **bit syntax** constructs and destructures bytes with sizes, types, signedness and endianness in the pattern itself. **(sketch; segment syntax real, from `Kernel.SpecialForms.<<>>/1`)**

```elixir
def parse(<<version::4, ihl::4, _tos, total_len::16, _::binary-size(4),
            ttl, proto, _csum::16, src::binary-size(4), dst::binary-size(4),
            rest::binary>>) do
  %{version: version, header_words: ihl, length: total_len, ttl: ttl,
    protocol: proto, src: src, dst: dst, payload: rest}
end

<<"GET ", path::binary>> = "GET /index.html"     # string prefix match
```

What the runtime did: matched an IPv4 header without copying (`rest` is a sub-binary pointing into the original), failing the clause if the bytes do not fit. This is why the BEAM is used for protocol stacks.

### One system across many machines, upgraded while it runs

`send`, links and monitors work unchanged between connected nodes; a closure crosses the wire as (module, function index, module hash, captured values). A remote shell attaches to a production node. **(real, FLAME moduledoc, abridged)**

```elixir
FLAME.call(MyApp.FFMpegRunner, fn ->
  path = "#{vid.id}_720p.mp4"
  System.cmd("ffmpeg", ~w(-i #{vid.url} -s 720x480 -c:a copy #{path}))   # runs on a fresh machine
  {:ok, path}                                                              # booted from the same image
end)
```

What the runtime did: serialized the closure by reference to code both nodes have, ran it remotely, and linked it to the caller. A module can also be reloaded while running, with two versions live at once. Mix releases deliberately do not support hot upgrades. → [runtime](runtime.md#5-distribution-and-what-a-serialized-closure-is)

### What surprises newcomers

Variables rebind but data never mutates; `^` pins an existing value in a pattern; `'abc'` is a list of code points, not a string. Atoms are never garbage-collected. **(sketch)**

```elixir
x = 1
x = 2                     # rebinding: a new variable named x; the old 1 is untouched
{^x, y} = {2, :ok}        # ^x means "equal to the current x", not "bind x"
"héllo" <> rest = "héllo!"  # strings are UTF-8 binaries; <> is binary concat (and a prefix pattern)
~c"abc" == [97, 98, 99]   # charlists are Erlang's strings; single quotes are deprecated (1.17)
String.to_atom(input)     # atom-table exhaustion bug; 1.21 (rc) soft-deprecates it for to_unsafe_atom
```

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Fault isolation: a crash or leak stays in one process | Per-process heaps, copy-on-send, links and supervisors | Every message is a copy; data placement is an architecture decision |
| Low, predictable latency under load | Preemptive scheduling by reductions, per-process GC | Raw sequential speed below native languages; CPU work goes to NIFs (native code with no isolation) |
| Millions of concurrent connections (Phoenix channels, LiveView) | Processes cost about 2.6 KB | Unbounded mailboxes; back-pressure is a library (GenStage) |
| Compile-time DSLs that read like the language | Macros over a uniform data AST | Every macro use is a compile-time dependency; injected code is invisible |
| Type warnings on untyped code, with no false alarms on dynamic code | Inferred set-theoretic types, `dynamic()` as a bounded range | No way to state a contract yet; typespecs are a second notation |
| Distribution and live introspection built in | Location-transparent pids, remote shells, tracing | A cluster is fully trusted; closures need the identical module version |
| One toolchain: Mix, ExUnit, formatter, IEx, docs | Shipped in the language repository | Official language server (Expert) still alpha |

## Where it falls short

- No user-written type signatures, typed structs, parametric or recursive types yet; inference is "best-effort" with documented false positives. → [type-system](type-system.md#8-the-type-language-in-detail)
- Messages and mailboxes are untyped; a protocol error shows up as an unmatched message or a timeout. → [effects](effects.md#10-what-is-absent)
- Cancellation is killing a process; `after` blocks do not run on `:kill`. → [effects](effects.md#6-timeouts-and-cancellation)
- Memory exhaustion is still possible: one process's heap or mailbox, binary leaks through small slices, and the never-collected atom table. → [memory](memory.md#13-what-can-still-go-wrong)
- NIFs run in the VM's address space; one native crash takes down the node. → [runtime](runtime.md#7-ffi-nifs-ports-rustler)
- Macros see syntax, not types: Ecto checks fields only at run time, LiveView only literal attributes. → [metaprogramming](metaprogramming.md#14-limits-and-costs)
- No proofs or contracts; verification is Dialyzer, property tests and model checking. → [verification](verification.md)
- No official JavaScript or Wasm target for Elixir itself. → [runtime](runtime.md#8-targets)

## Try reading this

A rate limiter: an ETS table (a shared in-memory table owned by a process) counts hits per key per window, a `GenServer` owns it and sweeps it, and a test checks it. Typical texture: `@moduledoc`, typespecs, `with`, guards, a supervisor child, ExUnit. **(sketch; APIs real)**

```elixir
defmodule MyApp.RateLimiter do
  @moduledoc "Fixed-window rate limiting backed by ETS."
  use GenServer
  require Logger

  @table __MODULE__
  @window_ms :timer.minutes(1)

  @type key :: String.t() | {atom(), term()}

  def start_link(opts), do: GenServer.start_link(__MODULE__, opts, name: __MODULE__)

  @doc "Returns `:ok` or `{:error, :rate_limited}` for `key` in the current window."
  @spec hit(key(), pos_integer()) :: :ok | {:error, :rate_limited}
  def hit(key, limit) when is_integer(limit) and limit > 0 do
    window = current_window()
    count = :ets.update_counter(@table, {key, window}, 1, {{key, window}, 0})

    if count <= limit, do: :ok, else: {:error, :rate_limited}
  end

  @impl true
  def init(_opts) do
    :ets.new(@table, [:named_table, :public, :set, write_concurrency: true])
    Process.send_after(self(), :sweep, @window_ms)
    {:ok, %{}}
  end

  @impl true
  def handle_info(:sweep, state) do
    # match spec: delete {{_key, window}, _count} rows whose window is older than now
    spec = [{{{:_, :"$1"}, :_}, [{:<, :"$1", current_window()}], [true]}]
    removed = :ets.select_delete(@table, spec)
    Logger.debug("rate limiter swept #{removed} entries")
    Process.send_after(self(), :sweep, @window_ms)
    {:noreply, state}
  end

  defp current_window, do: div(System.system_time(:millisecond), @window_ms)
end

defmodule MyApp.RateLimiterTest do
  use ExUnit.Case, async: true

  setup do
    start_supervised!(MyApp.RateLimiter)
    :ok
  end

  test "allows up to the limit, then refuses" do
    for _ <- 1..3, do: assert(MyApp.RateLimiter.hit("ip:1", 3) == :ok)
    assert {:error, :rate_limited} = MyApp.RateLimiter.hit("ip:1", 3)
  end
end
```

Things to notice: Erlang modules are called as atoms (`:ets`, `:timer`); match specifications (`[{{...}, [guards], [result]}]`) are Erlang's data-encoded queries; `start_supervised!` ties the process to the test, which runs in its own process.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct, the quoted AST, sigils, bit syntax, typespecs and the new type notation, and the Erlang syntax Elixir readers meet |
| [assessment](assessment.md) | Status as of 2026-12-20, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Values, guards, typespecs and Dialyzer, the set-theoretic type system in detail with real warnings, roadmap, TypeScript comparison |
| [metaprogramming](metaprogramming.md) | quote/unquote, hygiene, compile-time module bodies, `use` and hooks, protocols, sigils, Ecto, verified routes, HEEx, Nx `defn`, dependency tracking |
| [effects](effects.md) | Processes, links, monitors, supervision vs Layers, GenServer/Task, errors, cancellation, back-pressure, Oban, FLAME |
| [runtime](runtime.md) | Compilation pipeline, BeamAsm JIT, schedulers, distribution and closures on the wire, hot code loading, NIFs, targets |
| [memory](memory.md) | Per-process heaps and GC, message copying, refcounted binaries, literals, ETS, atoms, the six Rosetta tasks |
| [verification](verification.md) | Dialyzer, the type system's soundness theorems, property testing, Concuerror, TLA+ in OTP |
| [tooling](tooling.md) | Mix, Hex, ExUnit, ExDoc, formatter, Expert, IEx and remote shells, observer, Livebook, releases, compatibility policy |
