//! Runs lowered code on values.
//!
//! Plain code is run as JavaScript would run it. An effect is a value until
//! it is yielded: then it is run, and what it does to the model is asked of
//! a `Host`, which is the engine. A host may stop a run where it sends a
//! command, and start it again later from what the commands before gave:
//! that is how something else gets to happen between two commands a policy
//! or a saga sends.

use crate::ir::*;
use crate::lower::{Kind, Module};
use crate::model::Type;
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Why a run did not give a value.
pub enum Stop {
    /// A command was refused, or an effect failed: with what.
    Reject(Value),
    /// An effect died: with the defect. Only what asks how an effect ended sees it:
    /// anywhere else it is code that is not run, since a handler that dies records nothing.
    Die(Value),
    /// An effect ended for more than one reason, all failures or all defects: with the
    /// cause that holds them, as the library makes one.
    Cause(Value),
    /// The host stopped it before a command, to go on later.
    Suspend,
    /// A saga waits for something to be given it under this name.
    Wait(Arc<str>),
    /// An external system is called for the first time: the host picks among this many answers.
    Choose(usize),
    /// Code the engine does not run.
    Unread(Unread),
}

pub type Res<T> = Result<T, Stop>;

/// How a run of statements ended.
enum Flow {
    Next,
    Break,
    Continue,
    Return(Value),
}

/// The most turns a loop is run for: past it, the loop is said not to have been run.
const TURNS: u32 = 1_000_000;

/// The most turns of a loop while the values to try are being made: see where it is asked.
const WEIGHED: u32 = 256;

/// What running an effect asks of an engine.
pub trait Host {
    /// Send a command to an aggregate: what it replied, or the rejection.
    fn send(&mut self, aggregate: Sym, command: &Value) -> Res<Value>;
    /// Start a saga under a key, if none has started under it.
    fn start(&mut self, saga: Sym, key: &Value, input: &Value) -> Res<Value>;
    /// Send a command to an aggregate some time from now.
    fn schedule(&mut self, _aggregate: Sym, _command: &Value) -> Res<Value> {
        unread(0, "a command scheduled where nothing can be")
    }
    /// Call an operation of an external system: one of the answers its schema allows.
    fn answer(&mut self, _system: Sym, _operation: Sym) -> Res<Value> {
        unread(0, "an external system called where nothing can be")
    }
    /// Give a saga's run what it waits for under a name.
    fn signal(&mut self, _saga: Sym, _key: &Value, _name: &Arc<str>, _value: &Value) -> Res<Value> {
        unread(0, "a saga signalled where nothing can be")
    }
    /// What the run was given under a name: it waits where nothing was.
    fn awaited(&mut self, _name: &Arc<str>) -> Res<Value> {
        unread(0, "a wait outside a saga")
    }
    /// Run something when the saga ends, given how it ended.
    fn finalizer(&mut self, _run: Value) {}
    /// What a view holds under a key: nothing where it holds none.
    fn read(&mut self, _view: Sym, _key: &Value) -> Res<Option<Value>> {
        unread(0, "a view read where nothing can be")
    }
    /// The state of one instance: where it starts, for one that has recorded nothing.
    fn get(&mut self, _aggregate: Sym, _key: &Value) -> Res<Value> {
        unread(0, "an instance read where nothing can be")
    }
    /// Run a rewrite on what one instance recorded.
    fn rewrite(&mut self, _aggregate: Sym, _id: &Value, _rewrite: &Value) -> Res<Value> {
        unread(0, "a rewrite run where nothing can be")
    }
    /// A step of a saga begins.
    fn enter(&mut self, _step: &Arc<str>) {}
    /// A step of a saga ended, well or not: a host can stop the saga here, to go on later.
    fn leave(&mut self, _step: &Arc<str>, _well: bool) -> Res<()> {
        Ok(())
    }
    /// A request context the code reads: who is calling. `None` where nothing gave one.
    fn context(&mut self, _context: Sym) -> Option<Value> {
        None
    }
    /// Give a request context from here on, or take it back: what it was before.
    /// Every service provided where the handler runs, each under its name: innermost last.
    fn provided(&mut self) -> Vec<(Sym, Value)> {
        Vec::new()
    }
    /// The time a handler is run at, where it is one: what `DateTime.now` gives.
    fn now(&mut self) -> Option<f64> {
        None
    }
    fn provide(&mut self, _context: Sym, _value: Option<Value>) -> Option<Value> {
        None
    }
}

/// A model's code, ready to run: every engine that runs states shares one.
pub struct Program {
    pub names: Names,
    pub module: Module,
    globals: FxHashMap<Sym, Value>,
    pub tag: Sym,
    /// What a moment is made of: its kind, the time it is at, and what it is the same by.
    pub moment: [Sym; 3],
    pub id: Sym,
    length: Sym,
    pipe: Sym,
    /// The class of what the engine itself hands a handler: the time, the instance's id.
    /// A field of it the engine does not give is not `undefined`: it is not run.
    pub given: Sym,
    /// What of the library the table says is run: a module and one of its members, and the
    /// modules run whole.
    library: rustc_hash::FxHashSet<(Sym, Sym)>,
    modules: rustc_hash::FxHashSet<Sym>,
    /// The values of the module the engine could not make, each with why: code that reads
    /// one is stopped there, and says this.
    unmade: FxHashMap<Sym, Unread>,
    /// The library as the prelude writes it: each function by its module and its name, as
    /// it was lowered, and what it is once something has read it.
    prelude: FxHashMap<Sym, Written>,
    /// What the schema of each event and command says one is made of, by its class.
    pub shapes: FxHashMap<Sym, Type>,
    /// What each class's own schema is, read once: nothing where it is not read.
    made_of: std::sync::OnceLock<FxHashMap<Sym, Arc<Described>>>,
}

/// A module of the library the prelude writes: its source and where it is among the files,
/// and each function of it once the module is first asked for.
struct Written {
    name: &'static str,
    source: &'static str,
    file: u32,
    functions: std::sync::OnceLock<FxHashMap<Sym, (Expr, std::sync::OnceLock<Value>)>>,
}

/// The class of what the engine itself hands a handler, for code that has no program at hand.
static GIVEN: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(u32::MAX);

pub fn given() -> Sym {
    Sym(GIVEN.load(std::sync::atomic::Ordering::Relaxed))
}

pub(crate) fn unread<T>(line: u32, what: impl Into<String>) -> Res<T> {
    Err(Stop::Unread(Unread {
        line,
        what: what.into(),
    }))
}

pub(crate) fn lib(lib: Lib) -> Value {
    Value::Lib(Arc::new(lib))
}

use crate::native::TEXT;

impl Program {
    pub fn new(mut names: Names, mut module: Module) -> Program {
        let mut globals = FxHashMap::default();
        // The library the prelude writes: each file is lowered when something of its
        // module is first asked for, as a file of the model is.
        let mut prelude = FxHashMap::default();
        for (name, source) in crate::prelude::MODULES {
            let file = module.files.len().max(1) as u32;
            module.files.push(format!("effect/{name}"));
            let of = names.of(name);
            globals.insert(of, lib(Lib::Module(of)));
            prelude.insert(
                of,
                Written {
                    name,
                    source,
                    file,
                    functions: std::sync::OnceLock::new(),
                },
            );
        }
        for name in [
            "Effect",
            "Schema",
            "Domain",
            "Activity",
            "Layer",
            "Option",
            "Duration",
            "Optic",
            "DateTime",
            "DurableDeferred",
            "Workflow",
            "Exit",
            "Cause",
            "Math",
            "Object",
            "Result",
            "Array",
            "Stream",
            "DurableClock",
            "Predicate",
        ] {
            let sym = names.of(name);
            globals.insert(sym, lib(Lib::Module(sym)));
        }
        // A module of the library under another name is that module.
        let library = globals.clone();
        for (alias, module) in &module.aliases {
            if let Some(known) = library.get(module).cloned() {
                globals.insert(*alias, known);
            }
        }
        // The language has an `Array`, a `String`, a `Number`, a `Boolean` and a `Function`
        // of its own, and the library a module under each of those names: a name the model
        // does not import from the library is the language's.
        for name in crate::native::GLOBALS {
            let sym = names.of(name);
            if !module.aliases.iter().any(|(alias, _)| *alias == sym) {
                let own = names.of(&format!("global:{name}"));
                globals.insert(sym, lib(Lib::Module(own)));
            }
        }
        for sym in module.classes.keys() {
            globals.insert(*sym, lib(Lib::Class(*sym)));
        }
        let tag = names.of("_tag");
        let moment = [
            names.of("#DateTime"),
            names.of("epochMilliseconds"),
            names.of("\u{1}equal"),
        ];
        let id = names.of("id");
        let length = names.of("length");
        let pipe = names.of("pipe");
        let given = names.of("#given");
        let mut library = rustc_hash::FxHashSet::default();
        let mut modules = rustc_hash::FxHashSet::default();
        for row in crate::support::rows() {
            if row.kind != "library" || !row.runs {
                continue;
            }
            match row.name.split_once('.') {
                Some((module, "*")) => {
                    modules.insert(names.of(module));
                }
                Some((module, member)) => {
                    library.insert((names.of(module), names.of(member)));
                }
                None => {}
            }
        }
        GIVEN.store(given.0, std::sync::atomic::Ordering::Relaxed);
        crate::ir::TAG.store(tag.0, std::sync::atomic::Ordering::Relaxed);
        crate::ir::TO_STRING.store(names.of("toString").0, std::sync::atomic::Ordering::Relaxed);
        crate::ir::VALUE_OF.store(names.of("valueOf").0, std::sync::atomic::Ordering::Relaxed);
        let mut program = Program {
            names,
            module,
            globals,
            tag,
            moment,
            id,
            length,
            pipe,
            given,
            library,
            modules,
            unmade: FxHashMap::default(),
            prelude,
            shapes: FxHashMap::default(),
            made_of: std::sync::OnceLock::new(),
        };
        // One thing of a module under a name of the file's own: `import { pipe } from "effect"`.
        for (local, of, member) in program.module.members.clone() {
            let read = Expr::Member(Box::new(Expr::Lit(lib(Lib::Module(of)))), member);
            if let Ok(value) = program.eval(&read, &Env::default(), &mut None) {
                program.globals.insert(local, value);
            }
        }
        // The module's own functions see each other, whatever order they are written in.
        let consts: Vec<(Sym, Value)> = program
            .module
            .consts
            .iter()
            .filter_map(|(name, expr)| match expr {
                Expr::Function(function) => Some((
                    *name,
                    Value::Fn(Arc::new(Closure {
                        function: function.clone(),
                        env: Env::default(),
                    })),
                )),
                Expr::Lit(value) => Some((*name, value.clone())),
                _ => None,
            })
            .collect();
        program.globals.extend(consts);
        // Any other value of the module is what its expression gives, where the engine runs
        // it: a limit, a list of names. One it does not run is left out, and code that
        // reads it is stopped there. Twice over, so that one may read another written after it.
        // A value is there for the ones written after it as soon as it is made, and the
        // rest are tried again for as long as another one is made: one may read another
        // written after it.
        loop {
            let mut progressed = false;
            for at in 0..program.module.consts.len() {
                let (name, expr) = &program.module.consts[at];
                let name = *name;
                if matches!(expr, Expr::Function(_) | Expr::Lit(_)) || program.globals.contains_key(&name) {
                    continue;
                }
                match program.eval(expr, &Env::default(), &mut None) {
                    Ok(value) => {
                        program.unmade.remove(&name);
                        program.globals.insert(name, value);
                        progressed = true;
                    }
                    // What stopped it the last time it was tried is what stands.
                    Err(Stop::Unread(why)) => {
                        program.unmade.insert(name, why);
                    }
                    Err(_) => {}
                }
            }
            if !progressed {
                break;
            }
        }
        program
    }

    /// Code the engine did not run, with the file and the line it is at.
    pub fn place(&self, unread: &Unread) -> String {
        match self.module.files.get((unread.line / crate::lower::FILE) as usize) {
            Some(file) if unread.line > 0 => {
                format!("{file}:{}: {}", unread.line % crate::lower::FILE, unread.what)
            }
            _ => unread.what.clone(),
        }
    }

    /// What the prelude writes under a name of a module of the library, where it writes one.
    pub(crate) fn library_of(&self, module: Sym, member: Sym) -> Option<Res<Value>> {
        let written = self.prelude.get(&module)?;
        let functions = written.functions.get_or_init(|| {
            match crate::lower::prelude(written.source, written.name, written.file, &self.names) {
                Ok(lowered) => lowered
                    .consts
                    .into_iter()
                    .map(|(member, expr)| (member, (expr, std::sync::OnceLock::new())))
                    .collect(),
                Err(_) => FxHashMap::default(),
            }
        });
        let (expr, made) = functions.get(&member)?;
        if let Some(value) = made.get() {
            return Some(Ok(value.clone()));
        }
        Some(self.eval(expr, &Env::default(), &mut None).inspect(|value| {
            let _ = made.set(value.clone());
        }))
    }

    /// What a name the library or the model gives stands for.
    pub fn global(&self, name: Sym) -> Option<&Value> {
        self.globals.get(&name)
    }

    pub fn kind(&self, class: Sym) -> Kind {
        self.module
            .classes
            .get(&class)
            .map(|declared| declared.kind)
            .unwrap_or(Kind::Other)
    }

    pub fn tag_of(&self, value: &Value) -> Option<Arc<str>> {
        self.told(value, self.tag)
    }

    /// What tells which kind a value is, where this field of it says.
    fn told(&self, value: &Value, by: Sym) -> Option<Arc<str>> {
        match value {
            Value::Obj(obj) => match obj.get(by) {
                Some(Value::Str(tag)) => Some(tag.clone()),
                _ => None,
            },
            _ => None,
        }
    }

    /// The name of a key the code computes: a text, or a number as it is written.
    fn key_of(&self, key: &Value, line: u32) -> Res<Sym> {
        match key {
            Value::Str(text) => Ok(self.names.met(text)),
            Value::Num(number) => Ok(self.names.met(&written(*number))),
            Value::Big(whole) => Ok(self.names.met(&whole.to_string())),
            _ => unread(line, "a computed key that is no text and no number"),
        }
    }

    fn bind(&self, pattern: &Pattern, value: Value, env: Env) -> Res<Env> {
        match pattern {
            Pattern::Name(name) => Ok(env.with(*name, value)),
            Pattern::Ignore => Ok(env),
            // What is not there takes what it is given in its place: `null` is there.
            Pattern::Default(inner, given) => {
                let value = match value {
                    Value::Undef => self.eval(given, &env, &mut None)?,
                    value => value,
                };
                self.bind(inner, value, env)
            }
            Pattern::Array(patterns, rest) => {
                let items: &[Value] = match &value {
                    Value::Arr(items) => items,
                    // JavaScript throws where there is nothing to take apart.
                    _ => return unread(0, "a list taken apart that is no list, which throws"),
                };
                let mut env = env;
                for (at, inner) in patterns.iter().enumerate() {
                    env = self.bind(inner, items.get(at).cloned().unwrap_or(Value::Undef), env)?;
                }
                if let Some(rest) = rest {
                    let left = items.get(patterns.len()..).unwrap_or(&[]).to_vec();
                    env = self.bind(rest, Value::Arr(Arc::new(left)), env)?;
                }
                Ok(env)
            }
            Pattern::Object(fields, rest) => {
                let mut env = env;
                let mut taken: Vec<Sym> = Vec::with_capacity(fields.len());
                for (key, inner) in fields {
                    let key = match key {
                        Key::Named(key) => *key,
                        Key::Computed(expr) => {
                            let made = self.eval(expr, &env, &mut None)?;
                            self.key_of(&made, 0)?
                        }
                    };
                    taken.push(key);
                    let field = match &value {
                        Value::Obj(obj) if obj.class == Some(self.given) && obj.get(key).is_none() => {
                            return self.ungiven(key);
                        }
                        // A module taken apart: each name is what the module gives under it.
                        Value::Lib(inner) if matches!(&**inner, Lib::Module(_) | Lib::Callable(..)) => self
                            .eval(
                            &Expr::Member(Box::new(Expr::Lit(value.clone())), key),
                            &Env::default(),
                            &mut None,
                        )?,
                        Value::Obj(obj) => obj.get(key).cloned().unwrap_or(Value::Undef),
                        // JavaScript throws where there is nothing to take apart.
                        Value::Undef | Value::Null => {
                            return unread(0, "null or undefined taken apart, which throws");
                        }
                        // A list or a text taken apart by a place: what is at it.
                        other @ (Value::Arr(_) | Value::Str(_))
                            if self.names.text(key).parse::<u32>().is_ok() =>
                        {
                            let at = self.names.text(key).parse::<u32>().unwrap_or(0);
                            self.eval(
                                &Expr::Index(
                                    Box::new(Expr::Lit(other.clone())),
                                    Box::new(Expr::Lit(Value::Num(f64::from(at)))),
                                ),
                                &Env::default(),
                                &mut None,
                            )?
                        }
                        // Anything else is read as a field of it is anywhere.
                        other => self.eval(
                            &Expr::Member(Box::new(Expr::Lit(other.clone())), key),
                            &Env::default(),
                            &mut None,
                        )?,
                    };
                    env = self.bind(inner, field, env)?;
                }
                if let Some(rest) = rest {
                    let left = match &value {
                        Value::Obj(obj) => Value::Obj(Arc::new(Obj {
                            class: None,
                            fields: obj
                                .fields
                                .iter()
                                .filter(|(key, _)| !taken.contains(key))
                                .cloned()
                                .collect(),
                        })),
                        _ => Value::Undef,
                    };
                    env = self.bind(rest, left, env)?;
                }
                Ok(env)
            }
        }
    }

    /// Call a function with arguments. A generator gives the effect of running it.
    pub fn call(
        &self,
        callee: &Value,
        args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        match callee {
            Value::Fn(closure) if closure.function.generator => Ok(lib(Lib::Effect(Effect::Gen {
                closure: closure.clone(),
                args,
            }))),
            Value::Fn(closure) => self.run(closure, args, host),
            Value::Lib(inner) => self.call_lib(inner, args, line, host),
            _ => unread(line, "a call of something that is no function"),
        }
    }

    /// A function of the model run with nothing given it, whether or not it is a generator.
    pub(crate) fn run_closure(&self, closure: &Closure, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        self.run(closure, Vec::new(), host)
    }

    fn run(&self, closure: &Closure, args: Vec<Value>, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        let mut env = closure.env.clone();
        let mut args = args.into_iter();
        for pattern in &closure.function.params {
            env = self
                .bind(pattern, args.next().unwrap_or(Value::Undef), env)
                .map_err(|stop| self.on(stop, || closure.function.line()))?;
        }
        if let Some(rest) = &closure.function.rest {
            env = self.bind(rest, Value::Arr(Arc::new(args.collect())), env)?;
        }
        match &closure.function.body {
            Body::Expr(expr) => self
                .eval(expr, &env, host)
                .map_err(|stop| self.on(stop, || expr.line())),
            Body::Block(statements) => Ok(self.exec(statements, &mut env, host)?.unwrap_or(Value::Undef)),
        }
    }

    fn exec(
        &self,
        statements: &[Stmt],
        env: &mut Env,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Option<Value>> {
        match self.flow(statements, env, host)? {
            Flow::Return(value) => Ok(Some(value)),
            Flow::Next | Flow::Break | Flow::Continue => Ok(None),
        }
    }

    fn flow(&self, statements: &[Stmt], env: &mut Env, host: &mut Option<&mut dyn Host>) -> Res<Flow> {
        let mut at = 0;
        self.flow_to(statements, env, host, &mut at)
            .map_err(|stop| self.on(stop, || statements.get(at).and_then(Stmt::line)))
    }

    /// What stopped a run, said to be on a line, where it says none itself: a line of the
    /// model's, as a run comes back to it from the library's own code.
    fn on(&self, stop: Stop, line: impl FnOnce() -> Option<u32>) -> Stop {
        let known = |line: u32| {
            let file = self.module.files.get((line / crate::lower::FILE) as usize);
            line > 0 && !file.is_some_and(|file| file.starts_with("effect/"))
        };
        match stop {
            Stop::Unread(unread) if !known(unread.line) => Stop::Unread(Unread {
                line: line().filter(|line| *line > 0).unwrap_or(unread.line),
                what: unread.what,
            }),
            stop => stop,
        }
    }

    /// Run a block, keeping which of its statements it has come to.
    fn flow_to(
        &self,
        statements: &[Stmt],
        env: &mut Env,
        host: &mut Option<&mut dyn Host>,
        at: &mut usize,
    ) -> Res<Flow> {
        for (place, statement) in statements.iter().enumerate() {
            *at = place;
            match statement {
                Stmt::Let(pattern, expr) => {
                    let value = self.eval(expr, env, host)?;
                    *env = self.bind(pattern, value, env.clone())?;
                }
                Stmt::Expr(expr) => {
                    self.eval(expr, env, host)?;
                }
                Stmt::Return(expr) => {
                    return Ok(Flow::Return(match expr {
                        Some(expr) => self.eval(expr, env, host)?,
                        None => Value::Undef,
                    }));
                }
                Stmt::Break => return Ok(Flow::Break),
                Stmt::Continue => return Ok(Flow::Continue),
                // A name is given another value where it was declared: a block that ends
                // keeps what it gave the names outside it.
                Stmt::Assign(name, expr) => {
                    let value = self.eval(expr, env, host)?;
                    match env.assign(*name, value) {
                        Some(next) => *env = next,
                        None => {
                            return unread(
                                0,
                                format!(
                                    "{} given another value, which no function here declares",
                                    self.names.text(*name)
                                ),
                            );
                        }
                    }
                }
                Stmt::Loop(test, body, step, first) => {
                    let depth = env.depth();
                    let mut first = *first;
                    let mut turns = 0u32;
                    loop {
                        if !first && !self.eval(test, env, host)?.truthy() {
                            break;
                        }
                        first = false;
                        let mut inner = env.clone();
                        let flow = self.flow(body, &mut inner, host);
                        *env = inner.cut(depth);
                        match flow? {
                            Flow::Next | Flow::Continue => {}
                            Flow::Break => break,
                            returned => return Ok(returned),
                        }
                        let mut inner = env.clone();
                        let flow = self.flow(step, &mut inner, host);
                        *env = inner.cut(depth);
                        flow?;
                        turns += 1;
                        // A field that stands for itself while the values to try are being
                        // made is a number past any a handler sets: a loop that ends on one
                        // would go round to the last turn, every time. What it is held
                        // against is noted on its first turn.
                        if crate::scope::weighing() && turns > WEIGHED {
                            return unread(0, "a loop that ends on a field, while its values are made");
                        }
                        if turns > TURNS {
                            return unread(0, "a loop that goes on past a million turns");
                        }
                    }
                }
                Stmt::Each(pattern, list, body) => {
                    let items = match self.eval(list, env, host)? {
                        Value::Arr(items) => items,
                        // A text is looped over a letter at a time.
                        Value::Str(text) => Arc::new(
                            text.chars()
                                .map(|letter| Value::str(&letter.to_string()))
                                .collect(),
                        ),
                        other => match self.iterated(&other) {
                            Some(items) => items?,
                            None => return unread(0, "a loop over something that is no list"),
                        },
                    };
                    let depth = env.depth();
                    for item in items.iter() {
                        let mut inner = self.bind(pattern, item.clone(), env.clone())?;
                        let flow = self.flow(body, &mut inner, host);
                        *env = inner.cut(depth);
                        match flow? {
                            Flow::Next | Flow::Continue => {}
                            Flow::Break => break,
                            returned => return Ok(returned),
                        }
                    }
                }
                Stmt::If(test, then, otherwise) => {
                    let branch = if self.eval(test, env, host)?.truthy() {
                        then
                    } else {
                        otherwise
                    };
                    let depth = env.depth();
                    let mut inner = env.clone();
                    let flow = self.flow(branch, &mut inner, host);
                    *env = inner.cut(depth);
                    match flow? {
                        Flow::Next => {}
                        other => return Ok(other),
                    }
                }
                Stmt::Switch(on, cases) => {
                    let on = self.eval(on, env, host)?;
                    // The first case that matches, or `default`: it runs on through the ones
                    // after it until a `break` or a `return`.
                    let mut from = None;
                    for (at, (test, _)) in cases.iter().enumerate() {
                        if let Some(test) = test {
                            let test = self.eval(test, env, host)?;
                            let Some(same) = test.same(&on) else {
                                return unread(
                                    0,
                                    "a case that is something made: whether it is the one switched on is not followed",
                                );
                            };
                            if same {
                                from = Some(at);
                                break;
                            }
                        }
                    }
                    let from = from.or_else(|| cases.iter().position(|(test, _)| test.is_none()));
                    if let Some(from) = from {
                        let depth = env.depth();
                        let mut inner = env.clone();
                        for (_, body) in &cases[from..] {
                            let flow = self.flow(body, &mut inner, host);
                            *env = inner.cut(depth);
                            match flow? {
                                Flow::Next => {}
                                Flow::Break => break,
                                returned => return Ok(returned),
                            }
                        }
                    }
                }
            }
        }
        Ok(Flow::Next)
    }

    fn op_of(&self, value: &Value, line: u32) -> Res<Arc<Lib>> {
        if let Value::Lib(inner) = value {
            match &**inner {
                Lib::Op(_) => return Ok(inner.clone()),
                Lib::Member(_, member) => match self.names.text(*member) {
                    "asVoid" => return Ok(Arc::new(Lib::Op(Op::AsVoid))),
                    "result" => return Ok(Arc::new(Lib::Op(Op::Result))),
                    "exit" => return Ok(Arc::new(Lib::Op(Op::Exit))),
                    "orDie" => return Ok(Arc::new(Lib::Op(Op::Same))),
                    "ignore" => return Ok(Arc::new(Lib::Op(Op::Ignore))),
                    _ => {}
                },
                _ => {}
            }
        }
        unread(line, "a step of pipe the engine has no model for")
    }

    fn call_lib(
        &self,
        callee: &Arc<Lib>,
        mut args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let first = |args: &mut Vec<Value>| {
            if args.is_empty() {
                Value::Undef
            } else {
                args.remove(0)
            }
        };
        // A function of an effect and something more, called with the effect first.
        if let (Lib::Member(module, member), Some(Value::Lib(base))) = (&**callee, args.first()) {
            let dual = matches!(
                self.names.text(*member),
                "map"
                    | "flatMap"
                    | "andThen"
                    | "tap"
                    | "as"
                    | "asVoid"
                    | "catchTag"
                    | "catch"
                    | "catchAll"
                    | "orElse"
                    | "mapError"
                    | "result"
                    | "filterOrFail"
                    | "orElseSucceed"
                    | "orDie"
                    | "ignore"
                    | "exit"
            );
            let effect = matches!(&**base, Lib::Effect(_))
                || matches!(&**base, Lib::Member(of, void)
                    if self.names.text(*of) == "Effect" && self.names.text(*void) == "void");
            // Called with the effect first there is something more with it, but for the ones
            // that take nothing more: `Effect.andThen(effect)` alone is a step of a pipe that
            // goes on to that effect.
            let alone = matches!(
                self.names.text(*member),
                "asVoid" | "result" | "orDie" | "ignore" | "exit"
            );
            if dual && effect && (alone || args.len() >= 2) && self.names.text(*module) == "Effect" {
                let base = args.remove(0);
                let op = match self.names.text(*member) {
                    "asVoid" | "result" | "orDie" | "ignore" | "exit" => {
                        self.op_of(&Value::Lib(callee.clone()), line)?
                    }
                    _ => {
                        let made = self.call_lib(callee, args, line, host)?;
                        self.op_of(&made, line)?
                    }
                };
                return Ok(lib(Lib::Effect(Effect::Piped { base, ops: vec![op] })));
            }
        }
        match &**callee {
            Lib::Member(module, member) => {
                // Nothing of the library is run that the table does not name.
                let named = self.library.contains(&(*module, *member))
                    || self.modules.contains(module)
                    || self.names.text(*module) == "taggedEnum";
                let module = self.names.text(*module);
                let member = self.names.text(*member);
                if !named {
                    return unread(
                        line,
                        format!("{module}.{member}, which the engine has no model for"),
                    );
                }
                // What `Data.taggedEnum()` gives under a tag: what makes a value of that tag.
                if module == "taggedEnum" {
                    let mut fields = match first(&mut args) {
                        Value::Obj(given) => given.fields.clone(),
                        _ => Vec::new(),
                    };
                    fields.retain(|(name, _)| *name != self.tag);
                    fields.push((self.tag, Value::str(member)));
                    return Ok(Value::Obj(Arc::new(Obj { class: None, fields })));
                }
                // `Option.getOrElse(orElse)`: what waits for the option.
                if (module, member, args.len()) == ("Option", "getOrElse", 1) {
                    let Lib::Member(module, member) = &**callee else {
                        return unread(line, "Option.getOrElse of something that is no option");
                    };
                    return Ok(lib(Lib::Partial(*module, *member, args)));
                }
                match (module, member) {
                    ("Effect", "all") => Ok(lib(Lib::Effect(Effect::All(first(&mut args))))),
                    ("Effect", "forEach") => match first(&mut args) {
                        Value::Arr(items) => {
                            let each = lib(Lib::Effect(Effect::Each(items, first(&mut args))));
                            // `{ discard: true }`: what each gave is not kept.
                            let discard = match args.first() {
                                Some(Value::Obj(options)) => self
                                    .names
                                    .find("discard")
                                    .and_then(|key| options.get(key))
                                    .is_some_and(Value::truthy),
                                _ => false,
                            };
                            Ok(if discard {
                                lib(Lib::Effect(Effect::Piped {
                                    base: each,
                                    ops: vec![Arc::new(Lib::Op(Op::AsVoid))],
                                }))
                            } else {
                                each
                            })
                        }
                        _ => unread(line, "Effect.forEach of something that is no list"),
                    },
                    ("Effect", "sync") => Ok(lib(Lib::Effect(Effect::Sync(first(&mut args))))),
                    // A wait ends some time later, and what else happens meanwhile is searched
                    // as it is between any two things a reaction does.
                    ("Effect" | "DurableClock", "sleep") => {
                        Ok(lib(Lib::Effect(Effect::Succeed(Value::Undef))))
                    }
                    ("Effect", "tap") => Ok(lib(Lib::Op(Op::Tap(first(&mut args))))),
                    ("Effect", "filterOrFail") => {
                        let keep = first(&mut args);
                        Ok(lib(Lib::Op(Op::FilterOrFail(keep, first(&mut args)))))
                    }
                    ("Effect", "orElseSucceed") => Ok(lib(Lib::Op(Op::OrElseSucceed(first(&mut args))))),
                    // Each reads the tag of what it is given, and so throws on nothing.
                    ("Result" | "Exit", "isSuccess" | "isFailure") | ("Option", "isSome" | "isNone") => {
                        let wanted = match member {
                            "isSuccess" => "Success",
                            "isFailure" => "Failure",
                            "isSome" => "Some",
                            _ => "None",
                        };
                        match first(&mut args) {
                            Value::Undef | Value::Null => unread(
                                line,
                                format!("{module}.{member} of nothing, which throws: it reads its tag"),
                            ),
                            value => Ok(Value::Bool(
                                self.tag_of(&value).is_some_and(|tag| &*tag == wanted),
                            )),
                        }
                    }
                    ("Result", "succeed") => Ok(self.tagged("Success", "success", first(&mut args))),
                    ("Result", "fail") => Ok(self.tagged("Failure", "failure", first(&mut args))),
                    ("Option", "some") => Ok(self.some(first(&mut args))),
                    ("Option", "none") => Ok(self.tagged("None", "value", Value::Undef)),
                    // Each takes for nothing only what its name says: `fromNullOr(undefined)`
                    // is something.
                    ("Option", "fromNullishOr" | "fromNullOr" | "fromUndefinedOr") => {
                        let value = first(&mut args);
                        let nothing = matches!(
                            (&value, member),
                            (Value::Null, "fromNullishOr" | "fromNullOr")
                                | (Value::Undef, "fromNullishOr" | "fromUndefinedOr")
                        );
                        Ok(if nothing {
                            self.tagged("None", "value", Value::Undef)
                        } else {
                            self.some(value)
                        })
                    }
                    // What an option holds, or something else where it is a `None`: whatever is
                    // not a `None` is read for its `value`, as the library reads it.
                    ("Option", "getOrUndefined" | "getOrNull" | "getOrElse") => {
                        let option = first(&mut args);
                        match (&option, self.tag_of(&option).as_deref(), member) {
                            (Value::Undef | Value::Null, ..) => unread(
                                line,
                                format!("Option.{member} of nothing, which throws: it reads its tag"),
                            ),
                            (_, Some("None"), "getOrNull") => Ok(Value::Null),
                            (_, Some("None"), "getOrUndefined") => Ok(Value::Undef),
                            (_, Some("None"), _) => self.call(&first(&mut args), Vec::new(), line, host),
                            (Value::Obj(held), ..) => Ok(self
                                .names
                                .find("value")
                                .and_then(|key| held.get(key).cloned())
                                .unwrap_or(Value::Undef)),
                            (Value::Lib(_), ..) => {
                                unread(line, format!("Option.{member} of something of the library"))
                            }
                            _ => Ok(Value::Undef),
                        }
                    }
                    ("Stream", "make") => Ok(lib(Lib::Stream(Arc::new(args)))),
                    ("Stream", "fromIterable") => match first(&mut args) {
                        Value::Arr(items) => Ok(lib(Lib::Stream(items))),
                        _ => unread(line, "a stream of something that is no list"),
                    },
                    ("Stream", "filter" | "map") => {
                        Ok(lib(Lib::StreamOp(member == "filter", first(&mut args))))
                    }
                    // Both give what the generator function gives when called: the effect of its body.
                    ("Effect", "gen") => self.call(&first(&mut args), Vec::new(), line, host),
                    ("Effect", "fn" | "fnUntraced") => Ok(first(&mut args)),
                    ("Effect", "die") => Ok(lib(Lib::Effect(Effect::Die(first(&mut args))))),
                    ("Effect", "succeed") => Ok(lib(Lib::Effect(Effect::Succeed(first(&mut args))))),
                    ("DurableDeferred", "make") => match first(&mut args) {
                        Value::Str(name) => Ok(lib(Lib::Deferred(name))),
                        _ => unread(line, "a deferred made with no name"),
                    },
                    ("DurableDeferred", "await") => match first(&mut args) {
                        Value::Lib(inner) => match &*inner {
                            Lib::Deferred(name) => Ok(lib(Lib::Effect(Effect::Await(name.clone())))),
                            _ => unread(line, "a wait for something that is no deferred"),
                        },
                        _ => unread(line, "a wait for something that is no deferred"),
                    },
                    ("Workflow", "addFinalizer") => Ok(lib(Lib::Effect(Effect::Finalizer(first(&mut args))))),
                    ("Math", "max" | "min") => {
                        let mut numbers = Vec::with_capacity(args.len());
                        for arg in &args {
                            match arg {
                                Value::Num(number) => numbers.push(*number),
                                _ => {
                                    return unread(
                                        line,
                                        "Math.max or Math.min of something that is no number",
                                    );
                                }
                            }
                        }
                        let largest = member == "max";
                        let mut best = if largest { f64::NEG_INFINITY } else { f64::INFINITY };
                        for next in numbers {
                            // What is no number makes the answer no number, and of the two
                            // zeroes the negative one is the lesser.
                            if next.is_nan() || best.is_nan() {
                                best = f64::NAN;
                            } else if (largest && next > best)
                                || (!largest && next < best)
                                || (next == 0.0 && best == 0.0 && next.is_sign_negative() != largest)
                            {
                                best = next;
                            }
                        }
                        Ok(Value::Num(best))
                    }
                    ("Math", "abs" | "floor" | "ceil" | "round" | "trunc") => match first(&mut args) {
                        Value::Num(number) => Ok(Value::Num(match member {
                            "abs" => number.abs(),
                            "floor" => number.floor(),
                            "ceil" => number.ceil(),
                            "trunc" => number.trunc(),
                            // JavaScript rounds a half up, towards positive infinity. Adding
                            // the half first would round twice: what is left over the whole
                            // number below is exact, and is what is held against a half.
                            _ if !number.is_finite() => number,
                            _ => {
                                let below = number.floor();
                                let rounded = if number - below >= 0.5 { below + 1.0 } else { below };
                                if rounded == 0.0 && number < 0.0 {
                                    -0.0
                                } else {
                                    rounded
                                }
                            }
                        })),
                        _ => unread(line, "Math of something that is no number"),
                    },
                    ("Object", "keys" | "values" | "entries") => match first(&mut args) {
                        // What the engine hands a handler is not all a real platform gives.
                        Value::Obj(obj) if obj.class == Some(self.given) => unread(
                            line,
                            "the fields of what a handler is given, which the engine does not give all of",
                        ),
                        // What the library makes holds its tag another way than a plain
                        // object does: its own fields are not the ones held here.
                        Value::Obj(obj) if self.optional(&obj) => unread(
                            line,
                            "the fields of an option or a result, which the library holds another way",
                        ),
                        Value::Obj(obj)
                            if obj
                                .class
                                .is_some_and(|class| self.names.text(class).starts_with('#')) =>
                        {
                            unread(
                                line,
                                "the fields of something the library makes, which it holds another way",
                            )
                        }
                        Value::Obj(obj) => Ok(Value::Arr(Arc::new(
                            self.listed(&obj)
                                .into_iter()
                                .map(|(key, value)| {
                                    let key = Value::str(self.names.text(*key));
                                    match member {
                                        "keys" => key,
                                        "values" => value.clone(),
                                        _ => Value::Arr(Arc::new(vec![key, value.clone()])),
                                    }
                                })
                                .collect(),
                        ))),
                        _ => unread(
                            line,
                            "Object.keys, values or entries of something that is no object",
                        ),
                    },
                    // What only a trace or a log sees changes nothing a rule reads.
                    (
                        "Effect",
                        "annotateCurrentSpan" | "log" | "logInfo" | "logDebug" | "logWarning" | "logError",
                    ) => Ok(lib(Lib::Effect(Effect::Succeed(Value::Undef)))),
                    ("Effect", "provideService") => match first(&mut args) {
                        Value::Lib(inner) => match &*inner {
                            Lib::Class(context) => Ok(lib(Lib::Op(Op::Provide(*context, first(&mut args))))),
                            // A key of a context: provided under the text it is named by.
                            _ => match self.service(&Value::Lib(inner.clone())) {
                                Some((key, _)) => Ok(lib(Lib::Op(Op::Provide(
                                    self.names.met(&format!("service:{key}")),
                                    first(&mut args),
                                )))),
                                None => {
                                    unread(line, "a service given that is no request context of the model")
                                }
                            },
                        },
                        _ => unread(line, "a service given that is no request context of the model"),
                    },
                    ("Optic", member) => match self.optic_function(member, args, line, host) {
                        Some(made) => made,
                        None => unread(line, format!("Optic.{member}, which the engine has no model for")),
                    },
                    // A `Result` as an effect: what it holds, or a failure with what it failed with.
                    ("Effect", "fromResult") => {
                        let result = first(&mut args);
                        let field = |key: &str| match &result {
                            Value::Obj(obj) => self
                                .names
                                .find(key)
                                .and_then(|key| obj.get(key).cloned())
                                .unwrap_or(Value::Undef),
                            _ => Value::Undef,
                        };
                        match self.tag_of(&result).as_deref() {
                            Some("Success") => Ok(lib(Lib::Effect(Effect::Succeed(field("success"))))),
                            Some("Failure") => Ok(lib(Lib::Effect(Effect::Fail(field("failure"))))),
                            _ => unread(line, "Effect.fromResult of something that is no Result"),
                        }
                    }
                    ("Effect", "mapError") => Ok(lib(Lib::Op(Op::MapError(first(&mut args))))),
                    ("Effect", "fail") => Ok(lib(Lib::Effect(Effect::Fail(first(&mut args))))),
                    ("Effect", "map") => Ok(lib(Lib::Op(Op::Map(first(&mut args))))),
                    ("Effect", "flatMap" | "andThen") => Ok(lib(Lib::Op(Op::FlatMap(first(&mut args))))),
                    ("Effect", "as") => Ok(lib(Lib::Op(Op::As(first(&mut args))))),
                    ("Effect", "catchTag") => {
                        let tags = match first(&mut args) {
                            Value::Str(tag) => vec![tag],
                            Value::Arr(tags) => tags
                                .iter()
                                .filter_map(|tag| {
                                    if let Value::Str(tag) = tag {
                                        Some(tag.clone())
                                    } else {
                                        None
                                    }
                                })
                                .collect(),
                            _ => return unread(line, "catchTag of something that is no tag"),
                        };
                        let tags = tags.iter().filter_map(|tag| self.names.find(tag)).collect();
                        Ok(lib(Lib::Op(Op::CatchTag(tags, first(&mut args)))))
                    }
                    ("Effect", "catch" | "catchAll" | "orElse") => {
                        Ok(lib(Lib::Op(Op::CatchAll(first(&mut args)))))
                    }
                    // An activity is its `execute`: what it sends lands as any command does.
                    ("Activity", "make") => match first(&mut args) {
                        Value::Obj(obj) => match self.names.find("execute").and_then(|key| obj.get(key)) {
                            Some(execute) => match self.names.find("name").and_then(|key| obj.get(key)) {
                                Some(Value::Str(name)) => {
                                    Ok(lib(Lib::Effect(Effect::Activity(name.clone(), execute.clone()))))
                                }
                                _ => Ok(execute.clone()),
                            },
                            None => unread(line, "an activity with no execute"),
                        },
                        _ => unread(line, "an activity made of something that is no object"),
                    },
                    // What a schema is made of is never run by a handler: it stays a schema,
                    // whatever is called on it.
                    // An instance of a class as its fields. Any other schema is its own
                    // values, where it is read whole and so holds no class within it.
                    ("Schema", "toIso") => match args.first() {
                        Some(Value::Lib(inner)) => match &**inner {
                            Lib::Class(class)
                                if matches!(self.kind(*class), Kind::Class | Kind::TaggedClass) =>
                            {
                                Ok(lib(Lib::Optic(vec![Step::Class(*class)])))
                            }
                            Lib::Schema(described) if whole(&described.ty) => Ok(lib(Lib::Optic(Vec::new()))),
                            Lib::Member(..) if whole(&self.described(&args[0])) => {
                                Ok(lib(Lib::Optic(Vec::new())))
                            }
                            _ => unread(line, "Schema.toIso of a schema the engine does not read whole"),
                        },
                        _ => unread(line, "Schema.toIso of something that is no schema"),
                    },
                    // Whether a value is what a schema says, where the schema is read whole.
                    ("Schema", "is") => match args.first() {
                        Some(schema @ Value::Lib(_)) if args.len() == 1 => match self.shaped(schema) {
                            Some(Shape::Ty(ty)) => Ok(lib(Lib::Is(Arc::new(Described {
                                ty,
                                shape: None,
                                ..Described::default()
                            })))),
                            Some(shape) => Ok(lib(Lib::Decode(
                                Arc::new(Described {
                                    ty: Type::Any,
                                    shape: Some(Arc::new(shape)),
                                    ..Described::default()
                                }),
                                self.names.met("is"),
                            ))),
                            None => unread(line, "Schema.is of a schema the engine does not read whole"),
                        },
                        _ => unread(line, "Schema.is of something that is no schema"),
                    },
                    ("Schema", "isSchema" | "isSchemaError") => match (member, args.first()) {
                        // A check is a schema to the engine and none to the library: what is
                        // one is said only where it is read as one or the other.
                        ("isSchema", Some(Value::Lib(inner)))
                            if matches!(&**inner, Lib::Schema(described)
                                if matches!(described.shape.as_deref(), Some(Shape::Check(_)))) =>
                        {
                            Ok(Value::Bool(false))
                        }
                        ("isSchema", Some(schema @ Value::Lib(inner)))
                            if match &**inner {
                                Lib::Schema(described) => {
                                    described.shape.is_some() || !matches!(described.ty, Type::Any)
                                }
                                _ => self.shaped(schema).is_some(),
                            } =>
                        {
                            Ok(Value::Bool(true))
                        }
                        (_, Some(Value::Lib(_))) => {
                            unread(line, "whether something of the library is a schema or its error")
                        }
                        _ => Ok(Value::Bool(false)),
                    },
                    // A value read by a schema, or written by one: of a schema read whole,
                    // which changes nothing of what it keeps.
                    ("Schema", member)
                        if args.len() == 1
                            && SCHEMA_CODECS.contains(&member)
                            && self.shaped(&args[0]).is_some() =>
                    {
                        let shape = self.shaped(&args[0]);
                        Ok(lib(Lib::Decode(
                            Arc::new(Described {
                                ty: Type::Any,
                                shape: shape.map(Arc::new),
                                ..Described::default()
                            }),
                            self.names.met(member),
                        )))
                    }
                    // Checks given alone wait for the schema they are put on, and fields for
                    // the struct they are added to.
                    ("Schema", "check" | "fieldsAssign")
                        if args.first().is_none_or(|first| self.shaped(first).is_none())
                            || args.len() == 1 =>
                    {
                        match &**callee {
                            Lib::Member(module, member) => Ok(lib(Lib::Partial(*module, *member, args))),
                            _ => unread(line, format!("Schema.{member} of something that is no schema")),
                        }
                    }
                    ("Schema", "check") => Ok(lib(Lib::Schema(Arc::new(self.held(&args[0], &args[1..]))))),
                    ("Schema", "fieldsAssign") => {
                        let shape = match (self.shaped(&args[0]), self.shape_of("Struct", &args[1..])) {
                            (Some(Shape::Struct(mut fields)), Some(Shape::Struct(more)))
                                if args.len() == 2 =>
                            {
                                for (name, of) in more {
                                    match fields.iter_mut().find(|(held, _)| *held == name) {
                                        Some(field) => field.1 = of,
                                        None => fields.push((name, of)),
                                    }
                                }
                                Some(Shape::Struct(fields))
                            }
                            _ => None,
                        };
                        Ok(lib(Lib::Schema(Arc::new(Described {
                            ty: Type::Any,
                            shape: shape.map(Arc::new),
                            ..Described::default()
                        }))))
                    }
                    // A value a field that is left out reads as, given alone, waits for the
                    // field it is put on.
                    (
                        "Schema",
                        "withDecodingDefault"
                        | "withDecodingDefaultKey"
                        | "withDecodingDefaultType"
                        | "withDecodingDefaultTypeKey",
                    ) => {
                        if args.len() == 1 {
                            return match &**callee {
                                Lib::Member(module, member) => Ok(lib(Lib::Partial(*module, *member, args))),
                                _ => unread(line, format!("Schema.{member} of nothing")),
                            };
                        }
                        let given = match args.get(1) {
                            Some(Value::Lib(effect)) => match &**effect {
                                Lib::Effect(Effect::Succeed(value)) => Some(value.clone()),
                                _ => None,
                            },
                            _ => None,
                        };
                        let shape = self.shaped(&args[0]).zip(given).and_then(|(inner, given)| {
                            matches!(inner, Shape::Optional(_)).then(|| {
                                Shape::Default(
                                    Box::new(inner),
                                    given,
                                    member.contains("Type"),
                                    member.ends_with("Key"),
                                )
                            })
                        });
                        Ok(lib(Lib::Schema(Arc::new(Described {
                            ty: Type::Any,
                            shape: shape.map(Arc::new),
                            ..Described::default()
                        }))))
                    }
                    // `Schema.Opaque<Self>()(schema)` is the schema itself.
                    ("Schema", "Opaque") => match (args.as_slice(), &**callee) {
                        ([], Lib::Member(module, member)) => Ok(lib(Lib::Partial(*module, *member, args))),
                        ([schema], _) => Ok(schema.clone()),
                        _ => unread(line, "Schema.Opaque of more than a schema"),
                    },
                    // A schema held to a guard, and one read after another: given alone, each
                    // waits for the schema it is put on.
                    ("Schema", "refine" | "decodeTo" | "encodeTo" | "decode" | "encode") => {
                        // What a transformation reads with, and writes back with: each a
                        // function of the value.
                        let turns = |given: &Value| {
                            let Value::Obj(given) = given else {
                                return None;
                            };
                            let run = |name: &str| {
                                let getter = given.get(self.names.find(name)?)?;
                                if self.kind_made(getter) != Some("Getter") {
                                    return None;
                                }
                                match getter {
                                    Value::Obj(getter) => match getter.get(self.names.find("run")?)? {
                                        run @ Value::Fn(_) => Some(run.clone()),
                                        _ => None,
                                    },
                                    _ => None,
                                }
                            };
                            Some((run("decode")?, run("encode")?))
                        };
                        let waits = match args.as_slice() {
                            [_] => true,
                            [_, Value::Obj(_)] => matches!(member, "decodeTo" | "encodeTo"),
                            _ => false,
                        };
                        if waits {
                            return match &**callee {
                                Lib::Member(module, member) => Ok(lib(Lib::Partial(*module, *member, args))),
                                _ => unread(line, format!("Schema.{member} of something that is no schema")),
                            };
                        }
                        let both = |from: &Value, to: &Value| {
                            self.shaped(from)
                                .zip(self.shaped(to))
                                .map(|(from, to)| (Box::new(from), Box::new(to)))
                        };
                        let turned = |from: Shape, to: Shape, with: &Value| {
                            turns(with).map(|(decode, encode)| {
                                Shape::Transform(Box::new(from), Box::new(to), decode, encode)
                            })
                        };
                        let shape = match (member, args.as_slice()) {
                            ("refine", [schema, guard @ Value::Fn(_)]) => self.shaped(schema).map(|shape| {
                                Shape::Checked(Box::new(shape), vec![Check::Call(guard.clone(), true)])
                            }),
                            ("decodeTo", [from, to]) => {
                                both(from, to).map(|(from, to)| Shape::Compose(from, to))
                            }
                            ("encodeTo", [to, from]) => {
                                both(from, to).map(|(from, to)| Shape::Compose(from, to))
                            }
                            ("decodeTo", [from, to, with]) => {
                                both(from, to).and_then(|(from, to)| turned(*from, *to, with))
                            }
                            ("encodeTo", [to, from, with]) => {
                                both(from, to).and_then(|(from, to)| turned(*from, *to, with))
                            }
                            ("decode", [schema, with]) => self.shaped(schema).and_then(|shape| {
                                turned(shape.clone(), Shape::TypeOf(Box::new(shape)), with)
                            }),
                            ("encode", [schema, with]) => self.shaped(schema).and_then(|shape| {
                                turned(Shape::EncodedOf(Box::new(shape.clone())), shape, with)
                            }),
                            _ => None,
                        };
                        Ok(lib(Lib::Schema(Arc::new(Described {
                            ty: Type::Any,
                            shape: shape.map(Arc::new),
                            ..Described::default()
                        }))))
                    }
                    // What a field is where `make` is not given it, and the field a union's cases
                    // are told apart by: given alone, each waits for the schema.
                    ("Schema", "withConstructorDefault" | "toTaggedUnion") => {
                        match (args.as_slice(), &**callee) {
                            ([schema @ Value::Lib(_), with], _) => {
                                let made = match member {
                                    "toTaggedUnion" => self.told_apart(schema, with, line)?,
                                    _ => Described {
                                        filled: Some(match with {
                                            Value::Lib(effect) => match &**effect {
                                                Lib::Effect(Effect::Succeed(value)) => {
                                                    Filled::With(value.clone())
                                                }
                                                _ => Filled::Unread,
                                            },
                                            _ => Filled::Unread,
                                        }),
                                        ..(*self.schema_of(schema)).clone()
                                    },
                                };
                                Ok(lib(Lib::Schema(Arc::new(made))))
                            }
                            ([_], Lib::Member(module, member)) => {
                                Ok(lib(Lib::Partial(*module, *member, args)))
                            }
                            _ => unread(line, format!("Schema.{member} of something that is no schema")),
                        }
                    }
                    // A name or a note put on a schema changes nothing of what it takes: given
                    // alone, it waits for the schema.
                    ("Schema", "brand" | "annotate" | "annotateKey" | "annotateEncoded") => {
                        match (args.as_slice(), &**callee) {
                            ([schema @ Value::Lib(_), _], _) => Ok(schema.clone()),
                            ([_], Lib::Member(module, member)) => {
                                Ok(lib(Lib::Partial(*module, *member, args)))
                            }
                            _ => unread(line, format!("Schema.{member} of something that is no schema")),
                        }
                    }
                    // What gives something that is no schema is run or refused: it is never
                    // left standing as a schema.
                    ("Schema", member) if SCHEMA_ANSWERS.contains(&member) => {
                        unread(line, format!("Schema.{member}, which the engine does not run"))
                    }
                    ("Schema", member) => {
                        let shape = self.shape_of(member, &args).map(Arc::new);
                        Ok(match (self.declared(member, &args), shape) {
                            (Some(mut described), shape) => {
                                described.shape = shape;
                                lib(Lib::Schema(Arc::new(
                                    self.made_of_parts(member, &args, described),
                                )))
                            }
                            (None, shape) => {
                                let read = shape.is_some();
                                let described = Described {
                                    shape,
                                    ..Described::default()
                                };
                                let described = self.made_of_parts(member, &args, described);
                                match read || described.fills || described.filled.is_some() {
                                    true => lib(Lib::Schema(Arc::new(described))),
                                    false => Value::Lib(callee.clone()),
                                }
                            }
                        })
                    }
                    // A relation is what it is declared with: what it is over, and when it holds.
                    ("Domain", "Relation") => Ok(first(&mut args)),
                    ("Domain" | "Layer", _) => Ok(Value::Undef),
                    _ => unread(
                        line,
                        format!("{module}.{member}, which the engine has no model for"),
                    ),
                }
            }
            Lib::Send(aggregate) => Ok(lib(Lib::Effect(Effect::Send {
                aggregate: *aggregate,
                command: first(&mut args),
            }))),
            Lib::Start(saga) => {
                // A run is keyed by what it is started for: an id, or the instance that has one.
                let target = first(&mut args);
                let key = match &target {
                    Value::Obj(obj) => obj.get(self.id).cloned().unwrap_or(Value::Undef),
                    other => other.clone(),
                };
                Ok(lib(Lib::Effect(Effect::Start {
                    saga: *saga,
                    key,
                    input: first(&mut args),
                })))
            }
            Lib::Method(receiver, name) => self.method(receiver, *name, args, line, host),
            // `slot.record(event)` in a decision: the event, with the instance it is recorded on.
            Lib::Slot(slot) => Ok(Value::Arr(Arc::new(vec![
                Value::Num(*slot as f64),
                first(&mut args),
            ]))),
            Lib::Modify(steps, change, all) => {
                let whole = first(&mut args);
                self.optic_modify(steps, change, *all, &whole, line, host)
            }
            // The rest of what a function was given, with the value it works on first.
            Lib::Partial(module, member, rest) => {
                let mut all = vec![first(&mut args)];
                all.extend(rest.iter().cloned());
                self.call_lib(&Arc::new(Lib::Member(*module, *member)), all, line, host)
            }
            Lib::Decode(described, member) => {
                if args
                    .get(1)
                    .is_some_and(|options| !matches!(options, Value::Undef))
                {
                    return unread(line, "a schema asked with options");
                }
                let member = self.names.text(*member);
                let value = first(&mut args);
                let read = match &described.shape {
                    Some(shape) => keep(
                        shape,
                        &value,
                        &self.names,
                        match member {
                            "is" => Way::Is,
                            member if member.starts_with("decode") => Way::Decode,
                            _ => Way::Encode,
                        },
                        &mut Cx {
                            program: self,
                            line,
                            host,
                            depth: 0,
                        },
                    ),
                    None => kept(&described.ty, &value, &self.names),
                };
                match (read, member) {
                    (None, _) => unread(line, "a value a schema is not followed over"),
                    (Some(read), "is") => Ok(Value::Bool(read.is_some())),
                    (Some(Some(value)), member) if member.ends_with("Option") => Ok(self.some(value)),
                    (Some(None), member) if member.ends_with("Option") => {
                        Ok(self.tagged("None", "value", Value::Undef))
                    }
                    (Some(Some(value)), member) if member.ends_with("Sync") => Ok(value),
                    (Some(Some(value)), member) if member.ends_with("Exit") => Ok(self.exit(Ok(value))),
                    (Some(Some(value)), member) if member.ends_with("Effect") => {
                        Ok(lib(Lib::Effect(Effect::Succeed(value))))
                    }
                    (Some(Some(value)), _) => Ok(self.tagged("Success", "success", value)),
                    (Some(None), _) => unread(
                        line,
                        format!("Schema.{member} of what the schema refuses, which fails with its error"),
                    ),
                }
            }
            Lib::Is(described) => {
                let value = first(&mut args);
                let read = described.shape.as_ref().and_then(|shape| {
                    let mut cx = Cx {
                        program: self,
                        line,
                        host,
                        depth: 0,
                    };
                    keep(shape, &value, &self.names, Way::Is, &mut cx)
                });
                match read
                    .map(|read| read.is_some())
                    .or_else(|| allows(&described.ty, &value, &self.names))
                {
                    Some(is) => Ok(Value::Bool(is)),
                    None => unread(line, "a guard of a schema the engine does not read whole"),
                }
            }
            Lib::Tagged(tags, strict, by) => match first(&mut args) {
                Value::Undef | Value::Null if *strict => unread(
                    line,
                    "isAnyOf of nothing, which throws: it reads the tag of what it is given",
                ),
                value => Ok(Value::Bool(
                    self.told(&value, *by).is_some_and(|held| tags.contains(&held)),
                )),
            },
            Lib::Match(cases, other, by) => {
                self.matched(&first(&mut args), cases, other.as_ref(), *by, line, host)
            }
            Lib::Native(name) => self.native(name, args, line, host),
            // `String(value)`, `Number(value)` and `Boolean(value)`, of the language's own.
            Lib::Module(module) if self.names.text(*module).starts_with("global:") => {
                match &self.names.text(*module)["global:".len()..] {
                    "String" if args.is_empty() => Ok(Value::str("")),
                    "Number" if args.is_empty() => Ok(Value::Num(0.0)),
                    "String" => self.native("string", args, line, host),
                    "Number" => self.native("number", args, line, host),
                    "BigInt" => self.native("bigint", args, line, host),
                    "Boolean" => Ok(Value::Bool(first(&mut args).truthy())),
                    other => unread(line, format!("{other}(…), which the engine does not run")),
                }
            }
            // A class of the library is made with `new`: called without, it throws.
            Lib::Callable(_, fields)
                if self
                    .names
                    .find("\u{1}class")
                    .is_some_and(|key| fields.get(key).is_some()) =>
            {
                unread(line, "a class of the library called without new, which throws")
            }
            Lib::Callable(function, _) => self.call(function, args, line, host),
            // Written both ways: with all it takes it is called, and without the value it
            // works on it waits for it.
            Lib::Dual(by, body) => {
                let all = match by {
                    Value::Num(arity) => args.len() as f64 >= *arity,
                    by => self
                        .call(by, vec![Value::Arr(Arc::new(args.clone()))], line, host)?
                        .truthy(),
                };
                if all {
                    self.call(body, args, line, host)
                } else {
                    Ok(lib(Lib::Curried(body.clone(), args)))
                }
            }
            Lib::Curried(body, rest) => {
                let mut all = vec![first(&mut args)];
                all.extend(rest.iter().cloned());
                self.call(body, all, line, host)
            }
            // A step of a pipe, called with the effect it is a step of.
            Lib::Op(_) => Ok(lib(Lib::Effect(Effect::Piped {
                base: first(&mut args),
                ops: vec![callee.clone()],
            }))),
            _ => unread(
                line,
                "a call of something of the library the engine has no model for",
            ),
        }
    }

    fn method(
        &self,
        receiver: &Value,
        name: Sym,
        mut args: Vec<Value>,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let name = self.names.text(name);
        if let Value::Lib(inner) = receiver {
            match &**inner {
                Lib::Regex(regex) => return self.regex_method(regex, name, &args, line),
                // A schema piped: each step is called with what the one before gave.
                Lib::Schema(_) if name == "pipe" => {
                    let mut value = receiver.clone();
                    for step in args {
                        value = self.call(&step, vec![value], line, host)?;
                    }
                    return Ok(value);
                }
                Lib::Member(module, _) if self.names.text(*module) == "Schema" && name == "pipe" => {
                    let mut value = receiver.clone();
                    for step in args {
                        value = self.call(&step, vec![value], line, host)?;
                    }
                    return Ok(value);
                }
                // A schema made into another is a schema: `make` gives the value it was given,
                // which a brand or a check leaves as it is.
                Lib::Member(module, _) if self.names.text(*module) == "Schema" => {
                    return Ok(match name {
                        "make" | "makeUnsafe" => args.first().cloned().unwrap_or(Value::Undef),
                        "annotate" | "annotateKey" => receiver.clone(),
                        // Held to something more, or made into another schema: a number to
                        // its bounds, and anything else to what is not read, so whether a
                        // value is one is no longer said.
                        "check" => lib(Lib::Schema(Arc::new(self.checked(receiver, &args).unwrap_or(
                            Described {
                                ty: Type::Any,
                                shape: self.shape_checked(receiver, &args).map(Arc::new),
                                ..Described::default()
                            },
                        )))),
                        _ => lib(Lib::Schema(Arc::new(Described {
                            ty: Type::Any,
                            shape: None,
                            ..Described::default()
                        }))),
                    });
                }
                Lib::Schema(described) => {
                    if matches!(name, "isAnyOf" | "match" | "matchOrElse") && described.cases.is_empty() {
                        return unread(line, format!(".{name} of a schema that is no tagged union"));
                    }
                    return match (name, args.len()) {
                        ("make" | "makeUnsafe", _) => {
                            self.made(described, args.first().cloned().unwrap_or(Value::Undef), line)
                        }
                        ("annotate" | "annotateKey", _) => Ok(receiver.clone()),
                        // Held to something more: a number to its bounds, and anything else to
                        // what is not read, so whether a value is one is no longer said. Its
                        // tag and its cases are what they were.
                        ("check", _) => Ok(lib(Lib::Schema(Arc::new(self.held(receiver, &args))))),
                        ("isAnyOf", _) => match args.first() {
                            Some(Value::Arr(tags)) => Ok(lib(Lib::Tagged(
                                tags.iter()
                                    .filter_map(|tag| match tag {
                                        Value::Str(tag) => Some(tag.clone()),
                                        _ => None,
                                    })
                                    .collect(),
                                true,
                                described.by.unwrap_or(self.tag),
                            ))),
                            _ => unread(line, "isAnyOf of something that is no list of tags"),
                        },
                        ("match", 1) => Ok(lib(Lib::Match(
                            args.remove(0),
                            None,
                            described.by.unwrap_or(self.tag),
                        ))),
                        ("matchOrElse", 2) => {
                            let other = args.pop();
                            let by = described.by.unwrap_or(self.tag);
                            Ok(lib(Lib::Match(args.remove(0), other, by)))
                        }
                        ("match", 2) | ("matchOrElse", 3) => {
                            let other = (args.len() == 3).then(|| args.remove(2));
                            let by = described.by.unwrap_or(self.tag);
                            self.matched(&args[0], &args[1], other.as_ref(), by, line, host)
                        }
                        // Made into another schema some way that is not read: what its values
                        // are is no longer said.
                        _ => Ok(lib(Lib::Schema(Arc::new(Described {
                            ty: Type::Any,
                            shape: None,
                            ..Described::default()
                        })))),
                    };
                }
                // An operation of an external system: what it answers is not the model's to say.
                Lib::System(system) => {
                    let operation = self.names.find(name).unwrap_or(*system);
                    return Ok(lib(Lib::Effect(Effect::Call {
                        system: *system,
                        operation,
                    })));
                }
                Lib::Reads(view) if name == "get" => {
                    let key = args.first().cloned().unwrap_or(Value::Undef);
                    return Ok(lib(Lib::Effect(Effect::Read(*view, key))));
                }
                Lib::Client(aggregate) if name == "get" => {
                    let key = args.first().cloned().unwrap_or(Value::Undef);
                    return Ok(lib(Lib::Effect(Effect::Get(*aggregate, key))));
                }
                // `client.rewrite(id, new Rewrite(input))`: run on what the instance recorded.
                Lib::Client(aggregate) if name == "rewrite" => {
                    let mut args = args.into_iter();
                    return Ok(lib(Lib::Effect(Effect::Rewrite {
                        aggregate: *aggregate,
                        id: args.next().unwrap_or(Value::Undef),
                        rewrite: args.next().unwrap_or(Value::Undef),
                    })));
                }
                // `client.rewritten(run)` waits for what is built from the events: here it is
                // built again as the rewrite is run.
                Lib::Client(_) if name == "rewritten" => {
                    return Ok(lib(Lib::Effect(Effect::Succeed(Value::Undef))));
                }
                // A key shredded: nothing the model decides turns on what was sealed under it.
                Lib::Vault if name == "shred" => {
                    return Ok(lib(Lib::Effect(Effect::Succeed(Value::Undef))));
                }
                Lib::Client(aggregate) if name == "schedule" => {
                    let command = args.first().cloned().unwrap_or(Value::Undef);
                    return Ok(lib(Lib::Effect(Effect::Schedule {
                        aggregate: *aggregate,
                        command,
                    })));
                }
                Lib::Runs(saga) if name == "get" => {
                    let key = match args.first() {
                        Some(Value::Obj(obj)) => obj.get(self.id).cloned().unwrap_or(Value::Undef),
                        Some(other) => other.clone(),
                        None => Value::Undef,
                    };
                    return Ok(lib(Lib::Handle(*saga, key)));
                }
                Lib::Handle(saga, key) if name == "signal" => {
                    let deferred = match args.first() {
                        Some(Value::Lib(inner)) => match &**inner {
                            Lib::Deferred(deferred) => Some(deferred.clone()),
                            _ => None,
                        },
                        _ => None,
                    };
                    let Some(deferred) = deferred else {
                        return unread(line, "a signal of something that is no deferred");
                    };
                    return Ok(lib(Lib::Effect(Effect::Signal {
                        saga: *saga,
                        key: key.clone(),
                        name: deferred,
                        value: args.get(1).cloned().unwrap_or(Value::Undef),
                    })));
                }
                Lib::Class(class) if name == "withCompensation" => {
                    let _ = class;
                    return Ok(lib(Lib::Op(Op::Compensate(
                        args.first().cloned().unwrap_or(Value::Undef),
                    ))));
                }
                // `Account.ref(id)`: one instance, addressed.
                Lib::Class(class) if name == "ref" => {
                    let mut fields = vec![
                        (self.names.met("aggregate"), Value::str(self.names.text(*class))),
                        (self.id, args.first().cloned().unwrap_or(Value::Undef)),
                    ];
                    fields.sort_by_key(|(name, _)| *name);
                    return Ok(Value::Obj(Arc::new(Obj { class: None, fields })));
                }
                // `Event.make(fields)` is `new Event(fields)`.
                Lib::Class(class)
                    if name == "make" && matches!(self.kind(*class), Kind::Class | Kind::TaggedClass) =>
                {
                    return self.instantiate(*class, args.first().unwrap_or(&Value::Undef), line);
                }
                Lib::Class(class) if name == "make" => {
                    return self.held_to(*class, args.first(), line);
                }
                Lib::Optic(steps) => return self.optic_method(steps, name, args, line, host),
                _ => {}
            }
        }
        // A stream is the values it gives: each step takes them, and running it is an effect.
        if let (Value::Lib(inner), "pipe") = (receiver, name)
            && let Lib::Stream(items) = &**inner
        {
            let mut items = items.as_ref().clone();
            for (at, arg) in args.iter().enumerate() {
                let Value::Lib(step) = arg else {
                    return unread(line, "a step of a stream the engine has no model for");
                };
                match &**step {
                    Lib::StreamOp(filter, function) => {
                        let mut out = Vec::with_capacity(items.len());
                        for item in items {
                            let made = self.call(function, vec![item.clone()], line, host)?;
                            if !*filter {
                                out.push(made);
                            } else if made.truthy() {
                                out.push(item);
                            }
                        }
                        items = out;
                    }
                    Lib::Member(_, run) => {
                        let ran = match self.names.text(*run) {
                            "runHead" => lib(Lib::Effect(Effect::Succeed(match items.first() {
                                Some(value) => self.some(value.clone()),
                                None => self.tagged("None", "value", Value::Undef),
                            }))),
                            "runCollect" => lib(Lib::Effect(Effect::Succeed(Value::Arr(Arc::new(items))))),
                            "runDrain" => lib(Lib::Effect(Effect::Succeed(Value::Undef))),
                            _ => {
                                return unread(line, "a way to run a stream the engine has no model for");
                            }
                        };
                        // Run, a stream is an effect: the steps after it are steps of that.
                        let after = args[at + 1..].to_vec();
                        return if after.is_empty() {
                            Ok(ran)
                        } else {
                            self.method(&ran, self.pipe, after, line, host)
                        };
                    }
                    _ => return unread(line, "a step of a stream the engine has no model for"),
                }
            }
            return Ok(lib(Lib::Stream(Arc::new(items))));
        }
        // A value the library made, piped: each step is called with what the one before gave.
        if name == "pipe" && matches!(receiver, Value::Obj(_)) {
            let mut value = receiver.clone();
            for step in args {
                value = self.call(&step, vec![value], line, host)?;
            }
            return Ok(value);
        }
        if name == "pipe" {
            // Each step is one the engine runs as it runs the effect, or a function of the
            // library, called with the effect so far.
            let mut current = receiver.clone();
            let mut ops = Vec::with_capacity(args.len());
            for arg in &args {
                let written = matches!(arg, Value::Fn(_))
                    || matches!(arg, Value::Lib(inner) if matches!(
                        &**inner,
                        Lib::Dual(..) | Lib::Curried(..) | Lib::Callable(..) | Lib::Partial(..)
                    ));
                if !written {
                    ops.push(self.op_of(arg, line)?);
                    continue;
                }
                if !ops.is_empty() {
                    current = lib(Lib::Effect(Effect::Piped {
                        base: current,
                        ops: std::mem::take(&mut ops),
                    }));
                }
                current = self.call(arg, vec![current], line, host)?;
            }
            return Ok(if ops.is_empty() {
                current
            } else {
                lib(Lib::Effect(Effect::Piped { base: current, ops }))
            });
        }
        if let Value::Str(text) = receiver {
            // What a text is asked with a regular expression.
            if let Some(found) = self.text_regex(text, name, &args, line, host) {
                return found;
            }
            return self.text_method(text, name, &args, line);
        }
        let Value::Arr(items) = receiver else {
            return unread(line, format!(".{name} of something that is no list"));
        };
        let given = !args.is_empty();
        let function = if args.is_empty() {
            Value::Undef
        } else {
            args.remove(0)
        };
        // A function a list is given is handed each item, its place and the list.
        let apply = |at: usize, item: &Value, host: &mut Option<&mut dyn Host>| {
            let given = vec![item.clone(), Value::Num(at as f64), receiver.clone()];
            self.call(&function, given, line, host)
        };
        match name {
            "map" => {
                let mut out = Vec::with_capacity(items.len());
                for (at, item) in items.iter().enumerate() {
                    out.push(apply(at, item, host)?);
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "filter" => {
                let mut out = Vec::new();
                for (at, item) in items.iter().enumerate() {
                    if apply(at, item, host)?.truthy() {
                        out.push(item.clone());
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "flatMap" => {
                let mut out = Vec::new();
                for (at, item) in items.iter().enumerate() {
                    match apply(at, item, host)? {
                        Value::Arr(inner) => out.extend(inner.iter().cloned()),
                        other => out.push(other),
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "every" => {
                for (at, item) in items.iter().enumerate() {
                    if !apply(at, item, host)?.truthy() {
                        return Ok(Value::Bool(false));
                    }
                }
                Ok(Value::Bool(true))
            }
            "some" => {
                for (at, item) in items.iter().enumerate() {
                    if apply(at, item, host)?.truthy() {
                        return Ok(Value::Bool(true));
                    }
                }
                Ok(Value::Bool(false))
            }
            "find" => {
                for (at, item) in items.iter().enumerate() {
                    if apply(at, item, host)?.truthy() {
                        return Ok(item.clone());
                    }
                }
                Ok(Value::Undef)
            }
            "findIndex" => {
                for (at, item) in items.iter().enumerate() {
                    if apply(at, item, host)?.truthy() {
                        return Ok(Value::Num(at as f64));
                    }
                }
                Ok(Value::Num(-1.0))
            }
            "findLast" | "findLastIndex" => {
                for (at, item) in items.iter().enumerate().rev() {
                    if apply(at, item, host)?.truthy() {
                        return Ok(if name == "findLast" {
                            item.clone()
                        } else {
                            Value::Num(at as f64)
                        });
                    }
                }
                Ok(if name == "findLast" {
                    Value::Undef
                } else {
                    Value::Num(-1.0)
                })
            }
            // `list.at(place)`: a place below nothing counts from the end.
            "at" => match &function {
                Value::Num(at) => {
                    let at = if at.is_nan() { 0.0 } else { at.trunc() };
                    let at = if at < 0.0 { items.len() as f64 + at } else { at };
                    Ok(if at >= 0.0 && at < items.len() as f64 {
                        items[at as usize].clone()
                    } else {
                        Value::Undef
                    })
                }
                Value::Undef => Ok(items.first().cloned().unwrap_or(Value::Undef)),
                _ => unread(line, ".at of a list, at something that is no number"),
            },
            // The place of the first item that is the same: what is no number is never found.
            "indexOf" => {
                let from = self.from(args.first(), items.len(), line)?;
                for (at, item) in items.iter().enumerate().skip(from) {
                    match item.same(&function) {
                        Some(true) => return Ok(Value::Num(at as f64)),
                        Some(false) => {}
                        None => {
                            return unread(
                                line,
                                ".indexOf of something made: whether it is one of the items is not followed",
                            );
                        }
                    }
                }
                Ok(Value::Num(-1.0))
            }
            // The items as text with something between them: nothing is written for one
            // that is not there.
            "join" => {
                let between = match &function {
                    Value::Undef => ",".to_string(),
                    Value::Str(between) => between.to_string(),
                    _ => return unread(line, ".join of a list, with something that is no text"),
                };
                let mut parts = Vec::with_capacity(items.len());
                for item in items.iter() {
                    parts.push(match item {
                        Value::Null | Value::Undef => String::new(),
                        other => match other.text() {
                            Some(text) => text,
                            None => return unread(line, ".join of a list that holds something made"),
                        },
                    });
                }
                Ok(Value::Str(Arc::from(parts.join(&between))))
            }
            "reduce" => {
                // With nothing to start from, the first item is where it starts.
                let (mut total, from) = if args.is_empty() {
                    match items.first() {
                        Some(first) => (first.clone(), 1),
                        None => return unread(line, ".reduce of an empty list with nothing to start from"),
                    }
                } else {
                    (args.remove(0), 0)
                };
                for (at, item) in items.iter().enumerate().skip(from) {
                    total = self.call(
                        &function,
                        vec![total, item.clone(), Value::Num(at as f64), receiver.clone()],
                        line,
                        host,
                    )?;
                }
                Ok(total)
            }
            // A list holds what is the same as one of its items, and there what is no number
            // is itself.
            "includes" => {
                let from = self.from(args.first(), items.len(), line)?;
                for item in items.iter().skip(from) {
                    crate::scope::compared(item, &function);
                    let found = match (item, &function) {
                        (Value::Num(a), Value::Num(b)) => a == b || (a.is_nan() && b.is_nan()),
                        (a, b) => match a.same(b) {
                            Some(same) => same,
                            None => {
                                return unread(
                                    line,
                                    ".includes of something made: whether it is one of the items is not followed",
                                );
                            }
                        },
                    };
                    if found {
                        return Ok(Value::Bool(true));
                    }
                }
                Ok(Value::Bool(false))
            }
            // `list.slice(from, to)`: a place below nothing counts from the end.
            "slice" => {
                let most = items.len() as f64;
                let place = |given: Option<&Value>, otherwise: f64| match given {
                    None | Some(Value::Undef) => Ok(otherwise),
                    Some(Value::Num(at)) if at.is_nan() => Ok(0.0),
                    Some(Value::Num(at)) => {
                        let at = at.trunc();
                        Ok(if at < 0.0 {
                            (most + at).max(0.0)
                        } else {
                            at.min(most)
                        })
                    }
                    Some(_) => unread(line, ".slice by something that is no number"),
                };
                let from = place(given.then_some(&function), 0.0)? as usize;
                let to = place(args.first(), most)? as usize;
                Ok(Value::Arr(Arc::new(if from < to {
                    items[from..to].to_vec()
                } else {
                    Vec::new()
                })))
            }
            "concat" => {
                let mut out = items.as_ref().clone();
                for other in std::iter::once(function).take(usize::from(given)).chain(args) {
                    match other {
                        Value::Arr(inner) => out.extend(inner.iter().cloned()),
                        other => out.push(other),
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            _ => unread(line, format!(".{name}, which the engine has no model for")),
        }
    }

    /// An instance of a class of the model: its fields, and the tag it was declared with.
    /// `{ _tag, [key]: value }`: how the library writes an option and a result.
    /// A field of what a handler is given that the engine does not give: on a real platform
    /// it is there, so reading it as `undefined` would be another answer.
    fn ungiven<T>(&self, key: Sym) -> Res<T> {
        unread(
            0,
            format!(
                ".{} of what a handler is given, which the engine does not give one",
                self.names.text(key)
            ),
        )
    }

    /// Whether an object is one the library made, which can be piped: an option or a result.
    /// Where a search of a list starts: the place given, counted from the end where it is
    /// below nothing.
    fn from(&self, given: Option<&Value>, length: usize, line: u32) -> Res<usize> {
        match given {
            None | Some(Value::Undef) => Ok(0),
            Some(Value::Num(at)) => {
                let at = if at.is_nan() { 0.0 } else { at.trunc() };
                let at = if at < 0.0 {
                    (length as f64 + at).max(0.0)
                } else {
                    at
                };
                Ok(at.min(length as f64) as usize)
            }
            Some(_) => unread(line, "a place to search from that is no number"),
        }
    }

    /// What the language itself gives under a name of its own: `Number.isInteger`.
    fn language(&self, of: &str, member: &str) -> Option<Value> {
        let number = |value: f64| Some(Value::Num(value));
        match (of, member) {
            ("Array", "isArray") => self
                .library_of(self.names.find("Array")?, self.names.find("isArray")?)
                .and_then(Result::ok),
            ("Number", "isInteger") => Some(lib(Lib::Native("isInteger"))),
            ("Number", "isFinite") => Some(lib(Lib::Native("isFinite"))),
            ("Number", "isNaN") => Some(lib(Lib::Native("isNaN"))),
            ("Number", "isSafeInteger") => Some(lib(Lib::Native("isSafeInteger"))),
            ("Number", "MAX_SAFE_INTEGER") => number(9_007_199_254_740_991.0),
            ("Number", "MIN_SAFE_INTEGER") => number(-9_007_199_254_740_991.0),
            ("Number", "MAX_VALUE") => number(f64::MAX),
            ("Number", "MIN_VALUE") => number(5e-324),
            ("Number", "EPSILON") => number(f64::EPSILON),
            ("Number", "POSITIVE_INFINITY") => number(f64::INFINITY),
            ("Number", "NEGATIVE_INFINITY") => number(f64::NEG_INFINITY),
            ("Number", "NaN") => number(f64::NAN),
            _ => None,
        }
    }

    /// What a loop reads of something the library makes, where it can be looped over: its
    /// items. One whose items are in an order the engine does not follow is not read past
    /// the first.
    pub(crate) fn iterated(&self, value: &Value) -> Option<Res<Arc<Vec<Value>>>> {
        let Value::Obj(obj) = value else { return None };
        self.kind_made(value)?;
        let items = match obj.get(self.names.find("\u{1}iterate")?)? {
            Value::Arr(items) => items.clone(),
            _ => return None,
        };
        let unordered = self
            .names
            .find("\u{1}unordered")
            .and_then(|key| obj.get(key))
            .is_some_and(Value::truthy);
        Some(if unordered && items.len() > 1 {
            unread(
                0,
                "the order a hash map or a hash set gives what it holds in, which the engine does not follow",
            )
        } else {
            Ok(items)
        })
    }

    /// Something the library makes that is of a kind of its own: an exit, a cause, a chunk.
    /// Its fields are the ones given, and code reads them as it reads an object's.
    pub(crate) fn made_of(&self, kind: &str, fields: Vec<(Sym, Value)>) -> Value {
        Value::Obj(Arc::new(Obj {
            class: Some(self.names.met(&format!("#{kind}"))),
            fields,
        }))
    }

    /// Whether something is of a kind the library makes: `#Exit`.
    pub(crate) fn kind_made(&self, value: &Value) -> Option<&str> {
        match value {
            Value::Obj(obj) => obj
                .class
                .map(|class| self.names.text(class))
                .and_then(|name| name.strip_prefix('#')),
            _ => None,
        }
    }

    /// Whether a field is one the library keeps on what it makes and the engine does not.
    pub(crate) fn kept(&self, obj: &Obj, key: &str) -> bool {
        let Some(kind) = obj
            .class
            .map(|class| self.names.text(class))
            .and_then(|name| name.strip_prefix('#'))
        else {
            return false;
        };
        crate::native::KEPT
            .iter()
            .any(|(of, keys)| *of == kind && keys.contains(&key))
    }

    /// How an effect ended, as an exit: with a value, or with the one reason it failed for.
    pub(crate) fn exit(&self, ended: Result<Value, (&str, &str, Value)>) -> Value {
        let names = &self.names;
        match ended {
            Ok(value) => self.made_of(
                "Exit",
                vec![(self.tag, Value::str("Success")), (names.met("value"), value)],
            ),
            Err((tag, key, held)) => {
                let reason = self.made_of(
                    "Reason",
                    vec![(self.tag, Value::str(tag)), (names.met(key), held)],
                );
                let cause = self.made_of(
                    "Cause",
                    vec![(names.met("reasons"), Value::Arr(Arc::new(vec![reason])))],
                );
                self.made_of(
                    "Exit",
                    vec![(self.tag, Value::str("Failure")), (names.met("cause"), cause)],
                )
            }
        }
    }

    /// The text a key of a context is named by, with what gives its value where nothing
    /// provides it: nothing for what is no key.
    pub(crate) fn service(&self, value: &Value) -> Option<(Arc<str>, Option<Value>)> {
        let Value::Lib(inner) = value else { return None };
        let Lib::Callable(_, fields) = &**inner else {
            return None;
        };
        let Some(Value::Str(key)) = fields.get(self.names.find("\u{1}service")?) else {
            return None;
        };
        let default = self
            .names
            .find("\u{1}reference")
            .and_then(|marked| fields.get(marked))
            .and_then(|_| fields.get(self.names.find("defaultValue")?).cloned());
        Some((key.clone(), default))
    }

    /// A time in UTC, as `DateTime` makes a moment of it.
    pub(crate) fn moment(&self, time: f64) -> Value {
        let [kind, at, same] = self.moment;
        Value::Obj(Arc::new(Obj {
            class: Some(kind),
            fields: vec![
                (self.tag, Value::str("Utc")),
                (at, Value::Num(time)),
                (
                    same,
                    Value::Arr(Arc::new(vec![Value::str("Utc"), Value::Num(time)])),
                ),
            ],
        }))
    }

    /// How an effect ended that failed, with the cause it failed for.
    pub(crate) fn ended(&self, cause: Value) -> Value {
        self.made_of(
            "Exit",
            vec![
                (self.tag, Value::str("Failure")),
                (self.names.met("cause"), cause),
            ],
        )
    }

    /// The reasons a cause holds.
    fn reasons(&self, cause: &Value) -> Option<Arc<Vec<Value>>> {
        match cause {
            Value::Obj(cause) => match cause.get(self.names.find("reasons")?) {
                Some(Value::Arr(reasons)) => Some(reasons.clone()),
                _ => None,
            },
            _ => None,
        }
    }

    /// The first failure of a cause that holds only failures: nothing for one of defects.
    pub(crate) fn first_failure(&self, cause: &Value) -> Option<Value> {
        match self.reasons(cause)?.first()? {
            Value::Obj(reason) if matches!(reason.get(self.tag), Some(Value::Str(tag)) if &**tag == "Fail") => {
                reason.get(self.names.find("error")?).cloned()
            }
            _ => None,
        }
    }

    /// A cause with each failure it holds changed.
    fn failures_mapped(
        &self,
        cause: &Value,
        function: &Value,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        let Some(reasons) = self.reasons(cause) else {
            return unread(line, "a cause that holds no reasons");
        };
        if self.first_failure(cause).is_none() {
            return Ok(cause.clone());
        }
        let mut out = Vec::with_capacity(reasons.len());
        for reason in reasons.iter() {
            let error = match reason {
                Value::Obj(reason) => self.names.find("error").and_then(|key| reason.get(key).cloned()),
                _ => None,
            };
            let Some(error) = error else {
                return unread(line, "a cause of failures and of something else");
            };
            let error = self.call(function, vec![error], line, host)?;
            out.push(self.made_of(
                "Reason",
                vec![(self.tag, Value::str("Fail")), (self.names.met("error"), error)],
            ));
        }
        Ok(self.made_of(
            "Cause",
            vec![(self.names.met("reasons"), Value::Arr(Arc::new(out)))],
        ))
    }

    /// Whether an object is an option or a result, as far as can be told: the library
    /// holds the tag of one where a plain object does not, so its own fields are not these.
    pub(crate) fn optional(&self, obj: &Obj) -> bool {
        obj.class.is_none()
            && matches!(
                obj.get(self.tag),
                Some(Value::Str(tag)) if matches!(&**tag, "Some" | "None" | "Success" | "Failure")
            )
    }

    pub(crate) fn piped(&self, obj: &Obj) -> bool {
        obj.class
            .is_some_and(|class| self.names.text(class).starts_with('#'))
            || matches!(
                obj.get(self.tag),
                Some(Value::Str(tag)) if matches!(
                    &**tag,
                    "Some" | "None" | "Success" | "Failure" | "TypeMatcher" | "ValueMatcher"
                )
            )
    }

    /// `Option.some(value)`: it holds its value even where that is not there.
    pub(crate) fn some(&self, value: Value) -> Value {
        let mut fields = vec![(self.tag, Value::str("Some")), (self.names.met("value"), value)];
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    }

    pub(crate) fn tagged(&self, tag: &str, key: &str, value: Value) -> Value {
        let mut fields = vec![(self.tag, Value::str(tag))];
        if !matches!(value, Value::Undef) {
            fields.push((self.names.met(key), value));
        }
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj { class: None, fields }))
    }

    /// What the code says a schema is: one it made, or one the library names.
    pub fn described(&self, value: &Value) -> Type {
        let Value::Lib(inner) = value else {
            return Type::Any;
        };
        let number = |int, finite| Type::Num {
            int,
            finite,
            min: None,
            max: None,
            xmin: None,
            xmax: None,
        };
        match &**inner {
            Lib::Schema(described) => described.ty.clone(),
            Lib::Member(module, member) if self.names.text(*module) == "Schema" => {
                match self.names.text(*member) {
                    "String" => Type::TEXT,
                    "Boolean" => Type::Bool,
                    "Null" => Type::Null,
                    "Undefined" => Type::Undef,
                    "Number" => number(false, false),
                    "Finite" => number(false, true),
                    "Int" => number(true, true),
                    "Natural" | "Port" => Type::Num {
                        int: true,
                        finite: true,
                        min: Some(0.0),
                        max: (self.names.text(*member) == "Port").then_some(65535.0),
                        xmin: None,
                        xmax: None,
                    },
                    _ => Type::Any,
                }
            }
            _ => Type::Any,
        }
    }

    /// What one of the schemas of numbers says a value is.
    fn described_member(&self, member: &str) -> Type {
        let number = |int, finite| Type::Num {
            int,
            finite,
            min: None,
            max: None,
            xmin: None,
            xmax: None,
        };
        match member {
            "Int" => number(true, true),
            _ => number(false, false),
        }
    }

    /// What a schema is to `Schema.is` and to decoding, where it is read.
    pub(crate) fn shaped(&self, schema: &Value) -> Option<Shape> {
        let Value::Lib(inner) = schema else {
            return None;
        };
        let typed = |ty: Type| whole(&ty).then_some(Shape::Ty(ty));
        match &**inner {
            Lib::Schema(described) => match &described.shape {
                Some(shape) if !matches!(**shape, Shape::Check(_)) => Some((**shape).clone()),
                Some(_) => None,
                None => typed(described.ty.clone()),
            },
            Lib::Member(module, member) if self.names.text(*module) == "Schema" => {
                match self.names.text(*member) {
                    "NonEmptyString" => Some(Shape::Str(vec![Check::Len(1, None)])),
                    "Char" => Some(Shape::Str(vec![Check::Len(1, Some(1))])),
                    "Trimmed" => Some(Shape::Str(vec![Check::Trimmed])),
                    "Unknown" | "Any" => Some(Shape::Unknown),
                    "Void" => Some(Shape::Void),
                    "Duration" => Some(Shape::Made(Made::Is("Duration", "isDuration"))),
                    "BigDecimal" => Some(Shape::Made(Made::Is("BigDecimal", "isBigDecimal"))),
                    "DateTimeUtc" => Some(Shape::Made(Made::Is("DateTime", "isUtc"))),
                    "Rational" => Some(Shape::Made(Made::Is("Rational", "isRational"))),
                    "DateTimeZoned" => Some(Shape::Made(Made::Is("DateTime", "isZoned"))),
                    "TimeZone" => Some(Shape::Made(Made::Is("DateTime", "isTimeZone"))),
                    "TimeZoneOffset" => Some(Shape::Made(Made::Is("DateTime", "isTimeZoneOffset"))),
                    // No value a model holds is a symbol.
                    "Symbol" => Some(Shape::Union(Vec::new())),
                    "DurationFromMillis" => Some(Shape::Made(Made::From(
                        "Duration",
                        "isDuration",
                        Box::new(Shape::Ty(self.described_member("Number"))),
                        ("millis", false),
                        ("toMillis", false),
                    ))),
                    "DurationFromNanos" => Some(Shape::Made(Made::From(
                        "Duration",
                        "isDuration",
                        Box::new(Shape::Big(Vec::new())),
                        ("nanos", false),
                        ("toNanos", true),
                    ))),
                    "DateTimeUtcFromMillis" => Some(Shape::Made(Made::From(
                        "DateTime",
                        "isUtc",
                        Box::new(Shape::Ty(self.described_member("Int"))),
                        ("make", true),
                        ("toEpochMillis", false),
                    ))),
                    "RationalFromString" => Some(Shape::Made(Made::From(
                        "Rational",
                        "isRational",
                        Box::new(Shape::Ty(Type::TEXT)),
                        ("fromString", true),
                        ("format", false),
                    ))),
                    // What a duration is written back as is its own text, which is not followed.
                    "DurationFromString" => Some(Shape::Made(Made::From(
                        "Duration",
                        "isDuration",
                        Box::new(Shape::Ty(Type::TEXT)),
                        ("fromInput", true),
                        ("", false),
                    ))),
                    "BigDecimalFromString" => Some(Shape::Made(Made::From(
                        "BigDecimal",
                        "isBigDecimal",
                        Box::new(Shape::Ty(Type::TEXT)),
                        ("fromString", true),
                        ("format", false),
                    ))),
                    "StringForLiteralAutocomplete" => Some(Shape::Ty(Type::TEXT)),
                    "TrueLiterals" | "FalseLiterals" => Some(Shape::Union(
                        if self.names.text(*member) == "TrueLiterals" {
                            ["true", "yes", "on", "1", "y"]
                        } else {
                            ["false", "no", "off", "0", "n"]
                        }
                        .iter()
                        .map(|text| {
                            Shape::Ty(Type::Lit {
                                value: serde_json::Value::String(text.to_string()),
                            })
                        })
                        .collect(),
                    )),
                    "NumberFromString" => Some(Shape::Codec(Codec::NumberFromString(false))),
                    "FiniteFromString" => Some(Shape::Codec(Codec::NumberFromString(true))),
                    "Trim" => Some(Shape::Codec(Codec::Trim)),
                    "BooleanFromBit" => Some(Shape::Codec(Codec::BooleanFromBit)),
                    "BooleanLiterals" => Some(Shape::Codec(Codec::BooleanLiterals)),
                    "StringFromBase64" => Some(Shape::Codec(Codec::Base64(false))),
                    "StringFromBase64Url" => Some(Shape::Codec(Codec::Base64(true))),
                    "StringFromHex" => Some(Shape::Codec(Codec::Hex)),
                    "StringFromUriComponent" => Some(Shape::Codec(Codec::Uri)),
                    "UnknownFromJsonString" => Some(Shape::Codec(Codec::Json)),
                    "BigIntFromString" => Some(Shape::Codec(Codec::BigIntFromString)),
                    "Never" => Some(Shape::Union(Vec::new())),
                    "ObjectKeyword" => Some(Shape::Object),
                    "BigInt" => Some(Shape::Big(Vec::new())),
                    "PropertyKey" => Some(Shape::Union(vec![
                        Shape::Ty(Type::TEXT),
                        Shape::Ty(Type::Num {
                            int: false,
                            finite: true,
                            min: None,
                            max: None,
                            xmin: None,
                            xmax: None,
                        }),
                    ])),
                    "Json" | "MutableJson" => Some(Shape::Json),
                    "JsonObject" => Some(Shape::Record(Box::new(Shape::Json), 0, None)),
                    _ => typed(self.described(schema)),
                }
            }
            _ => None,
        }
    }

    /// `Schema.member(...args)` as `Schema.is` and decoding read it: nothing where a part of
    /// it is not read.
    fn shape_of(&self, member: &str, args: &[Value]) -> Option<Shape> {
        let fields = |given: &Value, tag: Option<&str>| {
            let Value::Obj(given) = given else {
                return None;
            };
            let mut fields = Vec::with_capacity(given.fields.len() + 1);
            if let Some(tag) = tag {
                fields.push((
                    Arc::from("_tag"),
                    Shape::Ty(Type::Lit {
                        value: serde_json::Value::String(tag.to_string()),
                    }),
                ));
            }
            for (name, schema) in &given.fields {
                fields.push((Arc::from(self.names.text(*name)), self.shaped(schema)?));
            }
            Some(Shape::Struct(fields))
        };
        let length = |at: usize| match args.get(at) {
            Some(Value::Num(length))
                if length.fract() == 0.0 && *length >= 0.0 && *length <= 4294967295.0 =>
            {
                Some(*length as usize)
            }
            _ => None,
        };
        let text = |check: fn(Arc<str>) -> Check| match args {
            [Value::Str(text)] => Some(Shape::Check(check(text.clone()))),
            _ => None,
        };
        let bare = |check: Check| args.is_empty().then_some(Shape::Check(check));
        let with = |others: Vec<Shape>| {
            let mut of = vec![self.shaped(args.first()?)?];
            of.extend(others);
            (args.len() == 1).then_some(Shape::Union(of))
        };
        match member {
            "Struct" if args.len() == 1 => fields(&args[0], None),
            "TaggedStruct" if args.len() == 2 => match &args[0] {
                Value::Str(tag) => fields(&args[1], Some(tag)),
                _ => None,
            },
            "TaggedUnion" if args.len() == 1 => {
                let Value::Obj(given) = &args[0] else {
                    return None;
                };
                given
                    .fields
                    .iter()
                    .map(|(name, of)| fields(of, Some(self.names.text(*name))))
                    .collect::<Option<_>>()
                    .map(Shape::Union)
            }
            "Union" if args.len() == 1 => match &args[0] {
                Value::Arr(members) => members
                    .iter()
                    .map(|member| self.shaped(member))
                    .collect::<Option<_>>()
                    .map(Shape::Union),
                _ => None,
            },
            "Tuple" if args.len() == 1 => match &args[0] {
                Value::Arr(members) => members
                    .iter()
                    .map(|member| self.shaped(member))
                    .collect::<Option<_>>()
                    .map(Shape::Tuple),
                _ => None,
            },
            "Array" | "NonEmptyArray" if args.len() == 1 => Some(Shape::List(
                Box::new(self.shaped(&args[0])?),
                usize::from(member == "NonEmptyArray"),
                None,
            )),
            // An object of any keys, where a key is any text: and of the keys that are
            // named, where a key is one of some texts.
            "Record" if args.len() == 2 => {
                let of = self.shaped(&args[1])?;
                let named = |ty: &Type| match ty {
                    Type::Lit {
                        value: serde_json::Value::String(key),
                    } => Some((Arc::from(key.as_str()), of.clone())),
                    _ => None,
                };
                match self.shaped(&args[0])? {
                    Shape::Ty(Type::TEXT) => Some(Shape::Record(Box::new(of), 0, None)),
                    Shape::Ty(key @ Type::Lit { .. }) => Some(Shape::Struct(vec![named(&key)?])),
                    Shape::Ty(Type::Union { of: keys }) if !keys.is_empty() => {
                        keys.iter().map(named).collect::<Option<_>>().map(Shape::Struct)
                    }
                    _ => None,
                }
            }
            "TupleWithRest" if args.len() == 2 => match (self.shaped(&args[0])?, &args[1]) {
                (Shape::Tuple(first), Value::Arr(rest)) if rest.len() == 1 => {
                    Some(Shape::TupleRest(first, Box::new(self.shaped(&rest[0])?)))
                }
                _ => None,
            },
            "StructWithRest" if args.len() == 2 => match (self.shaped(&args[0])?, &args[1]) {
                (Shape::Struct(fields), Value::Arr(rest)) if rest.len() == 1 => {
                    match self.shaped(&rest[0])? {
                        Shape::Record(of, 0, None) => Some(Shape::StructRest(fields, of)),
                        _ => None,
                    }
                }
                _ => None,
            },
            // The values of an object, each a text or a number: a number's own name, which
            // an enum of the language writes back, is no value of it.
            "Enum" if args.len() == 1 => {
                let Value::Obj(given) = &args[0] else {
                    return None;
                };
                let mut of = Vec::new();
                for (_, value) in &given.fields {
                    let back = match value {
                        Value::Str(text) => self.names.find(text),
                        Value::Num(number) if number.fract() == 0.0 && number.abs() < 1e15 => {
                            self.names.find(&format!("{}", *number as i64))
                        }
                        Value::Num(number) if number.is_finite() => None,
                        _ => return None,
                    };
                    if matches!(back.and_then(|key| given.get(key)), Some(Value::Num(_))) {
                        continue;
                    }
                    of.push(Shape::Ty(Type::Lit {
                        value: match value {
                            Value::Str(text) => serde_json::Value::String(text.to_string()),
                            Value::Num(number) => serde_json::Number::from_f64(*number)?.into(),
                            _ => return None,
                        },
                    }));
                }
                Some(Shape::Union(of))
            }
            // What changes nothing of what a schema takes.
            "mutable" | "mutableKey" if args.len() == 1 => self.shaped(&args[0]),
            "toType" if args.len() == 1 => Some(Shape::TypeOf(Box::new(self.shaped(&args[0])?))),
            "toEncoded" if args.len() == 1 => Some(Shape::EncodedOf(Box::new(self.shaped(&args[0])?))),
            "Option" if args.len() == 1 => Some(Shape::OptionOf(Box::new(self.shaped(&args[0])?))),
            "OptionFromNullOr" | "OptionFromUndefinedOr" if args.len() == 1 => Some(Shape::OptionFrom(
                member == "OptionFromNullOr",
                Box::new(self.shaped(&args[0])?),
            )),
            "revealCodec" | "revealBottom" if args.len() == 1 => self.shaped(&args[0]),
            "Chunk" if args.len() == 1 => Some(Shape::Made(Made::Each(
                "Chunk",
                "isChunk",
                "toArray",
                "fromIterable",
                Box::new(self.shaped(&args[0])?),
            ))),
            "HashSet" if args.len() == 1 => Some(Shape::Made(Made::Each(
                "HashSet",
                "isHashSet",
                "",
                "fromIterable",
                Box::new(self.shaped(&args[0])?),
            ))),
            "HashMap" if args.len() == 2 => Some(Shape::Made(Made::Each(
                "HashMap",
                "isHashMap",
                "toEntries",
                "fromIterable",
                Box::new(Shape::Tuple(vec![self.shaped(&args[0])?, self.shaped(&args[1])?])),
            ))),
            "Redacted" | "RedactedFromValue" if args.len() == 1 => Some(Shape::Made(Made::Redacted(
                Box::new(self.shaped(&args[0])?),
                member == "RedactedFromValue",
            ))),
            "fromJsonString" if args.len() == 1 => Some(Shape::Compose(
                Box::new(Shape::Codec(Codec::Json)),
                Box::new(self.shaped(&args[0])?),
            )),
            "makeFilter" => match args {
                [filter @ Value::Fn(_)] => Some(Shape::Check(Check::Call(filter.clone(), false))),
                _ => None,
            },
            "isMultipleOf" => match args {
                [Value::Num(divisor)] if divisor.is_finite() && *divisor != 0.0 => {
                    Some(Shape::Check(Check::Multiple(divisor.abs())))
                }
                _ => None,
            },
            "isUnique" => bare(Check::Unique),
            "isUniqueKey" => bare(Check::UniqueKey),
            "isPropertyNames" if args.len() == 1 => {
                Some(Shape::Check(Check::Keys(Box::new(self.shaped(&args[0])?))))
            }
            // A decimal held to a bound, by the library's own order of decimals.
            "isGreaterThanBigDecimal"
            | "isGreaterThanOrEqualToBigDecimal"
            | "isLessThanBigDecimal"
            | "isLessThanOrEqualToBigDecimal"
                if args.len() == 1 =>
            {
                let compare: &'static str = match member {
                    "isGreaterThanBigDecimal" => "isGreaterThan",
                    "isGreaterThanOrEqualToBigDecimal" => "isGreaterThanOrEqualTo",
                    "isLessThanBigDecimal" => "isLessThan",
                    _ => "isLessThanOrEqualTo",
                };
                Some(Shape::Check(Check::Library(
                    "BigDecimal",
                    compare,
                    vec![args[0].clone()],
                )))
            }
            "isBetweenBigDecimal" if args.len() == 1 => {
                let Value::Obj(options) = &args[0] else {
                    return None;
                };
                let held = |name: &str| self.names.find(name).and_then(|key| options.get(key));
                let open = |name: &str| match held(name) {
                    None | Some(Value::Undef) => Some(false),
                    Some(Value::Bool(open)) => Some(*open),
                    _ => None,
                };
                let least = held("minimum")?.clone();
                let most = held("maximum")?.clone();
                Some(Shape::Check(Check::All(vec![
                    Check::Library(
                        "BigDecimal",
                        if open("exclusiveMinimum")? {
                            "isGreaterThan"
                        } else {
                            "isGreaterThanOrEqualTo"
                        },
                        vec![least],
                    ),
                    Check::Library(
                        "BigDecimal",
                        if open("exclusiveMaximum")? {
                            "isLessThan"
                        } else {
                            "isLessThanOrEqualTo"
                        },
                        vec![most],
                    ),
                ])))
            }
            "makeFilterGroup" => match args {
                [Value::Arr(checks)] => checks
                    .iter()
                    .map(|check| match check {
                        Value::Lib(inner) => match &**inner {
                            Lib::Schema(described) => match described.shape.as_deref() {
                                Some(Shape::Check(check)) if !matches!(check, Check::Number) => {
                                    Some(check.clone())
                                }
                                _ => None,
                            },
                            _ => None,
                        },
                        _ => None,
                    })
                    .collect::<Option<_>>()
                    .map(|all| Shape::Check(Check::All(all))),
                _ => None,
            },
            "ArrayEnsure" if args.len() == 1 => Some(Shape::Ensure(Box::new(self.shaped(&args[0])?))),
            "UniqueArray" if args.len() == 1 => Some(Shape::Checked(
                Box::new(Shape::List(Box::new(self.shaped(&args[0])?), 0, None)),
                vec![Check::Unique],
            )),
            "suspend" => match args {
                [thunk @ Value::Fn(_)] => Some(Shape::Suspend(thunk.clone())),
                _ => None,
            },
            // What a field that may be left out, or hold nothing, was before.
            "required" if args.len() == 1 => match self.shaped(&args[0])? {
                Shape::Optional(inner) => match *inner {
                    Shape::Union(mut of) if of.len() == 2 => Some(of.remove(0)),
                    _ => None,
                },
                _ => None,
            },
            "Result" if args.len() == 2 => Some(Shape::ResultOf(
                Box::new(self.shaped(&args[0])?),
                Box::new(self.shaped(&args[1])?),
            )),
            "OptionFromNullishOr" if args.len() == 1 => {
                Some(Shape::OptionNullish(Box::new(self.shaped(&args[0])?)))
            }
            "OptionFromOptionalKey" | "OptionFromOptional" | "OptionFromOptionalNullOr"
                if args.len() == 1 =>
            {
                Some(Shape::OptionField(
                    member != "OptionFromOptionalKey",
                    member == "OptionFromOptionalNullOr",
                    Box::new(self.shaped(&args[0])?),
                ))
            }
            "tagDefaultOmit" => match args {
                [Value::Str(tag)] => Some(Shape::TagOmit(tag.clone())),
                _ => None,
            },
            "isGreaterThanBigInt"
            | "isGreaterThanOrEqualToBigInt"
            | "isLessThanBigInt"
            | "isLessThanOrEqualToBigInt" => match args {
                [Value::Big(bound)] => {
                    let end = Some((bound.clone(), member.contains("OrEqualTo")));
                    Some(Shape::Check(if member.starts_with("isGreater") {
                        Check::BigBound(end, None)
                    } else {
                        Check::BigBound(None, end)
                    }))
                }
                _ => None,
            },
            "isBetweenBigInt" if args.len() == 1 => {
                let Value::Obj(options) = &args[0] else {
                    return None;
                };
                let held = |name: &str| self.names.find(name).and_then(|key| options.get(key));
                let end = |name: &str| match held(name) {
                    Some(Value::Big(bound)) => Some(bound.clone()),
                    _ => None,
                };
                let open = |name: &str| match held(name) {
                    None | Some(Value::Undef) => Some(false),
                    Some(Value::Bool(open)) => Some(*open),
                    _ => None,
                };
                Some(Shape::Check(Check::BigBound(
                    Some((end("minimum")?, !open("exclusiveMinimum")?)),
                    Some((end("maximum")?, !open("exclusiveMaximum")?)),
                )))
            }
            // What a field was before it was let be changed, or left out.
            "readonlyKey" if args.len() == 1 => self.shaped(&args[0]),
            "requiredKey" if args.len() == 1 => match self.shaped(&args[0])? {
                Shape::Optional(inner) => Some(*inner),
                _ => None,
            },
            "isMinCodePoints" if args.len() == 1 => Some(Shape::Check(Check::Points(length(0)?, None))),
            "isMaxCodePoints" if args.len() == 1 => Some(Shape::Check(Check::Points(0, Some(length(0)?)))),
            "isBetweenCodePoints" if args.len() == 2 => {
                Some(Shape::Check(Check::Points(length(0)?, Some(length(1)?))))
            }
            "isBase64" => bare(Check::Base64(false)),
            "isBase64Url" => bare(Check::Base64(true)),
            // The patterns the library writes for these.
            "isUUID" | "isGUID" | "isULID" | "isAscii" | "isStringFinite" | "isStringBigInt" => {
                const HEX: &str = "[0-9a-fA-F]";
                let finite = r"[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[Ee][+-]?\d+)?";
                let (source, flags) = match (member, args) {
                    ("isUUID", [] | [Value::Undef]) => (
                        format!(
                            "^({HEX}{{8}}-{HEX}{{4}}-[1-8]{HEX}{{3}}-[89abAB]{HEX}{{3}}-{HEX}{{12}}|00000000-0000-0000-0000-000000000000|[fF]{{8}}-[fF]{{4}}-[fF]{{4}}-[fF]{{4}}-[fF]{{12}})$"
                        ),
                        "",
                    ),
                    ("isUUID", [Value::Num(version)])
                        if version.fract() == 0.0 && (1.0..=8.0).contains(version) =>
                    {
                        (
                            format!(
                                "^({HEX}{{8}}-{HEX}{{4}}-{version}{HEX}{{3}}-[89abAB]{HEX}{{3}}-{HEX}{{12}})$"
                            ),
                            "",
                        )
                    }
                    ("isGUID", []) => (
                        format!("^({HEX}{{8}}-{HEX}{{4}}-{HEX}{{4}}-{HEX}{{4}}-{HEX}{{12}})$"),
                        "u",
                    ),
                    ("isULID", []) => ("^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$".to_string(), "u"),
                    ("isAscii", []) => (r"^[\x00-\x7F]*$".to_string(), "u"),
                    ("isStringFinite", []) => (format!("^{finite}$"), ""),
                    ("isStringBigInt", []) => (r"^-?\d+$".to_string(), ""),
                    _ => return None,
                };
                crate::regex::Regex::new(&source, flags)
                    .ok()
                    .map(|pattern| Shape::Check(Check::Pattern(Arc::new(pattern))))
            }
            "isPattern" => match args {
                [Value::Lib(inner)] => match &**inner {
                    Lib::Regex(regex) => Some(Shape::Check(Check::Pattern(regex.clone()))),
                    _ => None,
                },
                _ => None,
            },
            "isMinProperties" if args.len() == 1 => Some(Shape::Check(Check::Props(length(0)?, None))),
            "isMaxProperties" if args.len() == 1 => Some(Shape::Check(Check::Props(0, Some(length(0)?)))),
            "isBetweenProperties" if args.len() == 2 => {
                Some(Shape::Check(Check::Props(length(0)?, Some(length(1)?))))
            }
            "NullOr" => with(vec![Shape::Ty(Type::Null)]),
            "UndefinedOr" => with(vec![Shape::Ty(Type::Undef)]),
            "NullishOr" => with(vec![Shape::Ty(Type::Null), Shape::Ty(Type::Undef)]),
            "optional" => with(vec![Shape::Ty(Type::Undef)]).map(|of| Shape::Optional(Box::new(of))),
            "optionalKey" if args.len() == 1 => Some(Shape::Optional(Box::new(self.shaped(&args[0])?))),
            "isGreaterThan"
            | "isGreaterThanOrEqualTo"
            | "isLessThan"
            | "isLessThanOrEqualTo"
            | "isBetween"
            | "isInt"
            | "isFinite"
            | "isInt32"
            | "isUint32" => Some(Shape::Check(Check::Number)),
            "isMinLength" if args.len() == 1 => Some(Shape::Check(Check::Len(length(0)?, None))),
            "isMaxLength" if args.len() == 1 => Some(Shape::Check(Check::Len(0, Some(length(0)?)))),
            "isBetweenLength" if args.len() == 2 => {
                Some(Shape::Check(Check::Len(length(0)?, Some(length(1)?))))
            }
            "isNonEmpty" => bare(Check::Len(1, None)),
            "isStartingWith" => text(Check::StartsWith),
            "isEndingWith" => text(Check::EndsWith),
            "isIncluding" => text(Check::Includes),
            "isTrimmed" => bare(Check::Trimmed),
            "isLowercased" => bare(Check::Lower),
            "isUppercased" => bare(Check::Upper),
            "isCapitalized" => bare(Check::Capitalized),
            "isUncapitalized" => bare(Check::Uncapitalized),
            _ => None,
        }
    }

    /// A schema held to checks of a text or of a list, as `Schema.is` and decoding read it.
    fn shape_checked(&self, schema: &Value, checks: &[Value]) -> Option<Shape> {
        let mut shape = self.shaped(schema)?;
        let mut flat = Vec::with_capacity(checks.len());
        for check in checks {
            let Value::Lib(inner) = check else {
                return None;
            };
            let Lib::Schema(described) = &**inner else {
                return None;
            };
            match described.shape.as_deref() {
                Some(Shape::Check(Check::All(all))) => flat.extend(all.iter().cloned()),
                Some(Shape::Check(check)) => flat.push(check.clone()),
                _ => return None,
            }
        }
        for check in &flat {
            if matches!(check, Check::Number) {
                return None;
            }
            let between = |min: usize, max: Option<usize>, least: usize, most: Option<usize>| {
                (
                    min.max(least),
                    match (max, most) {
                        (Some(held), Some(most)) => Some(held.min(most)),
                        (held, most) => held.or(most),
                    },
                )
            };
            shape = match (shape, check) {
                (
                    Shape::Checked(base, mut checks),
                    check @ (Check::Call(..)
                    | Check::Multiple(_)
                    | Check::Unique
                    | Check::Library(..)
                    | Check::Keys(_)
                    | Check::UniqueKey),
                ) => {
                    checks.push(check.clone());
                    Shape::Checked(base, checks)
                }
                (
                    shape,
                    check @ (Check::Call(..)
                    | Check::Multiple(_)
                    | Check::Unique
                    | Check::Library(..)
                    | Check::Keys(_)
                    | Check::UniqueKey),
                ) => Shape::Checked(Box::new(shape), vec![check.clone()]),
                (Shape::Record(of, min, max), Check::Props(least, most)) => {
                    let (min, max) = between(min, max, *least, *most);
                    Shape::Record(of, min, max)
                }
                (_, Check::Props(..)) => return None,
                (Shape::Big(mut checks), check @ Check::BigBound(..)) => {
                    checks.push(check.clone());
                    Shape::Big(checks)
                }
                (_, Check::BigBound(..)) => return None,
                (Shape::Ty(Type::String { min, max }), check) => {
                    let mut checks = Vec::new();
                    if min.is_some() || max.is_some() {
                        checks.push(Check::Len(min.unwrap_or(0), max));
                    }
                    checks.push(check.clone());
                    Shape::Str(checks)
                }
                (Shape::Str(mut checks), check) => {
                    checks.push(check.clone());
                    Shape::Str(checks)
                }
                (Shape::Ty(Type::List { of }), Check::Len(least, most)) => {
                    Shape::List(Box::new(Shape::Ty(*of)), *least, *most)
                }
                (Shape::List(of, min, max), Check::Len(least, most)) => Shape::List(
                    of,
                    min.max(*least),
                    match (max, *most) {
                        (Some(held), Some(most)) => Some(held.min(most)),
                        (held, most) => held.or(most),
                    },
                ),
                _ => return None,
            };
        }
        Some(shape)
    }

    /// `Schema.member(...args)`, where what it makes is read: the rest stay what they were,
    /// schemas nothing is asked of.
    pub(crate) fn declared(&self, member: &str, args: &[Value]) -> Option<Described> {
        let plain = |ty| Described {
            ty,
            shape: None,
            ..Described::default()
        };
        let literal = |value: &Value| {
            Some(Type::Lit {
                value: match value {
                    Value::Str(text) => serde_json::Value::String(text.to_string()),
                    Value::Num(number) => serde_json::Number::from_f64(*number)?.into(),
                    Value::Bool(truth) => serde_json::Value::Bool(*truth),
                    Value::Null => serde_json::Value::Null,
                    _ => return None,
                },
            })
        };
        let fields = |given: &Value, tag: Option<&Value>| {
            let Value::Obj(given) = given else {
                return None;
            };
            let mut fields = indexmap::IndexMap::new();
            if let Some(tag) = tag {
                fields.insert("_tag".to_string(), literal(tag)?);
            }
            for (name, schema) in &given.fields {
                fields.insert(self.names.text(*name).to_string(), self.described(schema));
            }
            Some(Type::Struct {
                fields,
                names: std::sync::OnceLock::new(),
            })
        };
        type Bounds = (Option<f64>, Option<f64>, Option<f64>, Option<f64>);
        let bound = |at: fn(f64) -> Bounds| match args.first() {
            Some(Value::Num(limit)) if limit.is_finite() => {
                let (min, max, xmin, xmax) = at(*limit);
                Some(plain(Type::Num {
                    int: false,
                    finite: false,
                    min,
                    max,
                    xmin,
                    xmax,
                }))
            }
            _ => None,
        };
        match member {
            "Struct" => Some(plain(fields(args.first()?, None)?)),
            "TaggedStruct" => {
                let Some(Value::Str(tag)) = args.first() else {
                    return None;
                };
                let _ = tag;
                Some(plain(fields(args.get(1)?, args.first())?))
            }
            "TaggedUnion" => {
                let Some(Value::Obj(given)) = args.first() else {
                    return None;
                };
                let mut cases = Vec::with_capacity(given.fields.len());
                for (name, of) in &given.fields {
                    let tag: Arc<str> = Arc::from(self.names.text(*name));
                    let args = [Value::Str(tag.clone()), of.clone()];
                    let case = Described {
                        ty: fields(of, Some(&args[0]))?,
                        shape: self.shape_of("TaggedStruct", &args).map(Arc::new),
                        ..Described::default()
                    };
                    cases.push((tag, Arc::new(self.made_of_parts("TaggedStruct", &args, case))));
                }
                Some(Described {
                    ty: Type::Union {
                        of: cases.iter().map(|(_, case)| case.ty.clone()).collect(),
                    },
                    members: cases.iter().map(|(_, case)| case.clone()).collect(),
                    cases,
                    ..Described::default()
                })
            }
            "Union" => match args.first() {
                Some(Value::Arr(members)) => Some(plain(Type::Union {
                    of: members.iter().map(|member| self.described(member)).collect(),
                })),
                _ => None,
            },
            "Literal" | "tag" => Some(plain(literal(args.first()?)?)),
            "Literals" => match args.first() {
                Some(Value::Arr(values)) => Some(plain(Type::Union {
                    of: values.iter().map(literal).collect::<Option<_>>()?,
                })),
                _ => None,
            },
            "Array" => Some(plain(Type::List {
                of: Box::new(self.described(args.first()?)),
            })),
            "NullOr" => Some(plain(Type::Union {
                of: vec![self.described(args.first()?), Type::Null],
            })),
            // The field may be left out, or hold nothing: either way it reads as nothing.
            "optional" => Some(plain(Type::Union {
                of: vec![self.described(args.first()?), Type::Undef],
            })),
            "UndefinedOr" => Some(plain(Type::Union {
                of: vec![self.described(args.first()?), Type::Undef],
            })),
            "NullishOr" => Some(plain(Type::Union {
                of: vec![self.described(args.first()?), Type::Null, Type::Undef],
            })),
            // A number between two others: each end is one of them, unless it is said not.
            "isBetween" if args.len() == 1 => {
                let Value::Obj(options) = &args[0] else {
                    return None;
                };
                let held = |name: &str| self.names.find(name).and_then(|key| options.get(key));
                let end = |name: &str| match held(name) {
                    Some(Value::Num(limit)) if limit.is_finite() => Some(*limit),
                    _ => None,
                };
                let open = |name: &str| match held(name) {
                    None | Some(Value::Undef) => Some(false),
                    Some(Value::Bool(open)) => Some(*open),
                    _ => None,
                };
                let (least, most) = (end("minimum")?, end("maximum")?);
                let (above, below) = (open("exclusiveMinimum")?, open("exclusiveMaximum")?);
                Some(plain(Type::Num {
                    int: false,
                    finite: false,
                    min: (!above).then_some(least),
                    max: (!below).then_some(most),
                    xmin: above.then_some(least),
                    xmax: below.then_some(most),
                }))
            }
            // A whole number, a finite one, and a whole number of thirty-two bits.
            "isInt" | "isFinite" | "isInt32" | "isUint32" if args.is_empty() => {
                let bits = |least: f64, most: f64| (Some(least), Some(most));
                let (min, max) = match member {
                    "isInt32" => bits(-2147483648.0, 2147483647.0),
                    "isUint32" => bits(0.0, 4294967295.0),
                    _ => (None, None),
                };
                Some(plain(Type::Num {
                    int: member != "isFinite",
                    finite: true,
                    min,
                    max,
                    xmin: None,
                    xmax: None,
                }))
            }
            // A check on a number: what `schema.check(...)` holds its values to.
            "isGreaterThan" => bound(|limit| (None, None, Some(limit), None)),
            "isGreaterThanOrEqualTo" => bound(|limit| (Some(limit), None, None, None)),
            "isLessThan" => bound(|limit| (None, None, None, Some(limit))),
            "isLessThanOrEqualTo" => bound(|limit| (None, Some(limit), None, None)),
            _ => None,
        }
    }

    /// `schema.check(...checks)`: a number held to each bound. Nothing where the schema is
    /// no number or a check is not one of those: what its values are is then not said.
    fn checked(&self, schema: &Value, checks: &[Value]) -> Option<Described> {
        let Type::Num {
            mut int,
            mut finite,
            mut min,
            mut max,
            mut xmin,
            mut xmax,
        } = self.described(schema)
        else {
            return None;
        };
        let tighter = |held: &mut Option<f64>, with: Option<f64>, pick: fn(f64, f64) -> f64| {
            if let Some(with) = with {
                *held = Some(held.map_or(with, |held| pick(held, with)));
            }
        };
        for check in checks {
            let Value::Lib(inner) = check else {
                return None;
            };
            let Lib::Schema(check) = &**inner else {
                return None;
            };
            let Type::Num {
                int: whole,
                finite: ended,
                min: least,
                max: most,
                xmin: above,
                xmax: below,
            } = check.ty
            else {
                return None;
            };
            int |= whole;
            finite |= ended;
            tighter(&mut min, least, f64::max);
            tighter(&mut xmin, above, f64::max);
            tighter(&mut max, most, f64::min);
            tighter(&mut xmax, below, f64::min);
        }
        Some(Described {
            ty: Type::Num {
                int,
                finite,
                min,
                max,
                xmin,
                xmax,
            },
            shape: None,
            ..Described::default()
        })
    }

    /// What is said of any schema: one the code made, or one of the library's own.
    fn schema_of(&self, schema: &Value) -> Arc<Described> {
        if let Value::Lib(inner) = schema
            && let Lib::Schema(described) = &**inner
        {
            return described.clone();
        }
        let described = Described {
            ty: self.described(schema),
            shape: self.shaped(schema).map(Arc::new),
            class: matches!(schema, Value::Lib(inner) if matches!(**inner, Lib::Class(_))),
            ..Described::default()
        };
        Arc::new(described.sealed())
    }

    /// The schema another stands for, where it is one that is asked for later.
    pub(crate) fn later(&self, described: &Described) -> Option<Arc<Described>> {
        let made = self
            .call(described.later.as_ref()?, Vec::new(), 0, &mut None)
            .ok()?;
        Some(self.schema_of(&made))
    }

    /// A schema held to checks: a number to its bounds, and anything else to what is not read,
    /// so whether a value is one is no longer said. What `make` fills in and what tells its
    /// cases apart are what they were.
    fn held(&self, schema: &Value, checks: &[Value]) -> Described {
        let was = self.schema_of(schema);
        let is = self.checked(schema, checks).unwrap_or_else(|| Described {
            shape: self.shape_checked(schema, checks).map(Arc::new),
            ..Described::default()
        });
        Described {
            ty: is.ty,
            shape: is.shape,
            ..(*was).clone()
        }
    }

    /// What a schema made by `Schema.member(...args)` is made of, for `make` to fill in what
    /// is left out of any part of it.
    fn made_of_parts(&self, member: &str, args: &[Value], mut made: Described) -> Described {
        let fields = |given: Option<&Value>, tag: Option<&Value>| {
            let tag = tag.map(|tag| {
                let of = Described {
                    ty: self
                        .declared("Literal", std::slice::from_ref(tag))
                        .map_or(Type::Any, |of| of.ty),
                    filled: Some(Filled::Tag(tag.clone())),
                    ..Described::default()
                };
                (self.tag, Arc::new(of))
            });
            let given = match given {
                Some(Value::Obj(given)) => given.fields.as_slice(),
                _ => &[],
            };
            tag.into_iter()
                .chain(given.iter().map(|(name, of)| (*name, self.schema_of(of))))
                .collect()
        };
        let of = |at: usize| args.get(at).map(|schema| self.schema_of(schema));
        match member {
            "Struct" => made.fields = fields(args.first(), None),
            "TaggedStruct" => made.fields = fields(args.get(1), args.first()),
            "TaggedUnion" => {}
            "Union" => {
                if let Some(Value::Arr(members)) = args.first() {
                    made.members = members.iter().map(|member| self.schema_of(member)).collect();
                }
            }
            // Only the field itself keeps what is given where it is left out: a union with
            // nothing, which `optional` makes too, is another schema.
            "optionalKey" | "mutable" | "mutableKey" => {
                made.members = of(0).into_iter().collect();
                made.filled = made.members.first().and_then(|of| of.filled.clone());
            }
            "NullOr" | "UndefinedOr" | "NullishOr" | "optional" => {
                made.members = of(0).into_iter().collect();
            }
            "Tuple" => match args.first() {
                Some(Value::Arr(starts)) => {
                    made.starts = starts.iter().map(|of| self.schema_of(of)).collect();
                }
                _ => made.hides = true,
            },
            "TupleWithRest" => match (of(0), args.get(1)) {
                (Some(tuple), Some(Value::Arr(rest))) if !tuple.starts.is_empty() => {
                    made.starts = tuple.starts.clone();
                    let mut rest = rest.iter().map(|of| self.schema_of(of));
                    made.items = rest.next();
                    made.ends = rest.collect();
                }
                _ => made.hides = true,
            },
            "Array" | "NonEmptyArray" => made.items = of(0),
            "Record" => made.items = of(1),
            "suspend" => made.later = args.first().cloned(),
            "tag" | "tagDefaultOmit" => made.filled = args.first().cloned().map(Filled::Tag),
            _ => made.hides = args.iter().any(|arg| self.hidden(arg)),
        }
        made.sealed()
    }

    /// Whether a schema is given here whose `make` fills in more than tags.
    fn hidden(&self, given: &Value) -> bool {
        match given {
            Value::Lib(inner) => matches!(&**inner, Lib::Schema(described)
                if matches!(described.filled, Some(Filled::With(_) | Filled::Unread)) || described.fills_more()),
            Value::Arr(items) => items.iter().any(|item| self.hidden(item)),
            Value::Obj(obj) => obj.fields.iter().any(|(_, value)| self.hidden(value)),
            _ => false,
        }
    }

    /// `union.pipe(Schema.toTaggedUnion(key))`: the same union, its cases told apart by what
    /// that field of each says. The library throws where one says nothing, or two the same.
    fn told_apart(&self, union: &Value, by: &Value, line: u32) -> Res<Described> {
        fn walk(of: &Arc<Described>, by: Sym, out: &mut Vec<(Arc<str>, Arc<Described>)>) -> Option<()> {
            if !of.members.is_empty() {
                return of.members.iter().try_for_each(|member| walk(member, by, out));
            }
            let (_, field) = of.fields.iter().find(|(name, _)| *name == by)?;
            let Type::Lit {
                value: serde_json::Value::String(tag),
            } = &field.ty
            else {
                return None;
            };
            let tag: Arc<str> = Arc::from(tag.as_str());
            if out.iter().any(|(held, _)| *held == tag) {
                return None;
            }
            out.push((tag, of.clone()));
            Some(())
        }
        let Value::Str(by) = by else {
            return unread(line, "a union told apart by a field whose name is no text");
        };
        let by = self.names.met(by);
        let of = self.schema_of(union);
        let mut cases = Vec::new();
        match walk(&of, by, &mut cases) {
            Some(()) => Ok(Described {
                cases,
                by: Some(by),
                ..(*of).clone()
            }),
            None => unread(
                line,
                format!(
                    "a union whose cases are not each read to say a text of its own in {}",
                    self.names.text(by)
                ),
            ),
        }
    }

    /// `schema.make(given)`: a struct's fields in the order it declares them, with what its
    /// schema gives the ones left out. What the schema is not read to hold is kept as it was
    /// given.
    fn made(&self, described: &Described, given: Value, line: u32) -> Res<Value> {
        let Value::Obj(obj) = &given else {
            return self.filled(described, given, line);
        };
        if described.fields.is_empty() {
            return self.filled(described, given, line);
        }
        let mut made = Vec::with_capacity(described.fields.len());
        for (key, field) in &described.fields {
            // What is given as `undefined` is given nothing, where there is something to give.
            match (obj.get(*key), &field.filled) {
                (None | Some(Value::Undef), Some(Filled::Tag(value) | Filled::With(value))) => {
                    made.push((*key, self.filled(field, value.clone(), line)?));
                }
                (None | Some(Value::Undef), Some(Filled::Unread)) => {
                    return unread(
                        line,
                        format!(
                            "make, which works out {} each time where it is left out",
                            self.names.text(*key)
                        ),
                    );
                }
                (Some(held), _) => made.push((*key, self.filled(field, held.clone(), line)?)),
                (None, None) => {}
            }
        }
        Ok(Value::Obj(Arc::new(Obj {
            class: None,
            fields: made,
        })))
    }

    /// Whether something has every field `make` would fill in, in every part of it, whatever
    /// kind of thing it is.
    fn nothing_left(&self, described: &Described, given: &Value) -> bool {
        if !described.fills {
            return true;
        }
        if described.hides {
            return false;
        }
        if described.later.is_some() {
            let parts = matches!(given, Value::Obj(_) | Value::Arr(_));
            return !parts || (self.later(described)).is_some_and(|of| self.nothing_left(&of, given));
        }
        let part = |of: &Described, item: &Value| match item {
            Value::Undef => of.filled.is_none(),
            _ => self.nothing_left(of, item),
        };
        match given {
            Value::Obj(obj) => {
                let items = described.items.as_ref();
                !(described.class && obj.class.is_none())
                    && items.is_none_or(|of| obj.fields.iter().all(|(_, item)| part(of, item)))
                    && (described.members.iter()).all(|member| self.nothing_left(member, given))
                    && described.fields.iter().all(|(key, field)| match obj.get(*key) {
                        None => field.filled.is_none(),
                        Some(held) => part(field, held),
                    })
            }
            Value::Arr(items) => {
                let listed = described.listed(items.len()).into_iter().enumerate();
                listed.into_iter().all(|(at, of)| match (items.get(at), of) {
                    (Some(item), Some(of)) => part(of, item),
                    (None, Some(of)) => of.filled.is_none(),
                    (_, None) => true,
                }) && (described.members.iter()).all(|member| self.nothing_left(member, given))
            }
            _ => true,
        }
    }

    /// One of the things in a list or a record given to `make`: `undefined` is given what its
    /// schema gives it.
    fn filled_part(&self, described: &Described, given: Value, line: u32) -> Res<Value> {
        match (&described.filled, &given) {
            (Some(Filled::Tag(value) | Filled::With(value)), Value::Undef) => {
                self.filled(described, value.clone(), line)
            }
            (Some(Filled::Unread), Value::Undef) => unread(
                line,
                "make, which works out something in a list each time where it is left out",
            ),
            _ => self.filled(described, given, line),
        }
    }

    /// Something given to `make` as a part of what it makes, with what is left out of it.
    fn filled(&self, described: &Described, given: Value, line: u32) -> Res<Value> {
        if self.nothing_left(described, &given) {
            return Ok(given);
        }
        if let Some(of) = self.later(described) {
            return self.filled(&of, given, line);
        }
        if described.hides {
            return unread(
                line,
                "make of a schema that holds, in a way the engine does not follow, one with fields it fills in",
            );
        }
        match &given {
            Value::Arr(items) if described.lists() => {
                let mut made = Vec::with_capacity(items.len());
                for (at, of) in described.listed(items.len()).into_iter().enumerate() {
                    match (items.get(at), of) {
                        (Some(item), Some(of)) => made.push(self.filled_part(of, item.clone(), line)?),
                        (Some(item), None) => made.push(item.clone()),
                        (None, Some(of)) if of.filled.is_some() => {
                            made.push(self.filled_part(of, Value::Undef, line)?);
                        }
                        (None, _) => {}
                    }
                }
                Ok(Value::Arr(Arc::new(made)))
            }
            Value::Arr(_) => {
                let mut could = described.members.iter().filter(|member| member.could_be(true));
                match (could.next(), could.next()) {
                    (None, _) => Ok(given),
                    (Some(of), None) => self.filled(of, given, line),
                    _ => unread(
                        line,
                        "make of a union, given a list that could be more than one of what it is of",
                    ),
                }
            }
            Value::Obj(_) if described.class => unread(
                line,
                "make of a schema that holds a class, given the fields of one instead of an instance",
            ),
            Value::Obj(obj) if obj.class.is_none() => {
                if let Some(of) = &described.items {
                    let fields = obj.fields.iter();
                    let fields =
                        fields.map(|(key, item)| Ok((*key, self.filled_part(of, item.clone(), line)?)));
                    return Ok(Value::Obj(Arc::new(Obj {
                        class: None,
                        fields: fields.collect::<Res<_>>()?,
                    })));
                }
                if !described.fields.is_empty() {
                    return self.made(described, given, line);
                }
                // One of several kinds: the one its literals say it is.
                let could = |member: &&Arc<Described>| {
                    member.could_be(false)
                        && member.fields.iter().all(|(key, field)| {
                            let held = obj.get(*key);
                            let left = matches!(held, None | Some(Value::Undef));
                            left || !matches!(field.ty, Type::Lit { .. })
                                || held.and_then(|held| allows(&field.ty, held, &self.names)) != Some(false)
                        })
                };
                let mut could = described.members.iter().filter(could);
                match (could.next(), could.next()) {
                    (None, _) => Ok(given),
                    (Some(of), None) => self.filled(of, given, line),
                    _ => unread(
                        line,
                        "make of a union, given something that could be more than one of what it is of",
                    ),
                }
            }
            _ => Ok(given),
        }
    }

    /// `union.match(value, cases)` and `union.matchOrElse(value, cases, other)`: the case
    /// the value's tag names, called with it.
    fn matched(
        &self,
        value: &Value,
        cases: &Value,
        other: Option<&Value>,
        by: Sym,
        line: u32,
        host: &mut Option<&mut dyn Host>,
    ) -> Res<Value> {
        if matches!(value, Value::Undef | Value::Null) {
            return unread(
                line,
                "a match of nothing, which throws: it reads the tag of what it is given",
            );
        }
        let case = match (self.told(value, by), cases) {
            (Some(tag), Value::Obj(cases)) => self
                .names
                .find(&tag)
                .and_then(|key| cases.get(key))
                .filter(|case| !matches!(case, Value::Undef | Value::Null)),
            _ => None,
        };
        match case.or(other) {
            Some(case) => self.call(case, vec![value.clone()], line, host),
            None => unread(line, "a match of a value no case is written for, which throws"),
        }
    }

    /// `new Class(given)`, as the code writes it. An event or a command is held to its schema
    /// where it is made: one of anything else throws, and whatever was making it did nothing.
    fn held_to(&self, class: Sym, given: Option<&Value>, line: u32) -> Res<Value> {
        let filled;
        let given = match self.class_schema(class) {
            Some(described) if described.fills => {
                let none = Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: Vec::new(),
                }));
                let had = given.cloned().filter(|given| !matches!(given, Value::Undef));
                let had = had.unwrap_or(none);
                let made = self.made(&described, had.clone(), line)?;
                filled = with_rest(made, &had);
                Some(&filled)
            }
            _ => given,
        };
        let made = self.make(class, given);
        // A field is given something that only stands for it while it is learned which values
        // to try: that is past what its schema allows, and is held to nothing.
        if crate::scope::weighing() {
            return Ok(made);
        }
        // One left out that has to be there is one its class has a value of its own for, or a
        // mistake the code throws on: which of them is not read.
        if let Some(left) = self.left_out(class, &made) {
            return unread(
                line,
                format!(
                    "new {} without {left}: what its class gives it there is not read",
                    self.names.text(class)
                ),
            );
        }
        let whole = |shape: &Type| match (shape, &made) {
            (Type::Struct { fields, .. }, Value::Obj(obj)) => fields
                .keys()
                .all(|name| self.names.find(name).is_some_and(|key| obj.get(key).is_some())),
            _ => false,
        };
        match self.shapes.get(&class) {
            Some(shape) if whole(shape) && allows(shape, &made, &self.names) == Some(false) => {
                unread(
                    line,
                    format!(
                        "new {}({}) throws: {}",
                        self.names.text(class),
                        match &made {
                            // A tag is its class's to give, and nobody's to pass.
                            Value::Obj(obj) => fields_written(obj, Some(self.tag), &self.names),
                            other => code_of(other, &self.names),
                        },
                        refused(shape, &made, "", &self.names)
                    ),
                )
            }
            _ => Ok(made),
        }
    }

    /// The schema an instance of a class is made by, where the code that writes it is read.
    pub(crate) fn class_schema(&self, class: Sym) -> Option<Arc<Described>> {
        let all = self.made_of.get_or_init(|| {
            let classes = self.module.classes.iter();
            classes
                .filter_map(|(class, declared)| {
                    let written = match declared.kind {
                        Kind::Class | Kind::TaggedClass => declared.definition.as_ref(),
                        _ => declared.schema.as_ref(),
                    };
                    let fields = self.eval(written?, &Env::default(), &mut None).ok()?;
                    let described = self.made_of_parts("Struct", &[fields], Described::default());
                    Some((*class, Arc::new(described)))
                })
                .collect()
        });
        all.get(&class).cloned()
    }

    /// The first field a class's schema says is there and that something made of it is without.
    pub(crate) fn left_out<'s>(&'s self, class: Sym, made: &Value) -> Option<&'s str> {
        let (Some(Type::Struct { fields, .. }), Value::Obj(obj)) = (self.shapes.get(&class), made) else {
            return None;
        };
        self.first_left(fields, |key| obj.get(key).is_some())
    }

    pub(crate) fn first_left<'s>(
        &self,
        fields: &'s indexmap::IndexMap<String, Type>,
        has: impl Fn(Sym) -> bool,
    ) -> Option<&'s str> {
        let need = |ty: &Type| match ty {
            Type::Union { of } => !of
                .iter()
                .any(|of| matches!(of, Type::Absent | Type::Undef | Type::Any)),
            Type::Absent | Type::Undef | Type::Any => false,
            _ => true,
        };
        fields
            .iter()
            .filter(|(name, ty)| *name != "_tag" && need(ty))
            .map(|(name, _)| name.as_str())
            .find(|name| !self.names.find(name).is_some_and(&has))
    }

    pub(crate) fn make(&self, class: Sym, given: Option<&Value>) -> Value {
        let fields: Vec<(Sym, Value)> = match given {
            Some(Value::Obj(obj)) => obj.fields.clone(),
            _ => Vec::new(),
        };
        Value::Obj(Arc::new(Obj {
            class: Some(class),
            fields: self.instance(class, fields),
        }))
    }

    /// The fields of an instance of a class, in the order an instance holds them: its tag,
    /// then its fields as the class declares them, whatever order they were given in.
    pub(crate) fn instance(&self, class: Sym, mut given: Vec<(Sym, Value)>) -> Vec<(Sym, Value)> {
        let declared = self.module.classes.get(&class);
        let tag = declared.map(|declared| declared.tag).unwrap_or(class);
        given.retain(|(name, _)| *name != self.tag);
        let mut fields = Vec::with_capacity(given.len() + 1);
        let kind = declared.map_or(Kind::Other, |declared| declared.kind);
        // A class of `Data` holds what it was made with, and its tag after that.
        if matches!(kind, Kind::DataTagged | Kind::DataTaggedError) {
            given.push((self.tag, Value::str(self.names.text(tag))));
            return given;
        }
        if matches!(kind, Kind::DataClass | Kind::DataError) {
            return given;
        }
        // An instance of `Schema.Class` holds its fields and no tag.
        if kind != Kind::Class {
            fields.push((self.tag, Value::str(self.names.text(tag))));
        }
        if let Some(order) = declared.and_then(|declared| declared.order.as_ref()) {
            for name in order {
                if let Some(at) = given.iter().position(|(held, _)| held == name) {
                    fields.push(given.remove(at));
                }
            }
        }
        fields.append(&mut given);
        fields
    }

    /// An object's fields in the order JavaScript lists them: the ones named by a whole
    /// number first, from the least, then the rest as they were written.
    pub(crate) fn listed<'o>(&self, obj: &'o Obj) -> Vec<&'o (Sym, Value)> {
        let place = |name: Sym| {
            let text = self.names.text(name);
            let whole = !text.is_empty()
                && text.len() <= 10
                && text.bytes().all(|byte| byte.is_ascii_digit())
                && (text == "0" || !text.starts_with('0'));
            whole
                .then(|| text.parse::<u64>().ok())
                .flatten()
                .filter(|at| *at < 4_294_967_295)
        };
        let mut numbered: Vec<(u64, &(Sym, Value))> = obj
            .fields
            .iter()
            .filter_map(|field| place(field.0).map(|at| (at, field)))
            .collect();
        numbered.sort_by_key(|(at, _)| *at);
        numbered
            .into_iter()
            .map(|(_, field)| field)
            .chain(obj.fields.iter().filter(|field| place(field.0).is_none()))
            .collect()
    }

    /// Run an effect: what it gives, with what it does to the model asked of the host.
    pub fn perform(&self, value: &Value, line: u32, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        // `yield* rejection`: a rejection is the failure it names.
        if let Value::Obj(obj) = value
            && obj.class.is_some_and(|class| {
                matches!(
                    self.kind(class),
                    Kind::Rejection | Kind::DataError | Kind::DataTaggedError
                )
            })
        {
            return Err(Stop::Reject(value.clone()));
        }
        // And so is an error the library makes: `yield* new Cause.NoSuchElementError()`.
        if self
            .kind_made(value)
            .is_some_and(|kind| crate::native::ERRORS.contains(&kind))
        {
            return Err(Stop::Reject(value.clone()));
        }
        // In `Option.gen` and `Result.gen`, what is yielded is an option or a result: it
        // gives what it holds, or ends the whole with itself.
        if let Some(wanted) = crate::native::yielding() {
            let held = |key: &str| match value {
                Value::Obj(obj) => self
                    .names
                    .find(key)
                    .and_then(|key| obj.get(key).cloned())
                    .unwrap_or(Value::Undef),
                _ => Value::Undef,
            };
            return match (wanted, self.tag_of(value).as_deref()) {
                ("Option", Some("Some")) => Ok(held("value")),
                ("Result", Some("Success")) => Ok(held("success")),
                ("Option", Some("None")) | ("Result", Some("Failure")) => Err(Stop::Reject(value.clone())),
                _ => unread(
                    line,
                    format!("yield* of something that is no {wanted}, in {wanted}.gen"),
                ),
            };
        }
        let Value::Lib(inner) = value else {
            return unread(line, "yield* of something that is no effect");
        };
        // `yield* Key`: what is provided under a key of a context, or the value a reference
        // has of its own. One nothing provides is not something the engine can give.
        if let Some((key, default)) = self.service(value) {
            let held = self.names.met(&format!("service:{key}"));
            return match (host.as_mut().and_then(|host| host.context(held)), default) {
                (Some(value), _) => Ok(value),
                (None, Some(default)) => self.call(&default, Vec::new(), line, host),
                (None, None) => unread(line, format!("yield* {key}, a service nothing here provides")),
            };
        }
        match &**inner {
            // `yield* Aggregate`, `yield* Decision` and `yield* Saga` give the way to reach it.
            Lib::Class(class) => match self.kind(*class) {
                Kind::Aggregate | Kind::Decision => Ok(lib(Lib::Client(*class))),
                Kind::Saga => Ok(lib(Lib::Runs(*class))),
                Kind::External => Ok(lib(Lib::System(*class))),
                Kind::View => Ok(lib(Lib::Reads(*class))),
                Kind::Context => match host.as_mut().and_then(|host| host.context(*class)) {
                    Some(value) => Ok(value),
                    None => unread(
                        line,
                        format!("{}, which nothing gave where it is read", self.names.text(*class)),
                    ),
                },
                _ => unread(
                    line,
                    format!(
                        "yield* {}, which is no aggregate, decision or saga",
                        self.names.text(*class)
                    ),
                ),
            },
            Lib::Member(module, member)
                if self.names.text(*module) == "Effect" && self.names.text(*member) == "void" =>
            {
                Ok(Value::Undef)
            }
            Lib::Effect(effect) => match effect {
                Effect::Succeed(value) => Ok(value.clone()),
                Effect::Fail(value) => Err(Stop::Reject(value.clone())),
                Effect::Die(value) => Err(Stop::Die(value.clone())),
                Effect::Cause(cause) => Err(Stop::Cause(cause.clone())),
                Effect::Send { aggregate, command } => match host {
                    Some(host) => host.send(*aggregate, command),
                    None => unread(line, "a command sent where nothing can be"),
                },
                Effect::Start { saga, key, input } => match host {
                    Some(host) => host.start(*saga, key, input),
                    None => unread(line, "a saga started where nothing can be"),
                },
                Effect::Schedule { aggregate, command } => match host {
                    Some(host) => host.schedule(*aggregate, command),
                    None => unread(line, "a command scheduled where nothing can be"),
                },
                Effect::Call { system, operation } => match host {
                    Some(host) => host.answer(*system, *operation),
                    None => unread(line, "an external system called where nothing can be"),
                },
                Effect::Signal {
                    saga,
                    key,
                    name,
                    value,
                } => match host {
                    Some(host) => host.signal(*saga, key, name, value),
                    None => unread(line, "a saga signalled where nothing can be"),
                },
                Effect::Await(name) => match host {
                    Some(host) => host.awaited(name),
                    None => unread(line, "a wait outside a saga"),
                },
                Effect::Activity(name, execute) => {
                    if let Some(host) = host.as_mut() {
                        host.enter(name);
                    }
                    let made = self.perform(execute, line, host);
                    match host.as_mut() {
                        Some(host) => host.leave(name, made.is_ok()).and(made),
                        None => made,
                    }
                }
                Effect::Get(aggregate, key) => match host {
                    Some(host) => host.get(*aggregate, key),
                    None => unread(line, "an instance read where nothing can be"),
                },
                Effect::Rewrite {
                    aggregate,
                    id,
                    rewrite,
                } => match host {
                    Some(host) => host.rewrite(*aggregate, id, rewrite),
                    None => unread(line, "a rewrite run where nothing can be"),
                },
                Effect::Read(view, key) => match host {
                    Some(host) => Ok(match host.read(*view, key)? {
                        Some(held) => self.tagged("Some", "value", held),
                        None => self.tagged("None", "value", Value::Undef),
                    }),
                    None => unread(line, "a view read where nothing can be"),
                },
                Effect::All(of) => match of {
                    Value::Arr(effects) => {
                        let mut out = Vec::with_capacity(effects.len());
                        for effect in effects.iter() {
                            out.push(self.perform(effect, line, host)?);
                        }
                        Ok(Value::Arr(Arc::new(out)))
                    }
                    Value::Obj(effects) => {
                        let mut fields = Vec::with_capacity(effects.fields.len());
                        for (key, effect) in &effects.fields {
                            fields.push((*key, self.perform(effect, line, host)?));
                        }
                        Ok(Value::Obj(Arc::new(Obj { class: None, fields })))
                    }
                    _ => unread(
                        line,
                        "Effect.all of something that is no list and no record of effects",
                    ),
                },
                Effect::Each(items, function) => {
                    let mut out = Vec::with_capacity(items.len());
                    for (at, item) in items.iter().enumerate() {
                        let made =
                            self.call(function, vec![item.clone(), Value::Num(at as f64)], line, host)?;
                        out.push(self.perform(&made, line, host)?);
                    }
                    Ok(Value::Arr(Arc::new(out)))
                }
                Effect::Sync(function) => self.call(function, Vec::new(), line, host),
                Effect::Finalizer(run) => {
                    if let Some(host) = host {
                        host.finalizer(run.clone());
                    }
                    Ok(Value::Undef)
                }
                Effect::Gen { closure, args } => self.run(closure, args.clone(), host),
                Effect::Piped { base, ops } => {
                    // What the steps give the effect is given before it runs, and taken back after.
                    // The step nearest the effect is the one it sees: it is given last.
                    let mut given: Vec<(Sym, Option<Value>)> = Vec::new();
                    for op in ops.iter().rev() {
                        if let (Lib::Op(Op::Provide(context, value)), Some(host)) = (&**op, host.as_mut()) {
                            given.push((*context, host.provide(*context, Some(value.clone()))));
                        }
                    }
                    let mut ended = self.perform(base, line, host);
                    if let Some(host) = host.as_mut() {
                        for (context, before) in given.into_iter().rev() {
                            host.provide(context, before);
                        }
                    }
                    for op in ops {
                        let Lib::Op(op) = &**op else { continue };
                        let result = ended;
                        // More than one reason, to what handles a failure: where they are
                        // failures it is given the first, as the library gives it.
                        let result = match (op, result) {
                            (
                                Op::Result | Op::OrElseSucceed(_) | Op::CatchAll(_) | Op::Ignore,
                                Err(Stop::Cause(cause)),
                            ) => Err(match self.first_failure(&cause) {
                                Some(error) => Stop::Reject(error),
                                None => Stop::Cause(cause),
                            }),
                            (_, result) => result,
                        };
                        let result = match (op, result) {
                            // Being stopped, or code not run, is no outcome a step can handle.
                            (
                                _,
                                Err(
                                    stop
                                    @ (Stop::Suspend | Stop::Wait(_) | Stop::Choose(_) | Stop::Unread(_)),
                                ),
                            ) => return Err(stop),
                            (Op::Provide(..), result) => result,
                            (Op::Map(function), Ok(value)) => self.call(function, vec![value], line, host),
                            (Op::FlatMap(function), Ok(value)) => {
                                if self.kind_of_value(function) == "function" {
                                    let made = self.call(function, vec![value], line, host)?;
                                    self.perform(&made, line, host)
                                } else {
                                    self.perform(function, line, host)
                                }
                            }
                            (Op::AsVoid, Ok(_)) => Ok(Value::Undef),
                            (Op::Same, result) => result,
                            // The step succeeded: if the saga fails later, this undoes it.
                            (Op::Compensate(undo), Ok(value)) => {
                                if let Some(host) = host.as_mut() {
                                    host.finalizer(lib(Lib::Op(Op::Compensate(Value::Arr(Arc::new(vec![
                                        undo.clone(),
                                        value.clone(),
                                    ]))))));
                                }
                                Ok(value)
                            }
                            (Op::Exit, Ok(value)) => Ok(self.exit(Ok(value))),
                            (Op::Exit, Err(Stop::Reject(error))) => {
                                Ok(self.exit(Err(("Fail", "error", error))))
                            }
                            (Op::Exit, Err(Stop::Die(defect))) => {
                                Ok(self.exit(Err(("Die", "defect", defect))))
                            }
                            (Op::Exit, Err(Stop::Cause(cause))) => Ok(self.ended(cause)),
                            // More than one reason, none of them a failure: defects, which
                            // nothing here handles.
                            (Op::Ignore, Err(Stop::Cause(cause))) => Err(Stop::Cause(cause)),
                            // A failure of more than one reason, handled by its tag: by the
                            // tag of the first, and the whole cause where that is not handled.
                            (Op::CatchTag(tags, handler), Err(Stop::Cause(cause))) => {
                                match self.first_failure(&cause) {
                                    Some(rejection) => {
                                        let tag =
                                            self.tag_of(&rejection).and_then(|tag| self.names.find(&tag));
                                        if tag.is_some_and(|tag| tags.contains(&tag)) {
                                            let made = self.call(handler, vec![rejection], line, host)?;
                                            self.perform(&made, line, host)
                                        } else {
                                            Err(Stop::Cause(cause))
                                        }
                                    }
                                    None => Err(Stop::Cause(cause)),
                                }
                            }
                            // And changed: each failure of it is.
                            (Op::MapError(function), Err(Stop::Cause(cause))) => {
                                Err(Stop::Cause(self.failures_mapped(&cause, function, line, host)?))
                            }
                            // A defect is no failure: `ignore` lets it by.
                            (Op::Ignore, Err(Stop::Die(defect))) => Err(Stop::Die(defect)),
                            (Op::Result, Ok(value)) => Ok(self.tagged("Success", "success", value)),
                            (Op::Result, Err(Stop::Reject(error))) => {
                                Ok(self.tagged("Failure", "failure", error))
                            }
                            (Op::Tap(function), Ok(value)) => {
                                let made = if self.kind_of_value(function) == "function" {
                                    self.call(function, vec![value.clone()], line, host)?
                                } else {
                                    function.clone()
                                };
                                match &made {
                                    Value::Lib(_) => self.perform(&made, line, host).map(|_| value),
                                    _ => Ok(value),
                                }
                            }
                            (Op::FilterOrFail(keep, or_fail), Ok(value)) => {
                                if self.call(keep, vec![value.clone()], line, host)?.truthy() {
                                    Ok(value)
                                } else {
                                    Err(Stop::Reject(self.call(or_fail, vec![value], line, host)?))
                                }
                            }
                            (Op::OrElseSucceed(function), Err(Stop::Reject(_))) => {
                                self.call(function, Vec::new(), line, host)
                            }
                            (Op::As(value), Ok(_)) => Ok(value.clone()),
                            (Op::Ignore, _) => Ok(Value::Undef),
                            (Op::CatchTag(tags, handler), Err(Stop::Reject(rejection))) => {
                                let tag = self.tag_of(&rejection).and_then(|tag| self.names.find(&tag));
                                if tag.is_some_and(|tag| tags.contains(&tag)) {
                                    let made = self.call(handler, vec![rejection], line, host)?;
                                    self.perform(&made, line, host)
                                } else {
                                    Err(Stop::Reject(rejection))
                                }
                            }
                            (Op::MapError(function), Err(Stop::Reject(rejection))) => {
                                Err(Stop::Reject(self.call(function, vec![rejection], line, host)?))
                            }
                            (Op::CatchAll(handler), Err(Stop::Reject(rejection))) => {
                                let made = self.call(handler, vec![rejection], line, host)?;
                                self.perform(&made, line, host)
                            }
                            (_, other) => other,
                        };
                        ended = result;
                    }
                    ended
                }
            },
            Lib::Member(module, member)
                if self.names.text(*module) == "Domain" && self.names.text(*member) == "Vault" =>
            {
                Ok(lib(Lib::Vault))
            }
            Lib::Member(module, member) => unread(
                line,
                format!(
                    "yield* {}.{}, which the engine has no model for",
                    self.names.text(*module),
                    self.names.text(*member)
                ),
            ),
            // `Effect.flatMap(client.rewritten)`: the wait for what is built from the events,
            // handed over uncalled. Here it is built again as the rewrite is run.
            Lib::Method(Value::Lib(of), name)
                if matches!(&**of, Lib::Client(_)) && self.names.text(*name) == "rewritten" =>
            {
                Ok(Value::Undef)
            }
            _ => unread(line, "yield* of something of the library that is no effect"),
        }
    }

    pub fn eval(&self, expr: &Expr, env: &Env, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        match expr {
            Expr::Lit(value) => Ok(value.clone()),
            Expr::Var(name, line) => match env.get(*name).or_else(|| self.globals.get(name)) {
                Some(value) => Ok(value.clone()),
                None => match self.unmade.get(name) {
                    Some(why) => unread(
                        *line,
                        format!(
                            "{}, which the engine did not make: {}",
                            self.names.text(*name),
                            self.place(why)
                        ),
                    ),
                    None => unread(
                        *line,
                        format!(
                            "{}, which is not declared in the model's file",
                            self.names.text(*name)
                        ),
                    ),
                },
            },
            Expr::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        Item::One(expr) => out.push(self.eval(expr, env, host)?),
                        Item::Spread(expr) => match self.eval(expr, env, host)? {
                            Value::Arr(inner) => out.extend(inner.iter().cloned()),
                            // A text spread is its letters.
                            Value::Str(text) => {
                                out.extend(text.chars().map(|letter| Value::str(&letter.to_string())));
                            }
                            other => match self.iterated(&other) {
                                Some(items) => out.extend(items?.iter().cloned()),
                                None => return unread(0, "... of something that is no list, which throws"),
                            },
                        },
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            Expr::Object(fields) => {
                let mut out: Vec<(Sym, Value)> = Vec::with_capacity(fields.len());
                let set = |out: &mut Vec<(Sym, Value)>, key: Sym, value: Value| match out
                    .iter_mut()
                    .find(|(name, _)| *name == key)
                {
                    Some(slot) => slot.1 = value,
                    None => out.push((key, value)),
                };
                for field in fields {
                    match field {
                        Field::One(key, expr) => {
                            let value = self.eval(expr, env, host)?;
                            set(&mut out, *key, value);
                        }
                        Field::Computed(key, expr) => {
                            let key = self.eval(key, env, host)?;
                            let key = self.key_of(&key, 0)?;
                            let value = self.eval(expr, env, host)?;
                            set(&mut out, key, value);
                        }
                        Field::Spread(expr) => match self.eval(expr, env, host)? {
                            Value::Obj(obj) => {
                                if self.optional(&obj)
                                    || obj
                                        .class
                                        .is_some_and(|class| self.names.text(class).starts_with('#'))
                                {
                                    return unread(
                                        0,
                                        "the fields of something the library makes, which it holds another way",
                                    );
                                }
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, value.clone());
                                }
                            }
                            // A list spread into an object is each item under its place,
                            // and a text each letter.
                            Value::Arr(items) => {
                                for (at, item) in items.iter().enumerate() {
                                    set(&mut out, self.names.met(&at.to_string()), item.clone());
                                }
                            }
                            Value::Str(text) => {
                                for (at, half) in text.encode_utf16().enumerate() {
                                    match String::from_utf16(&[half]) {
                                        Ok(letter) => {
                                            set(
                                                &mut out,
                                                self.names.met(&at.to_string()),
                                                Value::str(&letter),
                                            );
                                        }
                                        Err(_) => return unread(0, "half a letter read out of a text"),
                                    }
                                }
                            }
                            Value::Fn(_) | Value::Lib(_) => {
                                return unread(
                                    0,
                                    "... of a function or something of the library, in an object",
                                );
                            }
                            _ => {}
                        },
                    }
                }
                // An object holds its fields in the order they were written, as JavaScript does.
                Ok(Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: out,
                })))
            }
            Expr::Member(object, key) => {
                let object = self.eval(object, env, host)?;
                // What every value of its kind is given by the language and the engine does
                // not answer: it is there, and so is not `undefined`.
                let inherited = |names: &[&str]| names.contains(&self.names.text(*key));
                let unanswered = match &object {
                    Value::Obj(obj) => obj.get(*key).is_none() && inherited(crate::native::OBJECT),
                    Value::Arr(_) => {
                        !crate::native::LIST.contains(&self.names.text(*key))
                            && *key != self.length
                            && (inherited(crate::native::OBJECT) || inherited(crate::native::LISTS))
                    }
                    Value::Str(_) => {
                        !TEXT.contains(&self.names.text(*key))
                            && *key != self.length
                            && (inherited(crate::native::OBJECT) || inherited(crate::native::TEXTS))
                    }
                    Value::Num(_) | Value::Bool(_) => {
                        inherited(crate::native::OBJECT) || inherited(crate::native::NUMBERS)
                    }
                    _ => false,
                };
                if unanswered {
                    return unread(
                        0,
                        format!(
                            ".{}, which the language gives every such value and the engine does not answer",
                            self.names.text(*key)
                        ),
                    );
                }
                Ok(match &object {
                    Value::Obj(obj) => match obj.get(*key) {
                        Some(held) => held.clone(),
                        None if obj.class == Some(self.given) => return self.ungiven(*key),
                        // What the library makes can be piped: an option, a result.
                        None if *key == self.pipe && self.piped(obj) => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        None if self.kept(obj, self.names.text(*key)) => {
                            return unread(
                                0,
                                format!(
                                    ".{}, which the library keeps another way than the engine",
                                    self.names.text(*key)
                                ),
                            );
                        }
                        None => Value::Undef,
                    },
                    Value::Arr(items) if *key == self.length => Value::Num(items.len() as f64),
                    Value::Str(text) if *key == self.length => Value::Num(text.encode_utf16().count() as f64),
                    // What a list is asked: any other name is a field it does not hold.
                    Value::Arr(_) if crate::native::LIST.contains(&self.names.text(*key)) => {
                        lib(Lib::Method(object.clone(), *key))
                    }
                    // What a match holds beside the groups it matched is not kept: a list
                    // that is one cannot be told from one that is not.
                    Value::Arr(_)
                        if matches!(self.names.text(*key), "index" | "input" | "groups" | "indices") =>
                    {
                        return unread(
                            0,
                            format!(
                                ".{} of a list, which a match of a regular expression holds and the engine does not keep",
                                self.names.text(*key)
                            ),
                        );
                    }
                    Value::Arr(_) => Value::Undef,
                    // What a text is asked: the rest of what JavaScript has is not there.
                    Value::Str(_) if TEXT.contains(&self.names.text(*key)) => {
                        lib(Lib::Method(object.clone(), *key))
                    }
                    // How many things a function takes: up to the first with a value of its
                    // own. Nothing else of a function is followed.
                    Value::Fn(closure) if *key == self.length => Value::Num(
                        closure
                            .function
                            .params
                            .iter()
                            .take_while(|param| !matches!(param, Pattern::Default(..)))
                            .count() as f64,
                    ),
                    Value::Fn(_) => {
                        return unread(
                            0,
                            format!(
                                ".{} of a function, which the engine does not follow",
                                self.names.text(*key)
                            ),
                        );
                    }
                    Value::Lib(inner) => match &**inner {
                        // What the language itself gives under `Array`, `Number` and the like.
                        Lib::Module(module) if self.names.text(*module).starts_with("global:") => {
                            let of = &self.names.text(*module)["global:".len()..];
                            match self.language(of, self.names.text(*key)) {
                                Some(given) => given,
                                None => {
                                    return unread(
                                        0,
                                        format!(
                                            "{of}.{}, which the engine has no model for",
                                            self.names.text(*key)
                                        ),
                                    );
                                }
                            }
                        }
                        Lib::Module(module) => match self.library_of(*module, *key) {
                            Some(written) => written?,
                            None if self.names.text(*module) == "Internal" => {
                                match crate::native::NAMES
                                    .iter()
                                    .find(|name| **name == self.names.text(*key))
                                {
                                    Some(name) => lib(Lib::Native(name)),
                                    None => {
                                        return unread(
                                            0,
                                            format!(
                                                "Internal.{}, which the engine has no model for",
                                                self.names.text(*key)
                                            ),
                                        );
                                    }
                                }
                            }
                            // Something of a module the table does not name is not there to
                            // read: it is no function to call, and no value either.
                            None if !self.library.contains(&(*module, *key))
                                && !self.modules.contains(module)
                                && self.names.text(*module) != "taggedEnum" =>
                            {
                                return unread(
                                    0,
                                    format!(
                                        "{}.{}, which the engine has no model for",
                                        self.names.text(*module),
                                        self.names.text(*key)
                                    ),
                                );
                            }
                            None => lib(Lib::Member(*module, *key)),
                        },
                        // A key of a context is an effect, and is piped as one.
                        Lib::Callable(..) if *key == self.pipe && self.service(&object).is_some() => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Callable(_, fields) => fields.get(*key).cloned().unwrap_or(Value::Undef),
                        // What a regular expression says of itself, and what it is asked.
                        Lib::Regex(regex) => match self.names.text(*key) {
                            "source" => Value::Str(regex.source.clone()),
                            "flags" => Value::Str(regex.written.clone()),
                            "global" => Value::Bool(regex.flags.global),
                            "ignoreCase" => Value::Bool(regex.flags.ignore_case),
                            "multiline" => Value::Bool(regex.flags.multiline),
                            "dotAll" => Value::Bool(regex.flags.dot_all),
                            "unicode" => Value::Bool(regex.flags.unicode),
                            "sticky" => Value::Bool(regex.flags.sticky),
                            "lastIndex" if !regex.flags.global && !regex.flags.sticky => Value::Num(0.0),
                            "test" | "exec" => lib(Lib::Method(object.clone(), *key)),
                            other => {
                                return unread(
                                    0,
                                    format!(
                                        ".{other} of a regular expression, which the engine does not answer"
                                    ),
                                );
                            }
                        },
                        Lib::Client(aggregate) if self.names.text(*key) == "send" => {
                            lib(Lib::Send(*aggregate))
                        }
                        Lib::Runs(saga) if self.names.text(*key) == "start" => lib(Lib::Start(*saga)),
                        Lib::Effect(_) | Lib::Member(..) | Lib::Stream(_) if *key == self.pipe => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Member(module, _) if self.names.text(*module) == "Schema" => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        // The cases of a tagged union, and what asks whether a value is one.
                        Lib::Schema(described)
                            if !described.cases.is_empty()
                                && matches!(self.names.text(*key), "cases" | "guards") =>
                        {
                            let guards = self.names.text(*key) == "guards";
                            Value::Obj(Arc::new(Obj {
                                class: None,
                                fields: described
                                    .cases
                                    .iter()
                                    .map(|(tag, case)| {
                                        let case = case.clone();
                                        (
                                            self.names.met(tag),
                                            lib(if guards { Lib::Is(case) } else { Lib::Schema(case) }),
                                        )
                                    })
                                    .collect(),
                            }))
                        }
                        Lib::Schema(_) => lib(Lib::Method(object.clone(), *key)),
                        Lib::Class(_) | Lib::Optic(_) | Lib::System(_) | Lib::Handle(..) => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Client(_) | Lib::Runs(_) | Lib::Reads(_) | Lib::Vault => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        // What a function or anything else of the library holds is not
                        // followed: it is not `undefined`.
                        _ => {
                            return unread(
                                0,
                                format!(
                                    ".{} of something of the library, which the engine does not follow",
                                    self.names.text(*key)
                                ),
                            );
                        }
                    },
                    // JavaScript throws here, and the command that did it records nothing.
                    Value::Undef | Value::Null => {
                        return unread(
                            0,
                            format!(
                                ".{} read of {}, which throws: write ?. where it may not be there",
                                self.names.text(*key),
                                if matches!(object, Value::Null) {
                                    "null"
                                } else {
                                    "undefined"
                                },
                            ),
                        );
                    }
                    _ => Value::Undef,
                })
            }
            Expr::Index(object, index) => {
                let object = self.eval(object, env, host)?;
                let index = self.eval(index, env, host)?.keyed();
                // A place is a whole number from zero up: anything else names nothing there.
                let place = |at: f64, most: usize| {
                    (at >= 0.0 && at.fract() == 0.0 && at < most as f64).then_some(at as usize)
                };
                match (&object, &index) {
                    (Value::Arr(items), Value::Num(at)) => Ok(place(*at, items.len())
                        .and_then(|at| items.get(at).cloned())
                        .unwrap_or(Value::Undef)),
                    // A text is read by its halves of sixteen bits: one that is half a letter is
                    // no text the engine holds.
                    (Value::Str(text), Value::Num(at)) => {
                        let halves: Vec<u16> = text.encode_utf16().collect();
                        match place(*at, halves.len()) {
                            None => Ok(Value::Undef),
                            Some(at) => match String::from_utf16(&halves[at..=at]) {
                                Ok(letter) => Ok(Value::str(&letter)),
                                Err(_) => unread(0, "half a letter read out of a text"),
                            },
                        }
                    }
                    // A field the library keeps to itself has no name a model can make.
                    (Value::Obj(_), Value::Str(key)) if key.starts_with('\u{1}') => {
                        unread(0, "a field read by a name no code writes")
                    }
                    (Value::Obj(obj), Value::Str(key)) if self.kept(obj, key) => unread(
                        0,
                        format!(".{key}, which the library keeps another way than the engine"),
                    ),
                    (Value::Obj(obj), Value::Str(key)) => Ok(self
                        .names
                        .find(key)
                        .and_then(|key| obj.get(key).cloned())
                        .unwrap_or(Value::Undef)),
                    (Value::Obj(obj), Value::Num(key)) => Ok(self
                        .names
                        .find(&written(*key))
                        .and_then(|key| obj.get(key).cloned())
                        .unwrap_or(Value::Undef)),
                    (Value::Undef | Value::Null, _) => unread(
                        0,
                        "a place read of null or undefined, which throws: write ?.[ where it may not be there",
                    ),
                    _ => unread(0, "a place read with something that is no number and no name"),
                }
            }
            Expr::Call(callee, args, line) => {
                let named = callee;
                // What is called is said to be where the call is, where it says nowhere itself.
                let callee = self
                    .eval(callee, env, host)
                    .map_err(|stop| self.on(stop, || Some(*line)))?;
                // What is called is not there to call: it is said by its name, so whoever
                // reads the report knows which method or function the engine has no way to run.
                if !matches!(callee, Value::Fn(_) | Value::Lib(_)) {
                    return unread(
                        *line,
                        match &**named {
                            Expr::Member(_, name) => {
                                format!("`.{}(…)`, which the engine does not run", self.names.text(*name))
                            }
                            Expr::Var(name, _) => {
                                format!("`{}(…)`, which the engine does not run", self.names.text(*name))
                            }
                            _ => "a call of something that is no function".to_string(),
                        },
                    );
                }
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    match arg {
                        // `f(...list)`: each item is an argument.
                        Expr::Spread(list) => match self.eval(list, env, host)? {
                            Value::Arr(items) => values.extend(items.iter().cloned()),
                            _ => return unread(*line, "arguments spread out of something that is no list"),
                        },
                        arg => values.push(self.eval(arg, env, host)?),
                    }
                }
                self.call(&callee, values, *line, host)
            }
            // Only what the model declares is made here: `new Date()` is not.
            Expr::New(class, _, line) if !self.module.classes.contains_key(class) => unread(
                *line,
                format!(
                    "new {}, which the model does not declare",
                    self.names.text(*class)
                ),
            ),
            Expr::New(class, args, line) => {
                let given = match args.first() {
                    Some(arg) => Some(self.eval(arg, env, host)?),
                    None => None,
                };
                // A schema's class holds what it is made of to its checks.
                if matches!(self.kind(*class), Kind::Class | Kind::TaggedClass) {
                    return self.instantiate(*class, &given.unwrap_or(Value::Undef), *line);
                }
                self.held_to(*class, given.as_ref(), *line)
            }
            Expr::Function(function) => Ok(Value::Fn(Arc::new(Closure {
                function: function.clone(),
                env: env.clone(),
            }))),
            Expr::Cond(test, then, otherwise) => {
                if self.eval(test, env, host)?.truthy() {
                    self.eval(then, env, host)
                } else {
                    self.eval(otherwise, env, host)
                }
            }
            Expr::And(left, right) => {
                let left = self.eval(left, env, host)?;
                if left.truthy() {
                    self.eval(right, env, host)
                } else {
                    Ok(left)
                }
            }
            Expr::Or(left, right) => {
                let left = self.eval(left, env, host)?;
                if left.truthy() {
                    Ok(left)
                } else {
                    self.eval(right, env, host)
                }
            }
            Expr::Coalesce(left, right) => match self.eval(left, env, host)? {
                Value::Undef | Value::Null => self.eval(right, env, host),
                value => Ok(value),
            },
            Expr::Not(inner) => Ok(Value::Bool(!self.eval(inner, env, host)?.truthy())),
            Expr::Neg(inner) => match self.eval(inner, env, host)? {
                // `+big` throws, and is read as a number negated twice: that is not followed.
                Value::Big(_) if matches!(**inner, Expr::Neg(_)) => unread(
                    0,
                    "a whole number of any size negated twice, or made a number of with +",
                ),
                Value::Big(value) => Ok(Value::big(-(*value).clone())),
                value => match value.number() {
                    Some(value) => Ok(Value::Num(-value)),
                    None => unread(0, "a text or something made, turned into a number"),
                },
            },
            Expr::Binary(operator, left, right) => {
                let left = self.eval(left, env, host)?;
                let right = self.eval(right, env, host)?;
                match binary(*operator, &left, &right) {
                    Some(value) => Ok(value),
                    None => unread(
                        0,
                        "an operator between two things made, or one that turns a text into a number",
                    ),
                }
            }
            Expr::Yield(inner) => {
                let effect = self.eval(inner, env, host)?;
                self.perform(&effect, 0, host)
            }
            Expr::Unread(line, what) => unread(*line, what.to_string()),
            Expr::Spread(_) => unread(0, "... where nothing is spread into"),
            Expr::Template(texts, values) => {
                let mut out = String::new();
                for (at, text) in texts.iter().enumerate() {
                    out.push_str(text);
                    if let Some(value) = values.get(at) {
                        match self.eval(value, env, host)?.text() {
                            Some(text) => out.push_str(&text),
                            None => {
                                return unread(
                                    0,
                                    "a template that writes out something that is no text or number",
                                );
                            }
                        }
                    }
                }
                Ok(Value::Str(Arc::from(out)))
            }
        }
    }
}

/// A whole number of any size against a number, as the numbers they are: neither is rounded
/// to the other. What is no number is neither before nor after anything.
fn against(whole: &Whole, number: f64) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering;
    if number.is_nan() {
        return None;
    }
    // A number without end is before or after every whole number.
    if number.is_infinite() {
        return Some(if number > 0.0 {
            Ordering::Less
        } else {
            Ordering::Greater
        });
    }
    let floor = number.floor();
    Some(match whole.cmp(&whole_of(floor)) {
        // The same as far as the whole of it: what is left of the number puts it after.
        Ordering::Equal if number > floor => Ordering::Less,
        order => order,
    })
}

/// What an operator makes of two values, as JavaScript does. `None` where it is not followed:
/// whether two things made are one and the same, and a text turned into a number.
pub(crate) fn binary(operator: Binary, left: &Value, right: &Value) -> Option<Value> {
    use std::cmp::Ordering;
    match operator {
        Binary::Eq | Binary::Ne => {
            crate::scope::compared(left, right);
            let same = left.same(right)?;
            Some(Value::Bool(same == (operator == Binary::Eq)))
        }
        // `+` joins where either side is a text, and adds where neither is.
        Binary::Add if matches!(left, Value::Str(_)) || matches!(right, Value::Str(_)) => Some(Value::Str(
            Arc::from(format!("{}{}", left.text()?, right.text()?)),
        )),
        // Whole numbers of any size, between themselves: one too big to hold here is not
        // followed, and neither is a division by nought, which throws.
        Binary::Add | Binary::Sub | Binary::Mul | Binary::Div | Binary::Rem
            if matches!((left, right), (Value::Big(_), Value::Big(_))) =>
        {
            let (Value::Big(a), Value::Big(b)) = (left, right) else {
                return None;
            };
            let nought = b.sign() == num_bigint::Sign::NoSign;
            let made = match operator {
                Binary::Add => &**a + &**b,
                Binary::Sub => &**a - &**b,
                // One that would be past any size worth holding is not made.
                Binary::Mul if a.bits() + b.bits() > MOST_BITS => return None,
                Binary::Mul => &**a * &**b,
                // By nought it throws. What is left over is dropped, and what is left has
                // the sign of what was divided, as JavaScript has it.
                Binary::Div | Binary::Rem if nought => return None,
                Binary::Div => &**a / &**b,
                _ => &**a % &**b,
            };
            Some(Value::big(made))
        }
        // And one of any size with one that is not: JavaScript throws.
        Binary::Add | Binary::Sub | Binary::Mul | Binary::Div | Binary::Rem
            if matches!(left, Value::Big(_)) || matches!(right, Value::Big(_)) =>
        {
            None
        }
        Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge => {
            let order = match (left, right) {
                (Value::Big(a), Value::Big(b)) => Some(a.cmp(b)),
                // A whole number of any size is held against a number as the number it is.
                (Value::Big(a), b) => against(a, b.number()?),
                (a, Value::Big(b)) => against(b, a.number()?).map(Ordering::reverse),
                (Value::Str(a), Value::Str(b)) => Some(before(a, b)),
                (Value::Str(_), _) | (_, Value::Str(_)) => return None,
                (a, b) => {
                    let (a, b) = (a.number()?, b.number()?);
                    if crate::scope::weighing() {
                        // `<` and `>=` turn just below the number a field is held against.
                        crate::scope::weighed(a, b, Some(matches!(operator, Binary::Gt | Binary::Le)));
                    }
                    // What is no number is neither before nor after anything.
                    a.partial_cmp(&b)
                }
            };
            Some(Value::Bool(match (operator, order) {
                (_, None) => false,
                (Binary::Lt, Some(order)) => order == Ordering::Less,
                (Binary::Le, Some(order)) => order != Ordering::Greater,
                (Binary::Gt, Some(order)) => order == Ordering::Greater,
                (_, Some(order)) => order != Ordering::Less,
            }))
        }
        Binary::Add | Binary::Sub | Binary::Mul | Binary::Div | Binary::Rem => {
            let (a, b) = (left.number()?, right.number()?);
            Some(Value::Num(match operator {
                Binary::Add => a + b,
                Binary::Sub => a - b,
                Binary::Mul => a * b,
                Binary::Div => a / b,
                _ => a % b,
            }))
        }
    }
}

/// The functions of `Schema` that read or write a value by a schema, and are run of one read
/// whole: as an option, as a result, or as the value itself.
const SCHEMA_CODECS: &[&str] = &[
    "decodeEffect",
    "decodeExit",
    "decodeUnknownEffect",
    "decodeUnknownExit",
    "encodeEffect",
    "encodeExit",
    "encodeUnknownEffect",
    "encodeUnknownExit",
    "decodeOption",
    "decodeResult",
    "decodeSync",
    "decodeUnknownOption",
    "decodeUnknownResult",
    "decodeUnknownSync",
    "encodeOption",
    "encodeResult",
    "encodeSync",
    "encodeUnknownOption",
    "encodeUnknownResult",
    "encodeUnknownSync",
];

/// Whether a text passes a check: nothing where that turns on how letters outside ASCII are
/// cased or trimmed, which is not followed.
fn passes(check: &Check, text: &str) -> Option<bool> {
    let blank = |c: char| matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ');
    Some(match check {
        Check::Number
        | Check::Props(..)
        | Check::BigBound(..)
        | Check::Call(..)
        | Check::Multiple(_)
        | Check::Unique
        | Check::Library(..)
        | Check::Keys(_)
        | Check::UniqueKey
        | Check::All(_) => return None,
        Check::Points(least, most) => {
            let count = text.chars().count();
            count >= *least && most.is_none_or(|most| count <= most)
        }
        Check::Base64(url) => {
            let length = text.encode_utf16().count();
            let body = text.trim_end_matches('=');
            let padding = text.len() - body.len();
            let letters = body.bytes().all(|byte| {
                byte.is_ascii_alphanumeric()
                    || if *url {
                        matches!(byte, b'-' | b'_')
                    } else {
                        matches!(byte, b'+' | b'/')
                    }
            });
            letters
                && padding <= 2
                && match (url, padding) {
                    (true, 0) => length % 4 != 1,
                    _ => length.is_multiple_of(4),
                }
        }
        Check::Pattern(pattern) => {
            let units: Vec<u16> = text.encode_utf16().collect();
            pattern.exec(&units, 0, pattern.flags.sticky).ok()?.is_some()
        }
        Check::Len(least, most) => {
            let length = text.encode_utf16().count();
            length >= *least && most.is_none_or(|most| length <= most)
        }
        Check::StartsWith(start) => text.starts_with(&**start),
        Check::EndsWith(end) => text.ends_with(&**end),
        Check::Includes(part) => text.contains(&**part),
        Check::Trimmed => {
            let ends = [text.chars().next(), text.chars().next_back()];
            if ends.iter().flatten().any(|c| !c.is_ascii()) {
                return None;
            }
            !ends.iter().flatten().any(|c| blank(*c))
        }
        Check::Lower | Check::Upper => {
            if !text.is_ascii() {
                return None;
            }
            match check {
                Check::Lower => text.to_ascii_lowercase() == text,
                _ => text.to_ascii_uppercase() == text,
            }
        }
        Check::Capitalized | Check::Uncapitalized => match text.chars().next() {
            None => true,
            Some(first) if !first.is_ascii() => return None,
            Some(first) => match check {
                Check::Capitalized => first.to_ascii_uppercase() == first,
                _ => first.to_ascii_lowercase() == first,
            },
        },
    })
}

/// An option, as the library makes one.
fn option(of: Option<Value>, names: &Names) -> Value {
    let mut fields = vec![(
        names.met("_tag"),
        Value::str(if of.is_some() { "Some" } else { "None" }),
    )];
    if let Some(value) = of {
        fields.push((names.met("value"), value));
    }
    fields.sort_by_key(|(name, _)| *name);
    Value::Obj(Arc::new(Obj { class: None, fields }))
}

/// What an option holds: nothing where the value is no option.
fn inside_of<'a>(value: &'a Value, names: &Names) -> Option<Option<&'a Value>> {
    let Value::Obj(obj) = value else {
        return None;
    };
    if obj.class.is_some() {
        return None;
    }
    match names.find("_tag").and_then(|tag| obj.get(tag)) {
        Some(Value::Str(tag)) if &**tag == "None" && obj.fields.len() == 1 => Some(None),
        Some(Value::Str(tag)) if &**tag == "Some" && obj.fields.len() == 2 => {
            names.find("value").and_then(|key| obj.get(key)).map(Some)
        }
        _ => None,
    }
}

/// A value read or written by a schema that changes it: nothing where the schema refuses
/// it, and nothing at all where what it comes to is not followed.
fn coded(codec: Codec, value: &Value, way: Way, names: &Names) -> Option<Option<Value>> {
    let blank = |c: char| matches!(c, '\t' | '\n' | '\u{b}' | '\u{c}' | '\r' | ' ');
    let reads = matches!(way, Way::Decode | Way::Encoded);
    Some(match (codec, value) {
        (Codec::NumberFromString(finite), Value::Str(text)) if reads => {
            if way == Way::Encoded {
                return Some(Some(value.clone()));
            }
            let number = crate::native::number_of(text);
            (!finite || number.is_finite()).then_some(Value::Num(number))
        }
        (Codec::NumberFromString(finite), Value::Num(number)) if !reads => {
            (!finite || number.is_finite()).then(|| match way {
                // Nought with a sign is written with it, which the language does not do.
                Way::Encode if *number == 0.0 && number.is_sign_negative() => Value::str("-0"),
                Way::Encode => Value::str(&written(*number)),
                _ => value.clone(),
            })
        }
        (Codec::Trim, Value::Str(text)) => {
            let trimmed = text.trim_matches(blank);
            // A blank outside ASCII is one too, and which those are is not followed.
            if [trimmed.chars().next(), trimmed.chars().next_back()]
                .iter()
                .flatten()
                .any(|c| !c.is_ascii())
            {
                return None;
            }
            match way {
                Way::Decode => Some(Value::str(trimmed)),
                Way::Encoded => Some(value.clone()),
                Way::Is | Way::Encode => (trimmed.len() == text.len()).then(|| value.clone()),
            }
        }
        (Codec::BooleanFromBit, Value::Num(bit)) if reads => {
            (*bit == 0.0 || *bit == 1.0).then(|| match way {
                Way::Decode => Value::Bool(*bit == 1.0),
                _ => value.clone(),
            })
        }
        (Codec::BooleanFromBit, Value::Bool(truth)) if !reads => Some(match way {
            Way::Encode => Value::Num(if *truth { 1.0 } else { 0.0 }),
            _ => value.clone(),
        }),
        // A text written another way: the text written is the side it is read from.
        (Codec::Base64(_) | Codec::Hex | Codec::Uri, Value::Str(text)) => match way {
            Way::Is | Way::Encoded => Some(value.clone()),
            Way::Decode => match codec {
                Codec::Base64(url) => base64_decoded(text, url)?.map(|bytes| text_of(&bytes)),
                Codec::Hex => hex_decoded(text).map(|bytes| text_of(&bytes)),
                _ => uri_decoded(text).map(|text| Value::str(&text)),
            },
            Way::Encode => Some(Value::str(&match codec {
                Codec::Base64(url) => base64_written(text.as_bytes(), url),
                Codec::Hex => text.bytes().map(|byte| format!("{byte:02x}")).collect(),
                _ => uri_written(text),
            })),
        },
        (Codec::Json, value) => match way {
            Way::Is => Some(value.clone()),
            Way::Encoded => match value {
                Value::Str(_) => Some(value.clone()),
                _ => None,
            },
            Way::Decode => match value {
                Value::Str(text) => json_parsed(text, names)?,
                _ => None,
            },
            Way::Encode => json_written(value, names, true)?.map(|text| Value::str(&text)),
        },
        (Codec::BooleanLiterals, Value::Str(text)) if reads => {
            let truth = match &**text {
                "true" | "yes" | "on" | "1" | "y" => true,
                "false" | "no" | "off" | "0" | "n" => false,
                _ => return Some(None),
            };
            Some(match way {
                Way::Decode => Value::Bool(truth),
                _ => value.clone(),
            })
        }
        (Codec::BooleanLiterals, Value::Bool(truth)) if !reads => Some(match way {
            Way::Encode => Value::str(if *truth { "true" } else { "false" }),
            _ => value.clone(),
        }),
        (Codec::BigIntFromString, Value::Str(text)) if reads => {
            if way == Way::Encoded {
                return Some(Some(value.clone()));
            }
            let digits = text.strip_prefix('-').unwrap_or(text);
            if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
                // A sign written out, and digits of other kinds, are not followed.
                return if text.is_ascii() && !text.starts_with('+') {
                    Some(None)
                } else {
                    None
                };
            }
            text.parse::<Whole>().ok().map(Value::big)
        }
        (Codec::BigIntFromString, Value::Big(whole)) if !reads => Some(match way {
            Way::Encode => Value::str(&whole.to_string()),
            _ => value.clone(),
        }),
        _ => None,
    })
}

/// Bytes read as UTF-8, as a decoder that is not fatal reads them: what is no character is
/// the character that stands for one, and a mark of the order of bytes is kept.
fn text_of(bytes: &[u8]) -> Value {
    Value::str(&String::from_utf8_lossy(bytes))
}

const BASE64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_URL: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/// The bytes base64 writes, as the library reads them: nothing where it refuses them, and
/// nothing at all where it reads them by the platform's own decoder (a long text, or one
/// with a line break), which is not followed.
fn base64_decoded(text: &str, url: bool) -> Option<Option<Vec<u8>>> {
    if text.len() >= 128 || text.contains(['\n', '\r']) {
        return None;
    }
    let alphabet = if url { BASE64_URL } else { BASE64 };
    let code = |byte: u8| {
        alphabet
            .iter()
            .position(|letter| *letter == byte)
            .map(|at| at as u32)
    };
    let padded = text.ends_with('=');
    let body = text.trim_end_matches('=');
    let padding = text.len() - body.len();
    let refused = if url {
        (padded && !text.len().is_multiple_of(4)) || (!padded && text.len() % 4 == 1) || padding > 2
    } else {
        !text.len().is_multiple_of(4) || padding > 2
    };
    if refused || body.bytes().any(|byte| code(byte).is_none()) {
        return Some(None);
    }
    let codes: Vec<u32> = body.bytes().filter_map(code).collect();
    let mut out = Vec::with_capacity(codes.len() * 3 / 4);
    for chunk in codes.chunks(4) {
        let joined = chunk
            .iter()
            .enumerate()
            .fold(0u32, |all, (at, code)| all | code << (18 - 6 * at as u32));
        let count = match chunk.len() {
            4 => 3,
            3 => 2,
            2 => 1,
            _ => return Some(None),
        };
        for at in 0..count {
            out.push((joined >> (16 - 8 * at)) as u8);
        }
    }
    Some(Some(out))
}

/// What base64 writes of bytes: with its padding, and without it in the letters of a web
/// address.
fn base64_written(bytes: &[u8], url: bool) -> String {
    let alphabet = if url { BASE64_URL } else { BASE64 };
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let joined = chunk.iter().enumerate().fold(0u32, |all, (at, byte)| {
            all | (*byte as u32) << (16 - 8 * at as u32)
        });
        for at in 0..=chunk.len() {
            out.push(alphabet[((joined >> (18 - 6 * at)) & 63) as usize] as char);
        }
        if !url {
            out.push_str(&"=".repeat(3 - chunk.len()));
        }
    }
    out
}

/// The bytes hex writes: nothing where it is not an even count of hex digits.
fn hex_decoded(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) || !text.is_ascii() {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).ok())
        .collect()
}

/// A text as `decodeURIComponent` reads it: nothing where a `%` is not followed by two hex
/// digits, or what they write is no UTF-8.
fn uri_decoded(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut at = 0;
    while at < bytes.len() {
        if bytes[at] == b'%' {
            let digits = text.get(at + 1..at + 3)?;
            if !digits.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            out.push(u8::from_str_radix(digits, 16).ok()?);
            at += 3;
        } else {
            out.push(bytes[at]);
            at += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// A text as `encodeURIComponent` writes it.
fn uri_written(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// Whether a key is one an object of the language puts first, in the order of the number
/// it writes.
fn index_key(key: &str) -> bool {
    key.parse::<u32>()
        .is_ok_and(|number| number < u32::MAX && number.to_string() == key)
}

/// A JSON text as `JSON.parse` reads it: nothing where it refuses it, and nothing at all
/// where what it makes is not followed (a nought with a sign, a key the language puts
/// first, a half of a character escaped alone).
fn json_parsed(text: &str, names: &Names) -> Option<Option<Value>> {
    if text.contains("-0") || text.contains("__proto__") {
        return None;
    }
    let parsed: serde_json::Value = match serde_json::from_str(text) {
        Ok(parsed) => parsed,
        Err(_) if text.contains("\\u") => return None,
        Err(_) => return Some(None),
    };
    fn value(json: &serde_json::Value, names: &Names) -> Option<Value> {
        Some(match json {
            serde_json::Value::Null => Value::Null,
            serde_json::Value::Bool(truth) => Value::Bool(*truth),
            serde_json::Value::Number(number) => Value::Num(number.as_f64()?),
            serde_json::Value::String(text) => Value::str(text),
            serde_json::Value::Array(items) => Value::Arr(Arc::new(
                items
                    .iter()
                    .map(|item| value(item, names))
                    .collect::<Option<_>>()?,
            )),
            serde_json::Value::Object(fields) => {
                if fields.keys().any(|key| index_key(key)) {
                    return None;
                }
                Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: fields
                        .iter()
                        .map(|(key, held)| Some((names.met(key), value(held, names)?)))
                        .collect::<Option<_>>()?,
                }))
            }
        })
    }
    Some(Some(value(&parsed, names)?))
}

/// A value as `JSON.stringify` writes it: nothing where it writes nothing (`undefined`),
/// and nothing at all where what it writes is not followed (something the library makes,
/// which writes itself its own way, a bigint, which it refuses by throwing).
fn json_written(value: &Value, names: &Names, top: bool) -> Option<Option<String>> {
    Some(Some(match value {
        Value::Undef | Value::Fn(_) if top => return Some(None),
        Value::Undef | Value::Fn(_) => return Some(None),
        Value::Null => "null".into(),
        Value::Bool(truth) => truth.to_string(),
        Value::Num(number) if number.is_finite() => written(*number),
        Value::Num(_) => "null".into(),
        Value::Str(text) => {
            let mut out = String::from("\"");
            for c in text.chars() {
                match c {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\u{8}' => out.push_str("\\b"),
                    '\u{c}' => out.push_str("\\f"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
                    c => out.push(c),
                }
            }
            out.push('"');
            out
        }
        Value::Arr(items) => {
            let mut written = Vec::with_capacity(items.len());
            for item in items.iter() {
                written.push(json_written(item, names, false)?.unwrap_or_else(|| "null".into()));
            }
            format!("[{}]", written.join(","))
        }
        Value::Obj(obj) => {
            if obj.class.is_some()
                || library_made(obj, names)
                || obj.fields.iter().any(|(key, _)| {
                    let key = names.text(*key);
                    key.starts_with('\u{1}') || index_key(key)
                })
            {
                return None;
            }
            let mut written = Vec::with_capacity(obj.fields.len());
            for (key, held) in &obj.fields {
                if let Some(held) = json_written(held, names, false)? {
                    written.push(format!(
                        "{}:{held}",
                        json_written(&Value::str(names.text(*key)), names, false)??
                    ));
                }
            }
            format!("{{{}}}", written.join(","))
        }
        Value::Big(_) | Value::Lib(_) => return None,
    }))
}

/// Whether an object is one the library made, or a class did: it holds keys that are not
/// followed here.
fn library_made(obj: &Obj, names: &Names) -> bool {
    names.find("_tag").and_then(|tag| obj.get(tag)).is_some_and(
        |tag| matches!(tag, Value::Str(tag) if matches!(&**tag, "Some" | "None" | "Success" | "Failure")),
    )
}

/// Whether a value is one JSON writes.
fn json(value: &Value, names: &Names) -> Option<bool> {
    Some(match value {
        Value::Null | Value::Str(_) | Value::Bool(_) => true,
        Value::Num(number) => number.is_finite(),
        Value::Arr(items) => {
            for item in items.iter() {
                if !json(item, names)? {
                    return Some(false);
                }
            }
            true
        }
        Value::Obj(obj) => {
            if obj.class.is_some() || library_made(obj, names) {
                return None;
            }
            for (_, held) in &obj.fields {
                if !json(held, names)? {
                    return Some(false);
                }
            }
            true
        }
        Value::Lib(_) => return None,
        _ => false,
    })
}

/// What a schema is read with: the model it is of, for the functions it calls.
struct Cx<'a, 'h> {
    program: &'a Program,
    line: u32,
    host: &'a mut Option<&'h mut dyn Host>,
    depth: usize,
}

/// Whether a schema gives back something other than what it takes.
fn changes(shape: &Shape) -> bool {
    match shape {
        Shape::Ty(_)
        | Shape::Unknown
        | Shape::Str(_)
        | Shape::Void
        | Shape::Object
        | Shape::Big(_)
        | Shape::Json
        | Shape::Check(_) => false,
        Shape::List(of, ..)
        | Shape::Record(of, ..)
        | Shape::Optional(of)
        | Shape::OptionOf(of)
        | Shape::Checked(of, _)
        | Shape::TypeOf(of)
        | Shape::EncodedOf(of) => changes(of),
        Shape::Tuple(of) | Shape::Union(of) => of.iter().any(changes),
        Shape::TupleRest(of, rest) => of.iter().any(changes) || changes(rest),
        Shape::Struct(fields) => fields.iter().any(|(_, of)| changes(of)),
        Shape::StructRest(fields, rest) => fields.iter().any(|(_, of)| changes(of)) || changes(rest),
        Shape::ResultOf(success, failure) => changes(success) || changes(failure),
        Shape::Ensure(_) => true,
        Shape::Made(Made::Is(..)) => false,
        Shape::Made(Made::Each(.., of)) | Shape::Made(Made::Redacted(of, false)) => changes(of),
        Shape::Made(_)
        | Shape::Codec(_)
        | Shape::Default(..)
        | Shape::OptionFrom(..)
        | Shape::OptionNullish(_)
        | Shape::OptionField(..)
        | Shape::TagOmit(_)
        | Shape::Suspend(_)
        | Shape::Transform(..)
        | Shape::Compose(..) => true,
    }
}

/// A function of the library, called.
fn library(module: &str, member: &str, args: Vec<Value>, names: &Names, cx: &mut Cx) -> Option<Value> {
    let function = cx
        .program
        .library_of(names.find(module)?, names.find(member)?)?
        .ok()?;
    cx.program.call(&function, args, cx.line, cx.host).ok()
}

/// What a function of the library gave, where it may give an option: none is a refusal.
fn handed(value: Value, optional: bool, names: &Names) -> Option<Option<Value>> {
    if !optional {
        return Some(Some(value));
    }
    Some(inside_of(&value, names)?.cloned())
}

/// A value as a schema of something the library makes keeps it.
fn made_kept(made: &Made, value: &Value, names: &Names, way: Way, cx: &mut Cx) -> Option<Option<Value>> {
    let asked = |module: &str, guard: &str, cx: &mut Cx| match library(
        module,
        guard,
        vec![value.clone()],
        names,
        cx,
    )? {
        Value::Bool(is) => Some(is),
        _ => None,
    };
    // Whether a moment is of one kind is asked only of a moment.
    let is = |module: &str, guard: &str, cx: &mut Cx| {
        if module == "DateTime" && matches!(guard, "isUtc" | "isZoned") && !asked(module, "isDateTime", cx)? {
            return Some(false);
        }
        asked(module, guard, cx)
    };
    match made {
        Made::Is(module, guard) => Some(is(module, guard, cx)?.then(|| value.clone())),
        Made::From(module, guard, from, (decode, decodes), (encode, encodes)) => match way {
            Way::Is => Some(is(module, guard, cx)?.then(|| value.clone())),
            Way::Encoded => keep(from, value, names, way, cx),
            Way::Decode => match keep(from, value, names, way, cx)? {
                Some(read) => handed(library(module, decode, vec![read], names, cx)?, *decodes, names),
                None => Some(None),
            },
            Way::Encode => {
                if !is(module, guard, cx)? {
                    return Some(None);
                }
                if encode.is_empty() {
                    return None;
                }
                let written = library(module, encode, vec![value.clone()], names, cx)?;
                match handed(written, *encodes, names)? {
                    Some(written) => keep(from, &written, names, way, cx),
                    None => Some(None),
                }
            }
        },
        Made::Each(module, guard, apart, together, of) => {
            if !is(module, guard, cx)? {
                return Some(None);
            }
            let held = if apart.is_empty() {
                match value {
                    Value::Obj(obj) => obj.get(names.find("\u{1}iterate")?)?.clone(),
                    _ => return None,
                }
            } else {
                library(module, apart, vec![value.clone()], names, cx)?
            };
            let Value::Arr(items) = held else {
                return None;
            };
            let mut kept = Vec::with_capacity(items.len());
            let mut refused = false;
            for item in items.iter() {
                match keep(of, item, names, way, cx)? {
                    Some(value) => kept.push(value),
                    None => refused = true,
                }
            }
            if refused {
                return Some(None);
            }
            Some(Some(library(
                module,
                together,
                vec![Value::Arr(Arc::new(kept))],
                names,
                cx,
            )?))
        }
        Made::Redacted(of, from) => {
            let wrapped = |value: Value, cx: &mut Cx| library("Redacted", "make", vec![value], names, cx);
            let reads = *from && matches!(way, Way::Decode | Way::Encoded);
            if reads {
                return match (keep(of, value, names, way, cx)?, way) {
                    (Some(read), Way::Decode) => Some(Some(wrapped(read, cx)?)),
                    (read, _) => Some(read),
                };
            }
            if !is("Redacted", "isRedacted", cx)? {
                return Some(None);
            }
            let inside = library("Redacted", "value", vec![value.clone()], names, cx)?;
            match (keep(of, &inside, names, way, cx)?, *from && way == Way::Encode) {
                (Some(kept), true) => Some(Some(kept)),
                (Some(kept), false) => Some(Some(wrapped(kept, cx)?)),
                (None, _) => Some(None),
            }
        }
    }
}

/// Whether a value holds to a check that is asked of what a schema reads to.
fn holds(check: &Check, value: &Value, names: &Names, cx: &mut Cx) -> Option<bool> {
    match check {
        Check::Call(function, guard) => {
            match cx
                .program
                .call(function, vec![value.clone()], cx.line, cx.host)
                .ok()?
            {
                Value::Bool(said) => Some(said),
                Value::Undef if !guard => Some(true),
                Value::Str(_) if !guard => Some(false),
                _ => None,
            }
        }
        Check::Multiple(divisor) => {
            let Value::Num(_) = value else {
                return None;
            };
            let remainder = cx
                .program
                .library_of(names.find("Number")?, names.find("remainder")?)?
                .ok()?;
            match cx
                .program
                .call(
                    &remainder,
                    vec![value.clone(), Value::Num(*divisor)],
                    cx.line,
                    cx.host,
                )
                .ok()?
            {
                Value::Num(left) => Some(left == 0.0),
                _ => None,
            }
        }
        Check::Library(module, member, args) => {
            let mut all = vec![value.clone()];
            all.extend(args.iter().cloned());
            match library(module, member, all, names, cx)? {
                Value::Bool(said) => Some(said),
                _ => None,
            }
        }
        Check::Keys(shape) => {
            let Value::Obj(obj) = value else {
                return None;
            };
            if obj.class.is_some() || library_made(obj, names) {
                return None;
            }
            for (key, _) in &obj.fields {
                if keep(shape, &Value::str(names.text(*key)), names, Way::Is, cx)?.is_none() {
                    return Some(false);
                }
            }
            Some(true)
        }
        Check::UniqueKey => {
            let Value::Arr(items) = value else {
                return None;
            };
            let mut keys = Vec::with_capacity(items.len());
            for item in items.iter() {
                let Value::Arr(pair) = item else {
                    return None;
                };
                keys.push(pair.first().cloned().unwrap_or(Value::Undef));
            }
            let same = Same::of(names);
            Some(
                !keys
                    .iter()
                    .enumerate()
                    .any(|(at, key)| keys[..at].iter().any(|before| equal(before, key, same))),
            )
        }
        Check::Unique => {
            let Value::Arr(items) = value else {
                return None;
            };
            let same = Same::of(names);
            Some(
                !items
                    .iter()
                    .enumerate()
                    .any(|(at, item)| items[..at].iter().any(|before| equal(before, item, same))),
            )
        }
        _ => None,
    }
}

/// What a struct makes of one of its fields.
enum Slot {
    Refused,
    Omitted,
    Kept(Value),
}

/// A field of a struct as its schema keeps it: what is held there, or nothing where the
/// field is left out.
fn field(shape: &Shape, held: Option<&Value>, names: &Names, way: Way, cx: &mut Cx) -> Option<Slot> {
    let kept = |kept: Option<Value>| kept.map_or(Slot::Refused, Slot::Kept);
    Some(match (shape, held) {
        (Shape::OptionField(undefined, null, of), held) => {
            let nothing = match held {
                None => true,
                Some(Value::Undef) => *undefined,
                Some(Value::Null) => *null,
                Some(_) => false,
            };
            match (way, held) {
                (Way::Decode, _) if nothing => Slot::Kept(option(None, names)),
                (Way::Decode, Some(held)) => {
                    kept(keep(of, held, names, way, cx)?.map(|inside| option(Some(inside), names)))
                }
                (Way::Encoded, None) => Slot::Omitted,
                (Way::Encoded, Some(held)) if nothing => Slot::Kept(held.clone()),
                (Way::Encoded, Some(held)) => kept(keep(of, held, names, way, cx)?),
                (Way::Is, Some(held)) => kept(keep(&Shape::OptionOf(of.clone()), held, names, way, cx)?),
                (Way::Encode, None) => Slot::Omitted,
                (Way::Encode, Some(held)) => match inside_of(held, names) {
                    Some(None) => Slot::Omitted,
                    Some(Some(inside)) => kept(keep(of, inside, names, way, cx)?),
                    None => Slot::Refused,
                },
                (Way::Decode | Way::Is, None) => Slot::Refused,
            }
        }
        (Shape::Default(inner, given, typed, key), held) => {
            let missing = held.is_none() || (!*key && matches!(held, Some(Value::Undef)));
            match way {
                Way::Decode if missing && *typed => Slot::Kept(given.clone()),
                Way::Decode if missing => kept(keep(inner, given, names, way, cx)?),
                _ => field(inner, held, names, way, cx)?,
            }
        }
        (Shape::TagOmit(tag), held) => {
            let is = matches!(held, Some(Value::Str(held)) if **held == **tag);
            match (way, held) {
                (Way::Decode, None) => Slot::Kept(Value::Str(tag.clone())),
                (Way::Encode | Way::Encoded, None) => Slot::Omitted,
                (Way::Is, None) => Slot::Refused,
                (_, Some(_)) if !is => Slot::Refused,
                (Way::Encode, Some(_)) => Slot::Omitted,
                (_, Some(held)) => Slot::Kept(held.clone()),
            }
        }
        (Shape::Optional(_), None) => Slot::Omitted,
        (_, None) => Slot::Refused,
        (shape, Some(held)) => kept(keep(shape, held, names, way, cx)?),
    })
}

/// A value as a schema keeps it, where the schema is read as `Schema.is` and decoding read
/// one: nothing where the schema refuses it, and nothing at all where that is not followed.
fn keep(shape: &Shape, value: &Value, names: &Names, way: Way, cx: &mut Cx) -> Option<Option<Value>> {
    let nothing = matches!(value, Value::Null | Value::Undef);
    match (shape, value) {
        (Shape::Ty(ty), value) => kept(ty, value, names),
        (Shape::Unknown, value) => Some(Some(value.clone())),
        (Shape::Optional(inner), value) => keep(inner, value, names, way, cx),
        (Shape::Check(_), _) => None,
        (Shape::Str(checks), Value::Str(text)) => {
            for check in checks {
                if !passes(check, text)? {
                    return Some(None);
                }
            }
            Some(Some(value.clone()))
        }
        (Shape::Str(_), _) => Some(None),
        (Shape::List(of, least, most), Value::Arr(items)) => {
            // Whether a length is still asked of what a changing schema reads from is not
            // followed.
            if way == Way::Encoded && (*least > 0 || most.is_some()) && changes(of) {
                return None;
            }
            if items.len() < *least || most.is_some_and(|most| items.len() > most) {
                return Some(None);
            }
            let mut made = Vec::with_capacity(items.len());
            let mut refused = false;
            for item in items.iter() {
                match keep(of, item, names, way, cx)? {
                    Some(value) => made.push(value),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| Value::Arr(Arc::new(made))))
        }
        (Shape::Tuple(of), Value::Arr(items)) => {
            if items.len() != of.len() {
                return Some(None);
            }
            let mut made = Vec::with_capacity(items.len());
            let mut refused = false;
            for (of, item) in of.iter().zip(items.iter()) {
                match keep(of, item, names, way, cx)? {
                    Some(value) => made.push(value),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| Value::Arr(Arc::new(made))))
        }
        (Shape::TupleRest(of, rest), Value::Arr(items)) => {
            if items.len() < of.len() {
                return Some(None);
            }
            let mut made = Vec::with_capacity(items.len());
            let mut refused = false;
            for (at, item) in items.iter().enumerate() {
                match keep(of.get(at).unwrap_or(rest), item, names, way, cx)? {
                    Some(value) => made.push(value),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| Value::Arr(Arc::new(made))))
        }
        (Shape::List(..) | Shape::Tuple(_) | Shape::TupleRest(..), _) => Some(None),
        (Shape::Void, _) => Some(Some(Value::Undef)),
        (Shape::Ensure(of), value) => {
            let list = Shape::List(of.clone(), 0, None);
            match (way, value) {
                (Way::Is, _) | (Way::Decode | Way::Encoded, Value::Arr(_)) => {
                    keep(&list, value, names, way, cx)
                }
                (Way::Encoded, _) => keep(of, value, names, way, cx),
                (Way::Decode, _) => {
                    Some(keep(of, value, names, way, cx)?.map(|one| Value::Arr(Arc::new(vec![one]))))
                }
                (Way::Encode, _) => Some(match keep(&list, value, names, way, cx)? {
                    Some(Value::Arr(items)) if items.len() == 1 => Some(items[0].clone()),
                    written => written,
                }),
            }
        }
        (Shape::Made(made), value) => made_kept(made, value, names, way, cx),
        (Shape::Checked(base, checks), value) => {
            let held = |value: &Value, cx: &mut Cx| {
                for check in checks {
                    if !holds(check, value, names, cx)? {
                        return Some(false);
                    }
                }
                Some(true)
            };
            match way {
                Way::Encoded if changes(base) => None,
                Way::Is | Way::Encoded | Way::Decode => match keep(base, value, names, way, cx)? {
                    Some(kept) => Some(held(&kept, cx)?.then_some(kept)),
                    None => Some(None),
                },
                Way::Encode => {
                    if keep(base, value, names, Way::Is, cx)?.is_none() || !held(value, cx)? {
                        return Some(None);
                    }
                    keep(base, value, names, way, cx)
                }
            }
        }
        (Shape::Suspend(thunk), value) => {
            if cx.depth > 256 {
                return None;
            }
            let schema = cx.program.call(thunk, Vec::new(), cx.line, cx.host).ok()?;
            let shape = cx.program.shaped(&schema)?;
            cx.depth += 1;
            let kept = keep(&shape, value, names, way, cx);
            cx.depth -= 1;
            kept
        }
        (Shape::Transform(from, to, decode, encode), value) => match way {
            Way::Is => keep(to, value, names, way, cx),
            Way::Encoded => keep(from, value, names, way, cx),
            Way::Decode => match keep(from, value, names, way, cx)? {
                Some(read) => {
                    let turned = cx.program.call(decode, vec![read], cx.line, cx.host).ok()?;
                    keep(to, &turned, names, way, cx)
                }
                None => Some(None),
            },
            Way::Encode => match keep(to, value, names, way, cx)? {
                Some(written) => {
                    let turned = cx.program.call(encode, vec![written], cx.line, cx.host).ok()?;
                    keep(from, &turned, names, way, cx)
                }
                None => Some(None),
            },
        },
        (Shape::Compose(from, to), value) => match way {
            Way::Is => keep(to, value, names, way, cx),
            Way::Encoded => keep(from, value, names, way, cx),
            Way::Decode => match keep(from, value, names, way, cx)? {
                Some(read) => keep(to, &read, names, way, cx),
                None => Some(None),
            },
            Way::Encode => match keep(to, value, names, way, cx)? {
                Some(written) => keep(from, &written, names, way, cx),
                None => Some(None),
            },
        },
        (Shape::TypeOf(inner), value) => keep(inner, value, names, Way::Is, cx),
        (Shape::EncodedOf(inner), value) => keep(inner, value, names, Way::Encoded, cx),
        (Shape::Codec(codec), value) => coded(*codec, value, way, names),
        (Shape::OptionOf(inner), value) => match inside_of(value, names) {
            Some(None) => Some(Some(value.clone())),
            Some(Some(inside)) => {
                Some(keep(inner, inside, names, way, cx)?.map(|kept| option(Some(kept), names)))
            }
            None => Some(None),
        },
        (Shape::OptionFrom(null, inner), value) => {
            let nothing = if *null { Value::Null } else { Value::Undef };
            let is_nothing = matches!((null, value), (true, Value::Null) | (false, Value::Undef));
            match way {
                Way::Is => keep(&Shape::OptionOf(inner.clone()), value, names, way, cx),
                Way::Encoded if is_nothing => Some(Some(value.clone())),
                Way::Encoded => keep(inner, value, names, way, cx),
                Way::Decode if is_nothing => Some(Some(option(None, names))),
                Way::Decode => {
                    Some(keep(inner, value, names, way, cx)?.map(|kept| option(Some(kept), names)))
                }
                Way::Encode => match inside_of(value, names) {
                    Some(None) => Some(Some(nothing)),
                    Some(Some(inside)) => keep(inner, inside, names, way, cx),
                    None => Some(None),
                },
            }
        }
        (Shape::Object, Value::Obj(_) | Value::Arr(_) | Value::Fn(_)) => Some(Some(value.clone())),
        (Shape::Object, Value::Lib(_)) => None,
        (Shape::Object, _) => Some(None),
        (Shape::Big(checks), Value::Big(whole)) => Some(
            checks
                .iter()
                .all(|check| match check {
                    Check::BigBound(least, most) => {
                        least
                            .as_ref()
                            .is_none_or(|(bound, with)| **whole > **bound || (*with && **whole == **bound))
                            && most.as_ref().is_none_or(|(bound, with)| {
                                **whole < **bound || (*with && **whole == **bound)
                            })
                    }
                    _ => false,
                })
                .then(|| value.clone()),
        ),
        (Shape::Big(_), _) => Some(None),
        (Shape::ResultOf(success, failure), Value::Obj(obj)) => {
            if obj.class.is_some() {
                return Some(None);
            }
            let (tag, key, of) = match names.find("_tag").and_then(|tag| obj.get(tag)) {
                Some(Value::Str(tag)) if &**tag == "Success" => ("Success", "success", success),
                Some(Value::Str(tag)) if &**tag == "Failure" => ("Failure", "failure", failure),
                _ => return Some(None),
            };
            let inside = names
                .find(key)
                .and_then(|key| obj.get(key))
                .unwrap_or(&Value::Undef);
            if obj.fields.len() > 2 {
                return Some(None);
            }
            Some(keep(of, inside, names, way, cx)?.map(|kept| {
                let mut fields = vec![(names.met("_tag"), Value::str(tag))];
                if !matches!(kept, Value::Undef) {
                    fields.push((names.met(key), kept));
                }
                fields.sort_by_key(|(name, _)| *name);
                Value::Obj(Arc::new(Obj { class: None, fields }))
            }))
        }
        (Shape::ResultOf(..), _) => Some(None),
        (Shape::OptionNullish(inner), value) => {
            let nothing = matches!(value, Value::Null | Value::Undef);
            match way {
                Way::Is => keep(&Shape::OptionOf(inner.clone()), value, names, way, cx),
                Way::Encoded if nothing => Some(Some(value.clone())),
                Way::Encoded => keep(inner, value, names, way, cx),
                Way::Decode if nothing => Some(Some(option(None, names))),
                Way::Decode => {
                    Some(keep(inner, value, names, way, cx)?.map(|kept| option(Some(kept), names)))
                }
                Way::Encode => match inside_of(value, names) {
                    Some(None) => Some(Some(Value::Undef)),
                    Some(Some(inside)) => keep(inner, inside, names, way, cx),
                    None => Some(None),
                },
            }
        }
        // These are fields of a struct: alone, what they take is not followed.
        (Shape::OptionField(..) | Shape::TagOmit(_) | Shape::Default(..), _) => None,
        (Shape::Json, value) => Some(json(value, names)?.then(|| value.clone())),
        (Shape::StructRest(fields, rest), Value::Obj(obj)) => {
            if obj.class.is_some() || library_made(obj, names) {
                return None;
            }
            let mut made = Vec::with_capacity(obj.fields.len());
            let mut refused = false;
            for (name, inner) in fields {
                let held = names.find(name).and_then(|key| obj.get(key));
                match field(inner, held, names, way, cx)? {
                    Slot::Kept(value) => made.push((names.met(name), value)),
                    Slot::Omitted => {}
                    Slot::Refused => refused = true,
                }
            }
            for (key, held) in &obj.fields {
                if fields.iter().any(|(name, _)| names.find(name) == Some(*key)) {
                    continue;
                }
                match keep(rest, held, names, way, cx)? {
                    Some(value) => made.push((*key, value)),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| {
                Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: made,
                }))
            }))
        }
        (Shape::StructRest(..), _) => Some(None),
        (Shape::Record(of, least, most), Value::Obj(obj)) => {
            if obj.class.is_some() || library_made(obj, names) {
                return None;
            }
            if way == Way::Encoded && (*least > 0 || most.is_some()) && changes(of) {
                return None;
            }
            if obj.fields.len() < *least || most.is_some_and(|most| obj.fields.len() > most) {
                return Some(None);
            }
            let mut made = Vec::with_capacity(obj.fields.len());
            let mut refused = false;
            for (key, held) in &obj.fields {
                match keep(of, held, names, way, cx)? {
                    Some(value) => made.push((*key, value)),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| {
                Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: made,
                }))
            }))
        }
        (Shape::Record(..), _) => Some(None),
        // Anything that is not nothing is a struct that asks for no field, and is kept as
        // it is.
        (Shape::Struct(fields), value) if fields.is_empty() => Some((!nothing).then(|| value.clone())),
        (Shape::Struct(fields), Value::Obj(obj)) => {
            // What a class made is not what a struct gives back.
            if obj.class.is_some() {
                return None;
            }
            let mut made = Vec::with_capacity(fields.len());
            let mut refused = false;
            for (name, inner) in fields {
                let held = names.find(name).and_then(|key| obj.get(key));
                match field(inner, held, names, way, cx)? {
                    Slot::Kept(value) => made.push((names.met(name), value)),
                    Slot::Omitted => {}
                    Slot::Refused => refused = true,
                }
            }
            Some((!refused).then(|| {
                Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: made,
                }))
            }))
        }
        (Shape::Struct(_), _) => Some(None),
        (Shape::Union(of), value) => {
            for inner in of {
                if let Some(value) = keep(inner, value, names, way, cx)? {
                    return Some(Some(value));
                }
            }
            Some(None)
        }
    }
}

/// A value as a schema read whole keeps it: itself, a struct with the fields the schema
/// declares in the order it declares them, and a union as the first of its cases that takes
/// it. Nothing where the schema refuses it, and nothing at all where that is not followed.
fn kept(ty: &Type, value: &Value, names: &Names) -> Option<Option<Value>> {
    match (ty, value) {
        // Anything that is not nothing is a struct that asks for no field, and is kept as
        // it is.
        (Type::Struct { fields, .. }, value) if fields.is_empty() => {
            Some((!matches!(value, Value::Null | Value::Undef)).then(|| value.clone()))
        }
        (Type::Struct { fields, .. }, Value::Obj(obj)) => {
            // What a class made is not what a struct gives back.
            if obj.class.is_some() {
                return None;
            }
            let mut made = Vec::with_capacity(fields.len());
            let mut refused = false;
            for (name, inner) in fields {
                let key = names.find(name)?;
                // A field that is not there: whether it may be left out is not read.
                let held = obj.get(key)?;
                match kept(inner, held, names)? {
                    Some(value) => made.push((key, value)),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| {
                Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: made,
                }))
            }))
        }
        (Type::Struct { .. }, _) => match allows(ty, value, names)? {
            false => Some(None),
            true => None,
        },
        (Type::List { of }, Value::Arr(items)) => {
            let mut made = Vec::with_capacity(items.len());
            let mut refused = false;
            for item in items.iter() {
                match kept(of, item, names)? {
                    Some(value) => made.push(value),
                    None => refused = true,
                }
            }
            Some((!refused).then(|| Value::Arr(Arc::new(made))))
        }
        (Type::Union { of }, value) => {
            for inner in of {
                if let Some(value) = kept(inner, value, names)? {
                    return Some(Some(value));
                }
            }
            Some(None)
        }
        _ => Some(allows(ty, value, names)?.then(|| value.clone())),
    }
}

/// The functions of `Schema` that give something other than a schema, and are not run.
const SCHEMA_ANSWERS: &[&str] = &[
    "asserts",
    "decodeOption",
    "decodePromise",
    "decodeResult",
    "decodeSync",
    "decodeUnknownOption",
    "decodeUnknownPromise",
    "decodeUnknownResult",
    "decodeUnknownSync",
    "encodeOption",
    "encodePromise",
    "encodeResult",
    "encodeSync",
    "encodeUnknownOption",
    "encodeUnknownPromise",
    "encodeUnknownResult",
    "encodeUnknownSync",
    "resolveAnnotations",
    "resolveAnnotationsKey",
    "toDifferJsonPatch",
    "toEncoderXml",
    "toEquivalence",
    "toFormatter",
    "toIsoFocus",
    "toIsoSource",
    "toJsonSchemaDocument",
    "toRepresentation",
    "toStandardJSONSchemaV1",
    "toStandardSchemaV1",
];

/// What of a value its schema refuses, said to whoever wrote it: the first field at fault, what
/// it is, and what is allowed there.
fn refused(ty: &Type, value: &Value, path: &str, names: &Names) -> String {
    match (ty, value) {
        (Type::Struct { fields, .. }, Value::Obj(obj)) => {
            for (name, inner) in fields {
                let held = names
                    .find(name)
                    .and_then(|key| obj.get(key))
                    .unwrap_or(&Value::Undef);
                if allows(inner, held, names) == Some(false) {
                    let dot = if path.is_empty() { "" } else { "." };
                    return refused(inner, held, &format!("{path}{dot}{name}"), names);
                }
            }
        }
        (Type::List { of }, Value::Arr(held)) => {
            for (at, one) in held.iter().enumerate() {
                if allows(of, one, names) == Some(false) {
                    return refused(of, one, &format!("{path}[{at}]"), names);
                }
            }
        }
        _ => {}
    }
    let held = code_of(value, names);
    let subject = if path.is_empty() {
        "it".to_string()
    } else {
        format!("`{path}`")
    };
    match wanted(ty) {
        Some(wanted) => format!("{subject} is {held}, and its schema allows only {wanted}"),
        None => format!("{subject} is {held}, which its schema does not allow"),
    }
}

/// A value as JavaScript writes it, for a person to read.
fn code_of(value: &Value, names: &Names) -> String {
    match value {
        Value::Undef => "undefined".to_string(),
        Value::Big(held) => format!("{held}n"),
        Value::Arr(items) => {
            let items: Vec<String> = items.iter().map(|item| code_of(item, names)).collect();
            format!("[{}]", items.join(", "))
        }
        // What a class or the library makes is written as a report writes it anywhere.
        Value::Obj(obj) if obj.class.is_none() => fields_written(obj, None, names),
        held => held.shown(names),
    }
}

/// An object's fields as an object is written, but for one of them.
fn fields_written(obj: &Obj, but: Option<Sym>, names: &Names) -> String {
    let fields: Vec<String> = obj
        .fields
        .iter()
        .filter(|(name, _)| Some(*name) != but)
        .map(|(name, held)| {
            let name = names.text(*name);
            let plain = !name.starts_with(|first: char| first.is_ascii_digit())
                && name
                    .chars()
                    .all(|one| one.is_alphanumeric() || one == '_' || one == '$')
                && !name.is_empty();
            let name = if plain {
                name.to_string()
            } else {
                format!("{name:?}")
            };
            format!("{name}: {}", code_of(held, names))
        })
        .collect();
    if fields.is_empty() {
        "{}".to_string()
    } else {
        format!("{{ {} }}", fields.join(", "))
    }
}

/// What a schema allows, in words, where a few say it.
fn wanted(ty: &Type) -> Option<String> {
    let bounded = |kind: &str, bounds: [(&str, Option<String>); 4]| {
        if let [(_, Some(least)), (_, None), (_, Some(most)), (_, None)] = &bounds {
            return format!("{kind} from {least} to {most}");
        }
        let bounds: Vec<String> = bounds
            .into_iter()
            .filter_map(|(word, bound)| bound.map(|bound| format!("{word} {bound}")))
            .collect();
        if bounds.is_empty() {
            kind.to_string()
        } else {
            format!("{kind} {}", bounds.join(" and "))
        }
    };
    Some(match ty {
        Type::Num {
            int,
            finite,
            min,
            max,
            xmin,
            xmax,
        } => {
            let said = |bound: &Option<f64>| bound.map(|bound| bound.to_string());
            let kind = match (int, finite) {
                (true, _) => "a whole number",
                (_, true) => "a finite number",
                _ => "a number",
            };
            bounded(
                kind,
                [
                    ("at least", said(min)),
                    ("above", said(xmin)),
                    ("at most", said(max)),
                    ("below", said(xmax)),
                ],
            )
        }
        Type::Big { min, max, xmin, xmax } => {
            let said = |bound: &Option<String>| bound.as_ref().map(|bound| format!("{bound}n"));
            bounded(
                "a bigint",
                [
                    ("at least", said(min)),
                    ("above", said(xmin)),
                    ("at most", said(max)),
                    ("below", said(xmax)),
                ],
            )
        }
        Type::String { min, max } => {
            let said = |bound: &Option<usize>| bound.map(|bound| bound.to_string());
            match (min, max) {
                (None, None) => "a string".to_string(),
                _ => bounded(
                    "a string of length",
                    [
                        ("at least", said(min)),
                        ("", None),
                        ("at most", said(max)),
                        ("", None),
                    ],
                ),
            }
        }
        Type::Bool => "a boolean".to_string(),
        Type::Null => "null".to_string(),
        Type::Undef | Type::Absent => "undefined".to_string(),
        Type::Lit { value } => value.to_string(),
        Type::Decimal => "a BigDecimal".to_string(),
        Type::List { .. } => "a list".to_string(),
        Type::Union { of } => of.iter().map(wanted).collect::<Option<Vec<_>>>()?.join(" or "),
        Type::Struct { .. } | Type::Any => return None,
    })
}

/// Whether a value is what a schema says, where the schema is read whole: nothing where a
/// part the answer turns on is not.
pub fn allows(ty: &Type, value: &Value, names: &Names) -> Option<bool> {
    Some(match (ty, value) {
        (Type::Any, _) => return None,
        (Type::String { min, max }, Value::Str(held)) => {
            let long = held.encode_utf16().count();
            min.is_none_or(|least| long >= least) && max.is_none_or(|most| long <= most)
        }
        (Type::String { .. }, _) => false,
        (Type::Bool, value) => matches!(value, Value::Bool(_)),
        (Type::Null, value) => matches!(value, Value::Null),
        (Type::Undef | Type::Absent, value) => matches!(value, Value::Undef),
        (Type::Lit { value: wanted }, value) => match (wanted, value) {
            (serde_json::Value::String(wanted), Value::Str(held)) => **wanted == **held,
            (serde_json::Value::Number(wanted), Value::Num(held)) => wanted.as_f64() == Some(*held),
            (serde_json::Value::Bool(wanted), Value::Bool(held)) => wanted == held,
            (serde_json::Value::Null, Value::Null) => true,
            _ => false,
        },
        (
            Type::Num {
                int,
                finite,
                min,
                max,
                xmin,
                xmax,
            },
            Value::Num(held),
        ) => {
            // A whole number is one JavaScript holds exactly.
            (!*int || (held.fract() == 0.0 && held.abs() <= 9_007_199_254_740_991.0))
                && (!*finite || held.is_finite())
                && min.is_none_or(|bound| *held >= bound)
                && max.is_none_or(|bound| *held <= bound)
                && xmin.is_none_or(|bound| *held > bound)
                && xmax.is_none_or(|bound| *held < bound)
        }
        (Type::Num { .. }, _) => false,
        (Type::Big { min, max, xmin, xmax }, Value::Big(held)) => {
            let at = |bound: &Option<String>, keep: fn(&Whole, &Whole) -> bool| match bound {
                None => Some(true),
                Some(bound) => bound.parse::<Whole>().ok().map(|bound| keep(held, &bound)),
            };
            at(min, |a, b| a >= b)?
                && at(max, |a, b| a <= b)?
                && at(xmin, |a, b| a > b)?
                && at(xmax, |a, b| a < b)?
        }
        (Type::Big { .. }, _) => false,
        (Type::Decimal, Value::Obj(obj)) => obj.class.is_some_and(|class| names.text(class) == "#BigDecimal"),
        (Type::Decimal, _) => false,
        (Type::Struct { fields, .. }, Value::Obj(obj)) => {
            let mut is = Some(true);
            for (name, inner) in fields {
                match names.find(name).and_then(|key| obj.get(key)) {
                    Some(held) => match allows(inner, held, names) {
                        Some(true) => {}
                        Some(false) => return Some(false),
                        None => is = None,
                    },
                    // A field that is not there: refused, unless it may hold nothing, where
                    // whether it may also be left out is not read.
                    None => match allows(inner, &Value::Undef, names) {
                        Some(false) => return Some(false),
                        _ => is = None,
                    },
                }
            }
            return is;
        }
        // A struct that asks for no field is anything but nothing: a list, and a string or
        // a number too.
        (Type::Struct { fields, .. }, value) if fields.is_empty() => {
            !matches!(value, Value::Null | Value::Undef)
        }
        (Type::Struct { .. }, _) => false,
        (Type::Union { of }, value) => {
            let mut is = Some(false);
            for inner in of {
                match allows(inner, value, names) {
                    Some(true) => return Some(true),
                    Some(false) => {}
                    None => is = None,
                }
            }
            return is;
        }
        (Type::List { of }, Value::Arr(items)) => {
            let mut is = Some(true);
            for item in items.iter() {
                match allows(of, item, names) {
                    Some(true) => {}
                    Some(false) => return Some(false),
                    None => is = None,
                }
            }
            return is;
        }
        (Type::List { .. }, _) => false,
    })
}

/// The names something the library makes says how it is the same as another under.
#[derive(Clone, Copy)]
pub struct Same {
    /// What two of a kind are the same by, whatever else they hold.
    pub by: Sym,
    /// What it holds, where it holds things to loop over.
    pub items: Sym,
    /// Whether what it holds is in no order: a hash map, a hash set.
    pub unordered: Sym,
}

impl Same {
    pub fn of(names: &Names) -> Same {
        Same {
            by: names.met("\u{1}equal"),
            items: names.met("\u{1}iterate"),
            unordered: names.met("\u{1}unordered"),
        }
    }
}

/// Whether two values are the same as `Equal.equals` has it: by what they hold, whatever
/// order an object's fields were written in. `NaN` is itself, and `-0` is `0`.
///
/// Something the library makes may say what it is the same by: two of a kind are the same
/// where that is, whatever else they hold. And one that holds things in no order is the
/// same as another that holds the same things.
pub fn equal(left: &Value, right: &Value, same: Same) -> bool {
    match (left, right) {
        (Value::Num(a), Value::Num(b)) => a == b || (a.is_nan() && b.is_nan()),
        (Value::Arr(a), Value::Arr(b)) => {
            a.len() == b.len() && a.iter().zip(b.iter()).all(|(a, b)| equal(a, b, same))
        }
        (Value::Obj(a), Value::Obj(b)) => {
            if a.class != b.class {
                return false;
            }
            if let (Some(a), Some(b)) = (a.get(same.by), b.get(same.by)) {
                return equal(a, b, same);
            }
            if a.get(same.unordered).is_some_and(Value::truthy)
                && let (Some(Value::Arr(a)), Some(Value::Arr(b))) = (a.get(same.items), b.get(same.items))
            {
                // Each holds a thing once: the same number of them, and each of one in the other.
                return a.len() == b.len()
                    && a.iter()
                        .all(|item| b.iter().any(|other| equal(item, other, same)));
            }
            a.fields.len() == b.fields.len()
                && a.fields
                    .iter()
                    .all(|(name, held)| b.get(*name).is_some_and(|other| equal(held, other, same)))
        }
        _ => left == right,
    }
}

/// Whether a schema is read whole: no part of it is one nothing is asked of.
/// What `make` leaves of what it is given, with what else that held: a class keeps what its
/// schema does not name until it is asked about it.
fn with_rest(made: Value, given: &Value) -> Value {
    let (Value::Obj(made), Value::Obj(given)) = (&made, given) else {
        return made;
    };
    let mut fields = made.fields.clone();
    let rest = given.fields.iter().filter(|(key, _)| made.get(*key).is_none());
    fields.extend(rest.cloned());
    Value::Obj(Arc::new(Obj { class: None, fields }))
}

fn whole(ty: &Type) -> bool {
    match ty {
        Type::Any => false,
        Type::Struct { fields, .. } => fields.values().all(whole),
        Type::Union { of } => of.iter().all(whole),
        Type::List { of } => whole(of),
        _ => true,
    }
}
