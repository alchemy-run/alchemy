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
    /// Code the engine does not run.
    Unread(Unread),
}

pub type Res<T> = Result<T, Stop>;

/// What running an effect asks of an engine.
pub trait Host {
    /// Send a command to an aggregate: what it replied, or the rejection.
    fn send(&mut self, aggregate: Sym, command: &Value) -> Res<Value>;
    /// Start a saga under a key, if none has started under it.
    fn start(&mut self, saga: Sym, key: &Value, input: &Value) -> Res<Value>;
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
            "Effect", "Schema", "Domain", "Activity", "Layer", "Option", "Duration",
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

    fn bind(&self, pattern: &Pattern, value: Value, env: Env) -> Env {
        match pattern {
            Pattern::Name(name) => env.with(*name, value),
            Pattern::Ignore => env,
            Pattern::Object(fields) => {
                let mut env = env;
                for (key, inner) in fields {
                    let field = match &value {
                        Value::Obj(obj) => obj.get(*key).cloned().unwrap_or(Value::Undef),
                        _ => Value::Undef,
                    };
                    env = self.bind(inner, field, env);
                }
                env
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
            env = self.bind(pattern, args.next().unwrap_or(Value::Undef), env);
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
        for statement in statements {
            match statement {
                Stmt::Let(pattern, expr) => {
                    let value = self.eval(expr, env, host)?;
                    *env = self.bind(pattern, value, env.clone());
                }
                Stmt::Expr(expr) => {
                    self.eval(expr, env, host)?;
                }
                Stmt::Return(expr) => {
                    return Ok(Some(match expr {
                        Some(expr) => self.eval(expr, env, host)?,
                        None => Value::Undef,
                    }));
                }
                Stmt::If(test, then, otherwise) => {
                    let branch = if self.eval(test, env, host)?.truthy() {
                        then
                    } else {
                        otherwise
                    };
                    let mut inner = env.clone();
                    if let Some(value) = self.exec(branch, &mut inner, host)? {
                        return Ok(Some(value));
                    }
                }
            }
        }
        Ok(None)
    }

    fn op_of(&self, value: &Value, line: u32) -> Res<Arc<Lib>> {
        if let Value::Lib(inner) = value {
            match &**inner {
                Lib::Op(_) => return Ok(inner.clone()),
                Lib::Member(_, member) => match self.names.text(*member) {
                    "asVoid" => return Ok(Arc::new(Lib::Op(Op::AsVoid))),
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
                            Some(execute) => Ok(execute.clone()),
                            None => unread(line, "an activity with no execute"),
                        },
                        _ => unread(line, "an activity made of something that is no object"),
                    },
                    // What a schema or a declaration is made of is never run by a handler.
                    ("Schema" | "Domain" | "Layer", _) => Ok(Value::Undef),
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

    /// Run an effect: what it gives, with what it does to the model asked of the host.
    pub fn perform(&self, value: &Value, line: u32, host: &mut Option<&mut dyn Host>) -> Res<Value> {
        let Value::Lib(inner) = value else {
            return unread(line, "yield* of something that is no effect");
        };
        match &**inner {
            // `yield* Aggregate` and `yield* Saga` give the way to reach it.
            Lib::Class(class) => match self.kind(*class) {
                Kind::Aggregate => Ok(lib(Lib::Client(*class))),
                Kind::Saga => Ok(lib(Lib::Runs(*class))),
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
                Effect::Gen { closure, args } => self.run(closure, args.clone(), host),
                Effect::Piped { base, ops } => {
                    let mut result = self.perform(base, line, host);
                    for op in ops {
                        let Lib::Op(op) = &**op else { continue };
                        result = match (op, result) {
                            // Being stopped, or code not run, is no outcome a step can handle.
                            (_, Err(stop @ (Stop::Suspend | Stop::Unread(_)))) => return Err(stop),
                            (Op::Map(function), Ok(value)) => self.call(function, vec![value], line, host),
                            (Op::FlatMap(function), Ok(value)) => match function {
                                Value::Fn(_) => {
                                    let made = self.call(function, vec![value], line, host)?;
                                    self.perform(&made, line, host)
                                }
                                effect => self.perform(effect, line, host),
                            },
                            (Op::AsVoid, Ok(_)) => Ok(Value::Undef),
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
                let declared = self.module.classes.get(class);
                let mut fields: Vec<(Sym, Value)> = match args.first() {
                    Some(arg) => match self.eval(arg, env, host)? {
                        Value::Obj(obj) => obj.fields.clone(),
                        _ => Vec::new(),
                    },
                    None => Vec::new(),
                };
                let tag = declared.map(|declared| declared.tag).unwrap_or(*class);
                fields.retain(|(name, _)| *name != self.tag);
                fields.push((self.tag, Value::str(self.names.text(tag))));
                fields.sort_by_key(|(name, _)| *name);
                Ok(Value::Obj(Arc::new(Obj {
                    class: Some(*class),
                    fields,
                })))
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
