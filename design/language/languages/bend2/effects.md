# Bend 2: effects

`IO` as a library monad, `do`-blocks, foreign effects and affine handles. Back to [overview](overview.md). Name-directed `do` desugaring is also covered on [metaprogramming](metaprogramming.md#name-directed-sugar).

---

## IO via do-blocks

`IO(A)` is not a primitive. It is a continuation over a three-constructor request type, defined in Base:

```python
type IO.OP<-R: Type> is Type:
  Emit{value: R}
  Halt{code: U32, message: String}
  Exit{code: U32}

def IO(-A: Type) -> Type:
  @-R: Type -> @k: (A -> IO.OP<R>) -> IO.OP<R>

def IO.bind(-A: Type, -B: Type, m: IO(A), f: A -> IO(B)) -> IO(B):
  R => k => m(R, x => f(x, R, k))
```

`do M<..>:` desugars to `M.bind`/`M.pure` for any monad (`IO`, `Maybe`, `Result`, user types). Every bind is annotated.

```python
def main() -> IO(Unit):
  do IO<Unit>:
    name : String <- IO.try(String, IO.get_env("USER"))
    chan : Chan(String) <- IO.fork(String, greet(name))   # concurrent computation
    IO.print("Waiting...")
    text : String <- IO.join(String, chan)
    IO.print(text)
```

## Foreign effects

An effect is a def whose body is two imports, one per backend; the event loop (one thread, Node-like) runs host code between pure evaluations.

```python
def Clock.now() -> IO(U32):
  import "./clock.c"
  import "./clock.js"
```

```c
Term clock_now_run(Env e, Term* f, IoWork* w) {
  return (Term)(uint32_t)(io_tick() / 1000000ull);
}
static void __attribute__((constructor)) clock_now_use(void) {
  io_eff(CID(Clock.now), clock_now_run);
}
```

A proof that depends on foreign code fails the gate ([verification](verification.md#the-lawsbend--proofbend-workflow)).

## Handles

Handles (`File`, `Socket`, `Window`) are declared in Base as **laws with no constructor** of kind `Type`: opaque, unforgeable, affine. Every effect on a handle returns it beside the result, even on failure. User-defined handle types are WONTFIX for now because opening them "touches consistency". There are no algebraic effects or handlers: IO is a fixed monad plus foreign calls, and proofs never see host code. (`Chan(A)`, by contrast, is a `Data` law: shareable and ref-counted; see [type-system](type-system.md#what-cannot-be-shared).)

## What we leave

- **IO as a fixed monad with foreign imports.** We need algebraic effects with handlers and rows ([§7](../../design.md#7-effects-errors-handlers-layers)); Bend's effects carry no capability information.

## Sources

- Effects guide: https://github.com/bendlang/bend/blob/main/guide/EFFECTS.md
- Base library (IO, handles): https://github.com/bendlang/bend/blob/main/bend2/base.bend
- WONTFIX: https://github.com/bendlang/bend/blob/main/WONTFIX.txt
- Demo READMEs: `demos/io_rollback_netcode/README.md`, `demos/io_http_server/{LAWS,PROOF}.bend`
- Full list: [overview](assessment.md#sources)
