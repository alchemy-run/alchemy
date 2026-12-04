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
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Why a run did not give a value.
pub enum Stop {
    /// A command was refused, or an effect failed: with what.
    Reject(Value),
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
    Return(Value),
}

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
    pub id: Sym,
    length: Sym,
    pipe: Sym,
}

fn unread<T>(line: u32, what: impl Into<String>) -> Res<T> {
    Err(Stop::Unread(Unread {
        line,
        what: what.into(),
    }))
}

fn lib(lib: Lib) -> Value {
    Value::Lib(Arc::new(lib))
}

impl Program {
    pub fn new(mut names: Names, module: Module) -> Program {
        let mut globals = FxHashMap::default();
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
        ] {
            let sym = names.of(name);
            globals.insert(sym, lib(Lib::Module(sym)));
        }
        for sym in module.classes.keys() {
            globals.insert(*sym, lib(Lib::Class(*sym)));
        }
        let tag = names.of("_tag");
        let id = names.of("id");
        let length = names.of("length");
        let pipe = names.of("pipe");
        let mut program = Program {
            names,
            module,
            globals,
            tag,
            id,
            length,
            pipe,
        };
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
        for _ in 0..2 {
            let made: Vec<(Sym, Value)> = program
                .module
                .consts
                .iter()
                .filter(|(name, expr)| {
                    !matches!(expr, Expr::Function(_) | Expr::Lit(_)) && !program.globals.contains_key(name)
                })
                .filter_map(|(name, expr)| {
                    program
                        .eval(expr, &Env::default(), &mut None)
                        .ok()
                        .map(|value| (*name, value))
                })
                .collect();
            program.globals.extend(made);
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

    pub fn kind(&self, class: Sym) -> Kind {
        self.module
            .classes
            .get(&class)
            .map(|declared| declared.kind)
            .unwrap_or(Kind::Other)
    }

    pub fn tag_of(&self, value: &Value) -> Option<Arc<str>> {
        match value {
            Value::Obj(obj) => match obj.get(self.tag) {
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
            Value::Num(number) => Ok(self.names.met(&Value::Num(*number).json(&self.names).to_string())),
            _ => unread(line, "a computed key that is no text and no number"),
        }
    }

    fn bind(&self, pattern: &Pattern, value: Value, env: Env) -> Res<Env> {
        match pattern {
            Pattern::Name(name) => Ok(env.with(*name, value)),
            Pattern::Ignore => Ok(env),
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
                        Value::Obj(obj) => obj.get(key).cloned().unwrap_or(Value::Undef),
                        _ => Value::Undef,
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

    fn run(&self, closure: &Closure, args: Vec<Value>, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        let mut env = closure.env.clone();
        let mut args = args.into_iter();
        for pattern in &closure.function.params {
            env = self.bind(pattern, args.next().unwrap_or(Value::Undef), env)?;
        }
        match &closure.function.body {
            Body::Expr(expr) => self.eval(expr, &env, host),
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
            Flow::Next | Flow::Break => Ok(None),
        }
    }

    fn flow(&self, statements: &[Stmt], env: &mut Env, host: &mut Option<&mut dyn Host>) -> Res<Flow> {
        for statement in statements {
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
                Stmt::If(test, then, otherwise) => {
                    let branch = if self.eval(test, env, host)?.truthy() {
                        then
                    } else {
                        otherwise
                    };
                    let mut inner = env.clone();
                    match self.flow(branch, &mut inner, host)? {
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
                            if self.eval(test, env, host)? == on {
                                from = Some(at);
                                break;
                            }
                        }
                    }
                    let from = from.or_else(|| cases.iter().position(|(test, _)| test.is_none()));
                    if let Some(from) = from {
                        let mut inner = env.clone();
                        for (_, body) in &cases[from..] {
                            match self.flow(body, &mut inner, host)? {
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
        match &**callee {
            Lib::Member(module, member) => {
                let module = self.names.text(*module);
                let member = self.names.text(*member);
                match (module, member) {
                    // Both give what the generator function gives when called: the effect of its body.
                    ("Effect", "gen") => self.call(&first(&mut args), Vec::new(), line, host),
                    ("Effect", "fn" | "fnUntraced") => Ok(first(&mut args)),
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
                                    )
                                }
                            }
                        }
                        let largest = member == "max";
                        Ok(Value::Num(numbers.into_iter().fold(
                            if largest { f64::NEG_INFINITY } else { f64::INFINITY },
                            |best, next| if largest { best.max(next) } else { best.min(next) },
                        )))
                    }
                    ("Math", "abs" | "floor" | "ceil" | "round" | "trunc") => match first(&mut args) {
                        Value::Num(number) => Ok(Value::Num(match member {
                            "abs" => number.abs(),
                            "floor" => number.floor(),
                            "ceil" => number.ceil(),
                            "trunc" => number.trunc(),
                            // JavaScript rounds a half up, towards positive infinity.
                            _ => (number + 0.5).floor(),
                        })),
                        _ => unread(line, "Math of something that is no number"),
                    },
                    ("Object", "keys" | "values" | "entries") => match first(&mut args) {
                        Value::Obj(obj) => Ok(Value::Arr(Arc::new(
                            obj.fields
                                .iter()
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
                    ("Exit", "isSuccess") => Ok(Value::Bool(
                        self.tag_of(&first(&mut args))
                            .is_some_and(|tag| &*tag == "Success"),
                    )),
                    ("Exit", "isFailure") => Ok(Value::Bool(
                        self.tag_of(&first(&mut args))
                            .is_some_and(|tag| &*tag == "Failure"),
                    )),
                    // What only a trace or a log sees changes nothing a rule reads.
                    (
                        "Effect",
                        "annotateCurrentSpan" | "log" | "logInfo" | "logDebug" | "logWarning" | "logError",
                    ) => Ok(lib(Lib::Effect(Effect::Succeed(Value::Undef)))),
                    ("Effect", "provideService") => match first(&mut args) {
                        Value::Lib(inner) => match &*inner {
                            Lib::Class(context) => Ok(lib(Lib::Op(Op::Provide(*context, first(&mut args))))),
                            _ => unread(line, "a service given that is no request context of the model"),
                        },
                        _ => unread(line, "a service given that is no request context of the model"),
                    },
                    ("Optic", "id") => Ok(lib(Lib::Optic(Vec::new()))),
                    ("Optic", "replace") => {
                        let whole = first(&mut args);
                        let path = match first(&mut args) {
                            Value::Lib(inner) => match &*inner {
                                Lib::Optic(path) => path.clone(),
                                _ => return unread(line, "Optic.replace through something that is no optic"),
                            },
                            _ => return unread(line, "Optic.replace through something that is no optic"),
                        };
                        let with = first(&mut args);
                        self.focus(&path, &whole, &mut |_| Ok(with.clone()))
                    }
                    // A time is the milliseconds it is at: a day is the day those fall on.
                    ("DateTime", "formatIsoDate" | "formatIsoDateUtc") => match first(&mut args) {
                        Value::Num(millis) => Ok(Value::Str(Arc::from(day_of(millis)))),
                        _ => unread(line, "the day of something that is no time"),
                    },
                    ("DateTime", "toEpochMillis") => Ok(first(&mut args)),
                    ("Effect", "fail") => Ok(lib(Lib::Effect(Effect::Fail(first(&mut args))))),
                    ("Effect", "map") => Ok(lib(Lib::Op(Op::Map(first(&mut args))))),
                    ("Effect", "flatMap" | "andThen" | "tap") if member != "tap" => {
                        Ok(lib(Lib::Op(Op::FlatMap(first(&mut args)))))
                    }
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
                    ("Schema", _) => Ok(Value::Lib(callee.clone())),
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
            Lib::Modify(path, change) => {
                let whole = first(&mut args);
                self.focus(path, &whole, &mut |part| {
                    self.call(change, vec![part], line, &mut None)
                })
            }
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
                // A schema made into another is a schema: `make` gives the value it was given,
                // which a brand or a check leaves as it is.
                Lib::Member(module, _) if self.names.text(*module) == "Schema" => {
                    return Ok(match name {
                        "make" | "makeUnsafe" => args.first().cloned().unwrap_or(Value::Undef),
                        _ => receiver.clone(),
                    });
                }
                // `slot.record(event)` in a decision: the event, with the instance it is recorded on.
                Lib::Slot(slot) if name == "record" => {
                    let event = args.first().cloned().unwrap_or(Value::Undef);
                    return Ok(Value::Arr(Arc::new(vec![Value::Num(*slot as f64), event])));
                }
                // An operation of an external system: what it answers is not the model's to say.
                Lib::System(system) => {
                    let operation = self.names.find(name).unwrap_or(*system);
                    return Ok(lib(Lib::Effect(Effect::Call {
                        system: *system,
                        operation,
                    })));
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
                        (
                            self.names.find("aggregate").unwrap(),
                            Value::str(self.names.text(*class)),
                        ),
                        (self.id, args.first().cloned().unwrap_or(Value::Undef)),
                    ];
                    fields.sort_by_key(|(name, _)| *name);
                    return Ok(Value::Obj(Arc::new(Obj { class: None, fields })));
                }
                // `Event.make(fields)` is `new Event(fields)`.
                Lib::Class(class) if name == "make" => {
                    return Ok(self.make(*class, args.first()));
                }
                Lib::Optic(path) => {
                    let mut path = path.clone();
                    return match (name, args.first()) {
                        ("tag", Some(Value::Str(tag))) => {
                            path.push(Focus::Tag(tag.clone()));
                            Ok(lib(Lib::Optic(path)))
                        }
                        ("key", Some(Value::Str(key))) => match self.names.find(key) {
                            Some(key) => {
                                path.push(Focus::Key(key));
                                Ok(lib(Lib::Optic(path)))
                            }
                            None => unread(
                                line,
                                format!("an optic into {key}, which nothing in the model names"),
                            ),
                        },
                        ("modify", Some(change)) => Ok(lib(Lib::Modify(path, change.clone()))),
                        _ => unread(
                            line,
                            format!("an optic's .{name}, which the engine has no model for"),
                        ),
                    };
                }
                _ => {}
            }
        }
        if name == "pipe" {
            let mut ops = Vec::with_capacity(args.len());
            for arg in &args {
                ops.push(self.op_of(arg, line)?);
            }
            return Ok(lib(Lib::Effect(Effect::Piped {
                base: receiver.clone(),
                ops,
            })));
        }
        let Value::Arr(items) = receiver else {
            return unread(line, format!(".{name} of something that is no list"));
        };
        let function = if args.is_empty() {
            Value::Undef
        } else {
            args.remove(0)
        };
        let apply = |item: &Value, host: &mut Option<&mut dyn Host>| {
            self.call(&function, vec![item.clone()], line, host)
        };
        match name {
            "map" => {
                let mut out = Vec::with_capacity(items.len());
                for item in items.iter() {
                    out.push(apply(item, host)?);
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "filter" => {
                let mut out = Vec::new();
                for item in items.iter() {
                    if apply(item, host)?.truthy() {
                        out.push(item.clone());
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "flatMap" => {
                let mut out = Vec::new();
                for item in items.iter() {
                    match apply(item, host)? {
                        Value::Arr(inner) => out.extend(inner.iter().cloned()),
                        other => out.push(other),
                    }
                }
                Ok(Value::Arr(Arc::new(out)))
            }
            "every" => {
                for item in items.iter() {
                    if !apply(item, host)?.truthy() {
                        return Ok(Value::Bool(false));
                    }
                }
                Ok(Value::Bool(true))
            }
            "some" => {
                for item in items.iter() {
                    if apply(item, host)?.truthy() {
                        return Ok(Value::Bool(true));
                    }
                }
                Ok(Value::Bool(false))
            }
            "find" => {
                for item in items.iter() {
                    if apply(item, host)?.truthy() {
                        return Ok(item.clone());
                    }
                }
                Ok(Value::Undef)
            }
            "reduce" => {
                let mut total = if args.is_empty() {
                    Value::Undef
                } else {
                    args.remove(0)
                };
                for item in items.iter() {
                    total = self.call(&function, vec![total, item.clone()], line, host)?;
                }
                Ok(total)
            }
            "includes" => Ok(Value::Bool(items.contains(&function))),
            "concat" => {
                let mut out = items.as_ref().clone();
                for other in std::iter::once(function).chain(args) {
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
    fn make(&self, class: Sym, given: Option<&Value>) -> Value {
        let mut fields: Vec<(Sym, Value)> = match given {
            Some(Value::Obj(obj)) => obj.fields.clone(),
            _ => Vec::new(),
        };
        let tag = self
            .module
            .classes
            .get(&class)
            .map(|declared| declared.tag)
            .unwrap_or(class);
        fields.retain(|(name, _)| *name != self.tag);
        fields.push((self.tag, Value::str(self.names.text(tag))));
        fields.sort_by_key(|(name, _)| *name);
        Value::Obj(Arc::new(Obj {
            class: Some(class),
            fields,
        }))
    }

    /// Change the part of a value an optic leads to. A value the optic does not lead into is left as it is.
    fn focus(
        &self,
        path: &[Focus],
        whole: &Value,
        change: &mut dyn FnMut(Value) -> Res<Value>,
    ) -> Res<Value> {
        let Some((step, rest)) = path.split_first() else {
            return change(whole.clone());
        };
        let Value::Obj(obj) = whole else {
            return Ok(whole.clone());
        };
        match step {
            Focus::Tag(tag) => match obj.get(self.tag) {
                Some(Value::Str(own)) if own == tag => self.focus(rest, whole, change),
                _ => Ok(whole.clone()),
            },
            Focus::Key(key) => {
                let Some(part) = obj.get(*key) else {
                    return Ok(whole.clone());
                };
                let changed = self.focus(rest, part, change)?;
                let fields = obj
                    .fields
                    .iter()
                    .map(|(name, value)| {
                        (
                            *name,
                            if name == key {
                                changed.clone()
                            } else {
                                value.clone()
                            },
                        )
                    })
                    .collect();
                Ok(Value::Obj(Arc::new(Obj {
                    class: obj.class,
                    fields,
                })))
            }
        }
    }

    /// Run an effect: what it gives, with what it does to the model asked of the host.
    pub fn perform(&self, value: &Value, line: u32, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        // `yield* rejection`: a rejection is the failure it names.
        if let Value::Obj(obj) = value {
            if obj.class.is_some_and(|class| self.kind(class) == Kind::Rejection) {
                return Err(Stop::Reject(value.clone()));
            }
        }
        let Value::Lib(inner) = value else {
            return unread(line, "yield* of something that is no effect");
        };
        match &**inner {
            // `yield* Aggregate` and `yield* Saga` give the way to reach it.
            Lib::Class(class) => match self.kind(*class) {
                Kind::Aggregate => Ok(lib(Lib::Client(*class))),
                Kind::Saga => Ok(lib(Lib::Runs(*class))),
                Kind::External => Ok(lib(Lib::System(*class))),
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
                        "yield* {}, which is no aggregate or saga",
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
                Effect::Finalizer(run) => {
                    if let Some(host) = host {
                        host.finalizer(run.clone());
                    }
                    Ok(Value::Undef)
                }
                Effect::Gen { closure, args } => self.run(closure, args.clone(), host),
                Effect::Piped { base, ops } => {
                    // What the steps give the effect is given before it runs, and taken back after.
                    let mut given: Vec<(Sym, Option<Value>)> = Vec::new();
                    for op in ops {
                        if let (Lib::Op(Op::Provide(context, value)), Some(host)) = (&**op, host.as_mut()) {
                            given.push((*context, host.provide(*context, Some(value.clone()))));
                        }
                    }
                    let mut result = self.perform(base, line, host);
                    if let Some(host) = host.as_mut() {
                        for (context, before) in given.into_iter().rev() {
                            host.provide(context, before);
                        }
                    }
                    for op in ops {
                        let Lib::Op(op) = &**op else { continue };
                        result = match (op, result) {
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
                            (Op::FlatMap(function), Ok(value)) => match function {
                                Value::Fn(_) => {
                                    let made = self.call(function, vec![value], line, host)?;
                                    self.perform(&made, line, host)
                                }
                                effect => self.perform(effect, line, host),
                            },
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
                            (Op::CatchAll(handler), Err(Stop::Reject(rejection))) => {
                                let made = self.call(handler, vec![rejection], line, host)?;
                                self.perform(&made, line, host)
                            }
                            (_, other) => other,
                        };
                    }
                    result
                }
            },
            _ => unread(line, "yield* of something of the library that is no effect"),
        }
    }

    pub fn eval(&self, expr: &Expr, env: &Env, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        match expr {
            Expr::Lit(value) => Ok(value.clone()),
            Expr::Var(name, line) => match env.get(*name).or_else(|| self.globals.get(name)) {
                Some(value) => Ok(value.clone()),
                None => unread(
                    *line,
                    format!(
                        "{}, which is not declared in the model's file",
                        self.names.text(*name)
                    ),
                ),
            },
            Expr::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        Item::One(expr) => out.push(self.eval(expr, env, host)?),
                        Item::Spread(expr) => {
                            if let Value::Arr(inner) = self.eval(expr, env, host)? {
                                out.extend(inner.iter().cloned());
                            }
                        }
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
                        Field::Spread(expr) => {
                            if let Value::Obj(obj) = self.eval(expr, env, host)? {
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, value.clone());
                                }
                            }
                        }
                    }
                }
                // A state is kept in one order of its fields, so that the same state is the same value.
                out.sort_by_key(|(name, _)| *name);
                Ok(Value::Obj(Arc::new(Obj {
                    class: None,
                    fields: out,
                })))
            }
            Expr::Member(object, key) => {
                let object = self.eval(object, env, host)?;
                Ok(match &object {
                    Value::Obj(obj) => obj.get(*key).cloned().unwrap_or(Value::Undef),
                    Value::Arr(items) if *key == self.length => Value::Num(items.len() as f64),
                    Value::Str(text) if *key == self.length => Value::Num(text.chars().count() as f64),
                    Value::Arr(_) => lib(Lib::Method(object.clone(), *key)),
                    Value::Lib(inner) => match &**inner {
                        Lib::Module(module) => lib(Lib::Member(*module, *key)),
                        Lib::Client(aggregate) if self.names.text(*key) == "send" => {
                            lib(Lib::Send(*aggregate))
                        }
                        Lib::Runs(saga) if self.names.text(*key) == "start" => lib(Lib::Start(*saga)),
                        Lib::Effect(_) | Lib::Member(..) if *key == self.pipe => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Member(module, _) if self.names.text(*module) == "Schema" => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Class(_) | Lib::Optic(_) | Lib::System(_) | Lib::Handle(..) => {
                            lib(Lib::Method(object.clone(), *key))
                        }
                        Lib::Client(_) | Lib::Runs(_) => lib(Lib::Method(object.clone(), *key)),
                        _ => Value::Undef,
                    },
                    _ => Value::Undef,
                })
            }
            Expr::Index(object, index) => {
                let object = self.eval(object, env, host)?;
                let index = self.eval(index, env, host)?;
                Ok(match (&object, &index) {
                    (Value::Arr(items), Value::Num(at)) => {
                        items.get(*at as usize).cloned().unwrap_or(Value::Undef)
                    }
                    (Value::Obj(obj), Value::Str(key)) => self
                        .names
                        .find(key)
                        .and_then(|key| obj.get(key).cloned())
                        .unwrap_or(Value::Undef),
                    _ => Value::Undef,
                })
            }
            Expr::Call(callee, args, line) => {
                let callee = self.eval(callee, env, host)?;
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    values.push(self.eval(arg, env, host)?);
                }
                self.call(&callee, values, *line, host)
            }
            Expr::New(class, args) => {
                let given = match args.first() {
                    Some(arg) => Some(self.eval(arg, env, host)?),
                    None => None,
                };
                Ok(self.make(*class, given.as_ref()))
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
                Value::Num(value) => Ok(Value::Num(-value)),
                _ => Ok(Value::Num(f64::NAN)),
            },
            Expr::Binary(operator, left, right) => {
                let left = self.eval(left, env, host)?;
                let right = self.eval(right, env, host)?;
                Ok(binary(*operator, &left, &right))
            }
            Expr::Yield(inner) => {
                let effect = self.eval(inner, env, host)?;
                self.perform(&effect, 0, host)
            }
            Expr::Unread(line, what) => unread(*line, what.to_string()),
            Expr::Template(texts, values) => {
                let mut out = String::new();
                for (at, text) in texts.iter().enumerate() {
                    out.push_str(text);
                    if let Some(value) = values.get(at) {
                        match self.eval(value, env, host)? {
                            Value::Str(text) => out.push_str(&text),
                            Value::Num(number) => out.push_str(&number.to_string()),
                            Value::Bool(value) => out.push_str(if value { "true" } else { "false" }),
                            Value::Null => out.push_str("null"),
                            Value::Undef => out.push_str("undefined"),
                            _ => {
                                return unread(
                                    0,
                                    "a template that writes out something that is no text or number",
                                )
                            }
                        }
                    }
                }
                Ok(Value::Str(Arc::from(out)))
            }
        }
    }
}

fn binary(operator: Binary, left: &Value, right: &Value) -> Value {
    match (operator, left, right) {
        (Binary::Eq, a, b) => Value::Bool(a == b),
        (Binary::Ne, a, b) => Value::Bool(a != b),
        (Binary::Add, Value::Str(a), Value::Str(b)) => Value::Str(Arc::from(format!("{a}{b}"))),
        (Binary::Add, Value::Str(a), Value::Num(b)) => Value::Str(Arc::from(format!("{a}{b}"))),
        (Binary::Add, Value::Num(a), Value::Str(b)) => Value::Str(Arc::from(format!("{a}{b}"))),
        (operator, Value::Num(a), Value::Num(b)) => match operator {
            Binary::Add => Value::Num(a + b),
            Binary::Sub => Value::Num(a - b),
            Binary::Mul => Value::Num(a * b),
            Binary::Div => Value::Num(a / b),
            Binary::Rem => Value::Num(a % b),
            Binary::Lt => Value::Bool(a < b),
            Binary::Le => Value::Bool(a <= b),
            Binary::Gt => Value::Bool(a > b),
            Binary::Ge => Value::Bool(a >= b),
            Binary::Eq | Binary::Ne => unreachable!(),
        },
        (operator, Value::Str(a), Value::Str(b)) => match operator {
            Binary::Lt => Value::Bool(a < b),
            Binary::Le => Value::Bool(a <= b),
            Binary::Gt => Value::Bool(a > b),
            Binary::Ge => Value::Bool(a >= b),
            _ => Value::Num(f64::NAN),
        },
        (Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge, _, _) => Value::Bool(false),
        _ => Value::Num(f64::NAN),
    }
}

/// The day a time falls on, as `2026-01-31`: the time is in milliseconds since 1970.
fn day_of(millis: f64) -> String {
    let days = (millis / 86_400_000.0).floor() as i64;
    // Days to a date, by the calendar every year since 1970 follows.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}
