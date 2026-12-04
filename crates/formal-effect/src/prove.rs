//! Proofs of the rules an aggregate declares of itself.
//!
//! A search holds a rule against the models it reaches. A proof holds it
//! against every one: it takes any state the aggregate's rules allow and any
//! command, runs `decide` and `evolve` on them, and asks a solver whether the
//! rule can be false after. The state and the command are not values but
//! names for any value, so running the code builds what the solver is asked.
//!
//! Only what is certain is called proved. Code this does not run, a writer it
//! does not know of, a solver that is not there or does not answer: each
//! leaves the rule as the search left it.

use crate::eval::{binary, Program};
use crate::ir::*;
use crate::lower::Kind;
use crate::model::{Aggregate, Model, Type};
use std::io::Write;
use std::process::{Command as Process, Stdio};
use std::sync::Arc;

/// Why running stopped. `Unproved` is said to nobody, since unproved is where every rule
/// starts. `Rejected` is a handler that failed with a rejection: it recorded nothing.
enum No {
    Unproved,
    Rejected,
}
type P<T> = Result<T, No>;

/// A value while code is run on names for values.
#[derive(Clone)]
enum S {
    /// A value that is known whole.
    Val(Value),
    /// What the solver knows as a truth, a number or a text: its term, and for a number
    /// whether it is whole.
    Bool(String),
    Num(String, bool),
    Str(String),
    Obj(Arc<SObj>),
    Arr(Arc<Vec<S>>),
    Fn(Arc<Function>, Scope),
    /// A generator function called and not yet run: `yield*` runs it.
    Effect(Arc<Function>, Scope, Vec<S>),
}

struct SObj {
    class: Option<Sym>,
    fields: Vec<(Sym, S)>,
}

impl SObj {
    fn get(&self, key: Sym) -> Option<&S> {
        self.fields
            .iter()
            .find(|(name, _)| *name == key)
            .map(|(_, value)| value)
    }
}

/// The variables in scope: the ones bound while running, over the ones a function closed over.
#[derive(Clone, Default)]
struct Scope {
    local: Option<Arc<Local>>,
    base: Env,
}

struct Local {
    name: Sym,
    value: S,
    parent: Option<Arc<Local>>,
}

impl Scope {
    fn with(&self, name: Sym, value: S) -> Scope {
        Scope {
            local: Some(Arc::new(Local {
                name,
                value,
                parent: self.local.clone(),
            })),
            base: self.base.clone(),
        }
    }
    fn get(&self, name: Sym) -> Option<S> {
        let mut at = &self.local;
        while let Some(local) = at {
            if local.name == name {
                return Some(local.value.clone());
            }
            at = &local.parent;
        }
        self.base.get(name).map(|value| S::Val(value.clone()))
    }
}

/// Whether a value counts as true: known, or a term the solver decides.
enum Truth {
    Known(bool),
    Term(String),
}

enum Flow {
    Next,
    Break,
    Return(S),
}

/// One thing the solver is asked: can this rule be false here?
struct Query {
    check: usize,
    text: String,
}

/// The most ways through one command that are followed before giving up on its aggregate.
const PATHS: usize = 4_096;
/// The deepest calls go: code that calls itself for ever is not followed for ever.
const DEPTH: u32 = 200;

struct Run<'m> {
    model: &'m Model,
    program: &'m Program,
    /// Each choice made so far on this way through, and how many there were to choose from.
    decisions: Vec<(u32, u32)>,
    at: usize,
    declared: Vec<String>,
    path: Vec<String>,
    fresh: u32,
    depth: u32,
    /// The request contexts read on this way through: each is one value however often it is read.
    contexts: Vec<(Sym, S)>,
    /// What a proof of the aggregates' rules is given: none of it, for a rule of one step.
    given: Given,
    /// There is a pair of instances past the one in focus.
    more: bool,
}

/// What is taken as holding while the rules of every aggregate are proved together.
#[derive(Clone, Default)]
struct Given {
    /// Which aggregates a proof is being had of, by their place among the model's.
    provable: Vec<bool>,
    /// The rules taken as holding of any state, by their place among the model's checks.
    assumed: Vec<usize>,
    /// The relations taken as holding of any two instances, by their place among the model's.
    related: Vec<usize>,
    /// Which pair of instances a relation is asked of this time through. Each pair brings an
    /// instance of its own to choose, so all of them at once would be more ways than are followed.
    focus: usize,
}

/// The place of a relation among what the solver is asked.
fn relation_of(at: usize) -> usize {
    usize::MAX / 2 + at
}

fn text(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

/// A number as the solver reads it, and whether it is whole.
fn number(value: f64) -> Option<(String, bool)> {
    if !value.is_finite() {
        return None;
    }
    let whole = value.fract() == 0.0 && value.abs() < 9e15;
    let written = if whole {
        format!("{}", value.abs() as i64)
    } else {
        format!("{}", value.abs())
    };
    Some((
        if value < 0.0 {
            format!("(- {written})")
        } else {
            written
        },
        whole,
    ))
}

fn real(term: &str, whole: bool) -> String {
    if whole {
        format!("(to_real {term})")
    } else {
        term.to_string()
    }
}

impl<'m> Run<'m> {
    fn choose(&mut self, of: u32) -> u32 {
        if self.at == self.decisions.len() {
            self.decisions.push((0, of));
        }
        self.at += 1;
        self.decisions[self.at - 1].0
    }

    /// Go one way or the other on something the solver decides: both are followed in turn.
    fn branch(&mut self, term: String) -> bool {
        let taken = self.choose(2) == 0;
        self.path.push(if taken { term } else { format!("(not {term})") });
        taken
    }

    fn name(&mut self, hint: &str) -> String {
        self.fresh += 1;
        format!("{hint}!{}", self.fresh)
    }

    /// A name for any value of a type. A union is one of its members, each in turn.
    /// `checked` says the value was held against its schema, so what the schema says of a
    /// number is known of it: a state is what `evolve` gave, which nothing held against one.
    fn any(&mut self, ty: &Type, hint: &str, checked: bool) -> P<S> {
        Ok(match ty {
            Type::String => {
                let name = self.name(hint);
                self.declared.push(format!("(declare-const {name} String)"));
                S::Str(name)
            }
            Type::Bool => {
                let name = self.name(hint);
                self.declared.push(format!("(declare-const {name} Bool)"));
                S::Bool(name)
            }
            Type::Null => S::Val(Value::Null),
            Type::Undef => S::Val(Value::Undef),
            Type::Lit { value } => S::Val(match value {
                serde_json::Value::String(text) => Value::str(text),
                serde_json::Value::Number(number) => Value::Num(number.as_f64().ok_or(No::Unproved)?),
                serde_json::Value::Bool(value) => Value::Bool(*value),
                serde_json::Value::Null => Value::Null,
                _ => return Err(No::Unproved),
            }),
            Type::Num {
                int,
                min,
                max,
                xmin,
                xmax,
            } => {
                let name = self.name(hint);
                let whole = *int && checked;
                self.declared.push(format!(
                    "(declare-const {name} {})",
                    if whole { "Int" } else { "Real" }
                ));
                if checked {
                    for (bound, operator) in [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")] {
                        if let Some((written, _)) = bound.and_then(number) {
                            self.path.push(format!("({operator} {name} {written})"));
                        }
                    }
                }
                S::Num(name, whole)
            }
            Type::Struct { fields } => {
                let mut made = Vec::with_capacity(fields.len());
                for (key, inner) in fields {
                    let value = self.any(inner, &format!("{hint}.{key}"), checked)?;
                    made.push((self.program.names.met(key), value));
                }
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: made,
                }))
            }
            Type::Union { of } => {
                if of.is_empty() {
                    return Err(No::Unproved);
                }
                let picked = self.choose(of.len() as u32) as usize;
                self.any(&of[picked], hint, checked)?
            }
            Type::Any => return Err(No::Unproved),
        })
    }

    /// The value whole, where nothing in it is a name for one.
    fn whole(&self, value: &S) -> Option<Value> {
        match value {
            S::Val(value) => Some(value.clone()),
            S::Obj(obj) => {
                let mut fields = Vec::with_capacity(obj.fields.len());
                for (key, inner) in &obj.fields {
                    fields.push((*key, self.whole(inner)?));
                }
                fields.sort_by_key(|(name, _)| *name);
                Some(Value::Obj(Arc::new(Obj {
                    class: obj.class,
                    fields,
                })))
            }
            S::Arr(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items.iter() {
                    out.push(self.whole(item)?);
                }
                Some(Value::Arr(Arc::new(out)))
            }
            _ => None,
        }
    }

    fn truth(&self, value: &S) -> Truth {
        match value {
            S::Val(value) => Truth::Known(value.truthy()),
            S::Bool(term) => Truth::Term(term.clone()),
            S::Num(term, _) => Truth::Term(format!("(not (= {term} 0))")),
            S::Str(term) => Truth::Term(format!("(not (= {term} \"\"))")),
            S::Obj(_) | S::Arr(_) | S::Fn(..) | S::Effect(..) => Truth::Known(true),
        }
    }

    fn test(&mut self, value: &S) -> bool {
        match self.truth(value) {
            Truth::Known(known) => known,
            Truth::Term(term) => self.branch(term),
        }
    }

    fn numeric(&self, value: &S) -> Option<(String, bool)> {
        match value {
            S::Num(term, whole) => Some((term.clone(), *whole)),
            S::Val(Value::Num(value)) => number(*value),
            _ => None,
        }
    }

    /// Two numbers as terms of one kind.
    fn numbers(&self, left: &S, right: &S) -> P<(String, String, bool)> {
        let (a, whole_a) = self.numeric(left).ok_or(No::Unproved)?;
        let (b, whole_b) = self.numeric(right).ok_or(No::Unproved)?;
        Ok(if whole_a && whole_b {
            (a, b, true)
        } else {
            (real(&a, whole_a), real(&b, whole_b), false)
        })
    }

    /// `left === right`, where one of them is a name for a value.
    fn equal(&self, left: &S, right: &S) -> P<S> {
        Ok(match (left, right) {
            // Something made is never nothing, a text, a number or a truth. Whether it is another
            // thing made is whether they are one and the same, which is not followed.
            (
                S::Obj(_) | S::Arr(_) | S::Fn(..) | S::Effect(..),
                S::Val(Value::Null | Value::Undef | Value::Bool(_) | Value::Num(_) | Value::Str(_))
                | S::Bool(_)
                | S::Num(..)
                | S::Str(_),
            )
            | (
                S::Val(Value::Null | Value::Undef | Value::Bool(_) | Value::Num(_) | Value::Str(_))
                | S::Bool(_)
                | S::Num(..)
                | S::Str(_),
                S::Obj(_) | S::Arr(_) | S::Fn(..) | S::Effect(..),
            ) => S::Val(Value::Bool(false)),
            (S::Obj(_) | S::Arr(_) | S::Fn(..) | S::Effect(..), _)
            | (_, S::Obj(_) | S::Arr(_) | S::Fn(..) | S::Effect(..)) => {
                return Err(No::Unproved);
            }
            (S::Num(..), S::Num(..))
            | (S::Num(..), S::Val(Value::Num(_)))
            | (S::Val(Value::Num(_)), S::Num(..)) => {
                let (a, b, _) = self.numbers(left, right)?;
                S::Bool(format!("(= {a} {b})"))
            }
            (S::Str(a), S::Str(b)) => S::Bool(format!("(= {a} {b})")),
            (S::Str(a), S::Val(Value::Str(b))) | (S::Val(Value::Str(b)), S::Str(a)) => {
                S::Bool(format!("(= {a} {})", text(b)))
            }
            (S::Bool(a), S::Bool(b)) => S::Bool(format!("(= {a} {b})")),
            (S::Bool(a), S::Val(Value::Bool(b))) | (S::Val(Value::Bool(b)), S::Bool(a)) => {
                S::Bool(if *b { a.clone() } else { format!("(not {a})") })
            }
            // A text is never a number, and neither is ever nothing: `===` asks for the same kind.
            _ => S::Val(Value::Bool(false)),
        })
    }

    fn binary(&mut self, operator: Binary, left: S, right: S) -> P<S> {
        if let (S::Val(a), S::Val(b)) = (&left, &right) {
            return Ok(S::Val(binary(operator, a, b)));
        }
        match operator {
            Binary::Eq => self.equal(&left, &right),
            Binary::Ne => Ok(match self.equal(&left, &right)? {
                S::Bool(term) => S::Bool(format!("(not {term})")),
                S::Val(Value::Bool(known)) => S::Val(Value::Bool(!known)),
                other => other,
            }),
            Binary::Lt | Binary::Le | Binary::Gt | Binary::Ge => {
                let (a, b, _) = self.numbers(&left, &right)?;
                let written = match operator {
                    Binary::Lt => "<",
                    Binary::Le => "<=",
                    Binary::Gt => ">",
                    _ => ">=",
                };
                Ok(S::Bool(format!("({written} {a} {b})")))
            }
            Binary::Add | Binary::Sub | Binary::Mul => {
                let (a, b, whole) = self.numbers(&left, &right)?;
                let written = match operator {
                    Binary::Add => "+",
                    Binary::Sub => "-",
                    _ => "*",
                };
                Ok(S::Num(format!("({written} {a} {b})"), whole))
            }
            // Dividing by nothing is a number to JavaScript and anything to the solver.
            Binary::Div | Binary::Rem => Err(No::Unproved),
        }
    }

    fn member(&self, object: &S, key: Sym) -> P<S> {
        match object {
            S::Obj(obj) => Ok(obj.get(key).cloned().unwrap_or(S::Val(Value::Undef))),
            S::Val(value) => self
                .program
                .eval(
                    &Expr::Member(Box::new(Expr::Lit(value.clone())), key),
                    &Env::default(),
                    &mut None,
                )
                .map(S::Val)
                .map_err(|_| No::Unproved),
            S::Arr(items) if self.program.names.text(key) == "length" => {
                Ok(S::Val(Value::Num(items.len() as f64)))
            }
            _ => Err(No::Unproved),
        }
    }

    fn bind(&mut self, pattern: &Pattern, value: S, scope: Scope) -> P<Scope> {
        match pattern {
            Pattern::Name(name) => Ok(scope.with(*name, value)),
            Pattern::Ignore => Ok(scope),
            Pattern::Object(fields, rest) => {
                if rest.is_some() {
                    return Err(No::Unproved);
                }
                let mut scope = scope;
                for (key, inner) in fields {
                    let Key::Named(key) = key else {
                        return Err(No::Unproved);
                    };
                    let field = self.member(&value, *key)?;
                    scope = self.bind(inner, field, scope)?;
                }
                Ok(scope)
            }
            Pattern::Array(patterns, rest) => {
                if rest.is_some() {
                    return Err(No::Unproved);
                }
                let items: Vec<S> = match &value {
                    S::Arr(items) => items.to_vec(),
                    S::Val(Value::Arr(items)) => items.iter().cloned().map(S::Val).collect(),
                    _ => return Err(No::Unproved),
                };
                let mut scope = scope;
                for (at, inner) in patterns.iter().enumerate() {
                    scope = self.bind(
                        inner,
                        items.get(at).cloned().unwrap_or(S::Val(Value::Undef)),
                        scope,
                    )?;
                }
                Ok(scope)
            }
        }
    }

    fn apply(&mut self, function: &Function, scope: &Scope, args: Vec<S>) -> P<S> {
        if self.depth >= DEPTH {
            return Err(No::Unproved);
        }
        self.depth += 1;
        let mut scope = scope.clone();
        let mut args = args.into_iter();
        for pattern in &function.params {
            scope = self.bind(pattern, args.next().unwrap_or(S::Val(Value::Undef)), scope)?;
        }
        let made = match &function.body {
            Body::Expr(expr) => self.expr(expr, &scope),
            Body::Block(statements) => self.block(statements, &mut scope).map(|flow| match flow {
                Flow::Return(value) => value,
                _ => S::Val(Value::Undef),
            }),
        };
        self.depth -= 1;
        made
    }

    /// `new Class(fields)`: the fields, with the tag its class gives it.
    fn construct(&self, class: Sym, given: Option<S>) -> P<S> {
        let Value::Obj(base) = self.program.make(class, None) else {
            return Err(No::Unproved);
        };
        match given {
            None => Ok(S::Val(Value::Obj(base))),
            Some(S::Val(value)) => Ok(S::Val(self.program.make(class, Some(&value)))),
            Some(S::Obj(obj)) => {
                let mut fields: Vec<(Sym, S)> = obj
                    .fields
                    .iter()
                    .filter(|(key, _)| *key != self.program.tag)
                    .cloned()
                    .collect();
                fields.extend(
                    base.fields
                        .iter()
                        .map(|(key, value)| (*key, S::Val(value.clone()))),
                );
                Ok(S::Obj(Arc::new(SObj {
                    class: Some(class),
                    fields,
                })))
            }
            Some(_) => Err(No::Unproved),
        }
    }

    fn call(&mut self, callee: &S, args: Vec<S>, line: u32) -> P<S> {
        match callee {
            // A generator function called is an effect: nothing of it runs until it is yielded.
            S::Fn(function, scope) if function.generator => {
                Ok(S::Effect(function.clone(), scope.clone(), args))
            }
            S::Fn(function, scope) => self.apply(&function.clone(), &scope.clone(), args),
            S::Val(value) => {
                // Called on values known whole, it does what it does when the model runs.
                let whole: Option<Vec<Value>> = args.iter().map(|arg| self.whole(arg)).collect();
                if let Some(whole) = whole {
                    return self
                        .program
                        .call(value, whole, line, &mut None)
                        .map(S::Val)
                        .map_err(|_| No::Unproved);
                }
                match value {
                    Value::Fn(closure) => {
                        let scope = Scope {
                            local: None,
                            base: closure.env.clone(),
                        };
                        if closure.function.generator {
                            return Ok(S::Effect(closure.function.clone(), scope, args));
                        }
                        self.apply(&closure.function, &scope, args)
                    }
                    Value::Lib(inner) => match &**inner {
                        Lib::Method(Value::Lib(of), name) if self.program.names.text(*name) == "make" => {
                            match &**of {
                                Lib::Class(class) => self.construct(*class, args.into_iter().next()),
                                _ => Err(No::Unproved),
                            }
                        }
                        // `slot.record(event)` in a decision: the event, with the instance it is recorded on.
                        Lib::Slot(slot) => Ok(S::Arr(Arc::new(vec![
                            S::Val(Value::Num(*slot as f64)),
                            args.into_iter().next().unwrap_or(S::Val(Value::Undef)),
                        ]))),
                        _ => Err(No::Unproved),
                    },
                    _ => Err(No::Unproved),
                }
            }
            _ => Err(No::Unproved),
        }
    }

    /// Run an effect: what `yield*` gives. A rejection yielded, or an effect that fails,
    /// ends the handler with nothing recorded.
    fn perform(&mut self, effect: S) -> P<S> {
        let program = self.program;
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        match effect {
            S::Effect(function, scope, args) => self.apply(&function, &scope, args),
            S::Obj(obj) if rejects(obj.class) => Err(No::Rejected),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => Err(No::Rejected),
            S::Val(Value::Lib(inner)) => match &*inner {
                // Who is calling: any value its schema allows, and the same one each time it is read.
                Lib::Class(class) if program.kind(*class) == Kind::Context => {
                    if let Some((_, read)) = self.contexts.iter().find(|(of, _)| of == class) {
                        return Ok(read.clone());
                    }
                    let model = self.model;
                    let ty = model
                        .context_types
                        .iter()
                        .find(|(of, _)| of == class)
                        .map(|(_, ty)| ty)
                        .ok_or(No::Unproved)?;
                    let read = self.any(ty, "context", true)?;
                    self.contexts.push((*class, read.clone()));
                    Ok(read)
                }
                Lib::Effect(Effect::Succeed(value)) => Ok(S::Val(value.clone())),
                Lib::Effect(Effect::Fail(_)) => Err(No::Rejected),
                Lib::Effect(Effect::Gen { closure, args }) => {
                    let scope = Scope {
                        local: None,
                        base: closure.env.clone(),
                    };
                    self.apply(
                        &closure.function,
                        &scope,
                        args.iter().cloned().map(S::Val).collect(),
                    )
                }
                _ => Err(No::Unproved),
            },
            _ => Err(No::Unproved),
        }
    }

    fn block(&mut self, statements: &[Stmt], scope: &mut Scope) -> P<Flow> {
        for statement in statements {
            match statement {
                Stmt::Let(pattern, expr) => {
                    let value = self.expr(expr, scope)?;
                    *scope = self.bind(pattern, value, scope.clone())?;
                }
                Stmt::Expr(expr) => {
                    self.expr(expr, scope)?;
                }
                Stmt::Return(expr) => {
                    return Ok(Flow::Return(match expr {
                        Some(expr) => self.expr(expr, scope)?,
                        None => S::Val(Value::Undef),
                    }))
                }
                Stmt::If(test, then, otherwise) => {
                    let tested = self.expr(test, scope)?;
                    let taken = if self.test(&tested) { then } else { otherwise };
                    match self.block(taken, &mut scope.clone())? {
                        Flow::Next => {}
                        flow => return Ok(flow),
                    }
                }
                Stmt::Switch(on, cases) => {
                    let on = self.expr(on, scope)?;
                    let mut from = None;
                    for (at, (test, _)) in cases.iter().enumerate() {
                        let Some(test) = test else { continue };
                        let tested = self.expr(test, scope)?;
                        let same = self.binary(Binary::Eq, on.clone(), tested)?;
                        if self.test(&same) {
                            from = Some(at);
                            break;
                        }
                    }
                    let from = from.or_else(|| cases.iter().position(|(test, _)| test.is_none()));
                    if let Some(from) = from {
                        let mut inner = scope.clone();
                        for (_, body) in &cases[from..] {
                            match self.block(body, &mut inner)? {
                                Flow::Next => {}
                                Flow::Break => break,
                                flow => return Ok(flow),
                            }
                        }
                    }
                }
                Stmt::Break => return Ok(Flow::Break),
            }
        }
        Ok(Flow::Next)
    }

    fn expr(&mut self, expr: &Expr, scope: &Scope) -> P<S> {
        match expr {
            Expr::Lit(value) => Ok(S::Val(value.clone())),
            Expr::Var(name, _) => match scope.get(*name) {
                Some(value) => Ok(value),
                None => self
                    .program
                    .global(*name)
                    .map(|value| S::Val(value.clone()))
                    .ok_or(No::Unproved),
            },
            Expr::Function(function) => Ok(S::Fn(function.clone(), scope.clone())),
            Expr::Member(object, key) => {
                let object = self.expr(object, scope)?;
                self.member(&object, *key)
            }
            Expr::Object(fields) => {
                let mut out: Vec<(Sym, S)> = Vec::with_capacity(fields.len());
                let set = |out: &mut Vec<(Sym, S)>, key: Sym, value: S| match out
                    .iter_mut()
                    .find(|(name, _)| *name == key)
                {
                    Some(slot) => slot.1 = value,
                    None => out.push((key, value)),
                };
                for field in fields {
                    match field {
                        Field::One(key, expr) => {
                            let value = self.expr(expr, scope)?;
                            set(&mut out, *key, value);
                        }
                        Field::Spread(expr) => match self.expr(expr, scope)? {
                            S::Obj(obj) => {
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, value.clone());
                                }
                            }
                            S::Val(Value::Obj(obj)) => {
                                for (key, value) in &obj.fields {
                                    set(&mut out, *key, S::Val(value.clone()));
                                }
                            }
                            S::Val(Value::Undef | Value::Null) => {}
                            _ => return Err(No::Unproved),
                        },
                        Field::Computed(..) => return Err(No::Unproved),
                    }
                }
                let made = S::Obj(Arc::new(SObj {
                    class: None,
                    fields: out,
                }));
                Ok(self.whole(&made).map(S::Val).unwrap_or(made))
            }
            Expr::Array(items) => {
                let mut out = Vec::with_capacity(items.len());
                for item in items {
                    match item {
                        Item::One(expr) => out.push(self.expr(expr, scope)?),
                        Item::Spread(expr) => match self.expr(expr, scope)? {
                            S::Arr(items) => out.extend(items.iter().cloned()),
                            S::Val(Value::Arr(items)) => out.extend(items.iter().cloned().map(S::Val)),
                            _ => return Err(No::Unproved),
                        },
                    }
                }
                let made = S::Arr(Arc::new(out));
                Ok(self.whole(&made).map(S::Val).unwrap_or(made))
            }
            Expr::Call(callee, args, line) => {
                let callee = self.expr(callee, scope)?;
                let mut values = Vec::with_capacity(args.len());
                for arg in args {
                    values.push(self.expr(arg, scope)?);
                }
                self.call(&callee, values, *line)
            }
            Expr::New(class, args) => {
                let given = match args.first() {
                    Some(arg) => Some(self.expr(arg, scope)?),
                    None => None,
                };
                self.construct(*class, given)
            }
            Expr::Cond(test, then, otherwise) => {
                let tested = self.expr(test, scope)?;
                if self.test(&tested) {
                    self.expr(then, scope)
                } else {
                    self.expr(otherwise, scope)
                }
            }
            Expr::And(left, right) => {
                let left = self.expr(left, scope)?;
                if self.test(&left) {
                    self.expr(right, scope)
                } else {
                    // What is false of a truth is `false`: of anything else, the path says which.
                    Ok(match left {
                        S::Bool(_) => S::Val(Value::Bool(false)),
                        other => other,
                    })
                }
            }
            Expr::Or(left, right) => {
                let left = self.expr(left, scope)?;
                if self.test(&left) {
                    Ok(match left {
                        S::Bool(_) => S::Val(Value::Bool(true)),
                        other => other,
                    })
                } else {
                    self.expr(right, scope)
                }
            }
            Expr::Coalesce(left, right) => match self.expr(left, scope)? {
                S::Val(Value::Undef | Value::Null) => self.expr(right, scope),
                value => Ok(value),
            },
            Expr::Not(inner) => {
                let inner = self.expr(inner, scope)?;
                Ok(match self.truth(&inner) {
                    Truth::Known(known) => S::Val(Value::Bool(!known)),
                    Truth::Term(term) => S::Bool(format!("(not {term})")),
                })
            }
            Expr::Neg(inner) => match self.expr(inner, scope)? {
                S::Val(Value::Num(value)) => Ok(S::Val(Value::Num(-value))),
                S::Num(term, whole) => Ok(S::Num(format!("(- {term})"), whole)),
                _ => Err(No::Unproved),
            },
            Expr::Binary(operator, left, right) => {
                let left = self.expr(left, scope)?;
                let right = self.expr(right, scope)?;
                self.binary(*operator, left, right)
            }
            Expr::Index(..) | Expr::Template(..) => {
                // Run as the model runs it, where nothing in it is a name for a value.
                let _ = scope;
                Err(No::Unproved)
            }
            Expr::Yield(inner) => {
                let effect = self.expr(inner, scope)?;
                self.perform(effect)
            }
            Expr::Unread(..) => Err(No::Unproved),
        }
    }

    /// What the solver is asked, for a rule that came to this on the way taken so far.
    fn ask(&self, check: usize, held: Truth, queries: &mut Vec<Query>) {
        // Past the first pair in focus, only relations are asked: the rest was, the first time.
        if self.given.focus > 0
            && !(usize::MAX / 2..usize::MAX / 2 + self.model.relations.len()).contains(&check)
        {
            return;
        }
        let goal = match held {
            Truth::Known(true) => return,
            // It is false here: proved only where nothing gets here.
            Truth::Known(false) => "false".to_string(),
            Truth::Term(term) => term,
        };
        let mut text = String::new();
        for line in &self.declared {
            text.push_str(line);
            text.push('\n');
        }
        for assumed in &self.path {
            text.push_str(&format!("(assert {assumed})\n"));
        }
        text.push_str(&format!("(assert (not {goal}))\n"));
        queries.push(Query { check, text });
    }

    /// Whether a value is one a type allows: what the solver must agree to for it to be, or
    /// `None` where it is not, whatever the solver says.
    fn fits(&self, value: &S, ty: &Type) -> P<Option<Vec<String>>> {
        let no = Ok(None);
        let yes = Ok(Some(Vec::new()));
        match ty {
            Type::Any => Err(No::Unproved),
            Type::String => match value {
                S::Str(_) | S::Val(Value::Str(_)) => yes,
                _ => no,
            },
            Type::Bool => match value {
                S::Bool(_) | S::Val(Value::Bool(_)) => yes,
                _ => no,
            },
            Type::Null => match value {
                S::Val(Value::Null) => yes,
                _ => no,
            },
            Type::Undef => match value {
                S::Val(Value::Undef) => yes,
                _ => no,
            },
            Type::Lit { value: wanted } => match (value, wanted) {
                (S::Val(Value::Str(held)), serde_json::Value::String(wanted)) => {
                    if **held == **wanted {
                        yes
                    } else {
                        no
                    }
                }
                (S::Val(Value::Num(held)), serde_json::Value::Number(wanted)) => {
                    if Some(*held) == wanted.as_f64() {
                        yes
                    } else {
                        no
                    }
                }
                (S::Val(Value::Bool(held)), serde_json::Value::Bool(wanted)) => {
                    if held == wanted {
                        yes
                    } else {
                        no
                    }
                }
                (S::Val(Value::Null), serde_json::Value::Null) => yes,
                (S::Str(term), serde_json::Value::String(wanted)) => {
                    Ok(Some(vec![format!("(= {term} {})", text(wanted))]))
                }
                (S::Bool(term), serde_json::Value::Bool(wanted)) => Ok(Some(vec![if *wanted {
                    term.clone()
                } else {
                    format!("(not {term})")
                }])),
                (S::Num(..), serde_json::Value::Number(wanted)) => {
                    let wanted = S::Val(Value::Num(wanted.as_f64().ok_or(No::Unproved)?));
                    let (a, b, _) = self.numbers(value, &wanted)?;
                    Ok(Some(vec![format!("(= {a} {b})")]))
                }
                _ => no,
            },
            Type::Num {
                int,
                min,
                max,
                xmin,
                xmax,
            } => {
                let Some((term, whole)) = self.numeric(value) else {
                    return match value {
                        // A number that is no number to the solver: not one to say anything of.
                        S::Val(Value::Num(_)) => Err(No::Unproved),
                        _ => no,
                    };
                };
                let mut goals = Vec::new();
                if *int && !whole {
                    goals.push(format!("(is_int {term})"));
                }
                for (bound, operator) in [(min, ">="), (max, "<="), (xmin, ">"), (xmax, "<")] {
                    if let Some(bound) = bound {
                        let (a, b, _) = self.numbers(value, &S::Val(Value::Num(*bound)))?;
                        goals.push(format!("({operator} {a} {b})"));
                    }
                }
                Ok(Some(goals))
            }
            Type::Struct { fields } => {
                if !matches!(value, S::Obj(_) | S::Val(Value::Obj(_))) {
                    return no;
                }
                let mut goals = Vec::new();
                for (key, inner) in fields {
                    let field = self.member(value, self.program.names.met(key))?;
                    match self.fits(&field, inner)? {
                        Some(more) => goals.extend(more),
                        None => return no,
                    }
                }
                Ok(Some(goals))
            }
            Type::Union { of } => {
                let mut ways: Vec<Vec<String>> = Vec::new();
                for inner in of {
                    match self.fits(value, inner)? {
                        // It is one of these whatever the solver says.
                        Some(goals) if goals.is_empty() => return yes,
                        Some(goals) => ways.push(goals),
                        None => {}
                    }
                }
                match ways.len() {
                    0 => no,
                    1 => Ok(Some(ways.remove(0))),
                    _ => Ok(Some(vec![format!(
                        "(or {})",
                        ways.iter()
                            .map(|goals| format!("(and {})", goals.join(" ")))
                            .collect::<Vec<_>>()
                            .join(" ")
                    )])),
                }
            }
        }
    }

    /// One way through one command: what the solver is asked of each of the aggregate's rules.
    /// `assumed` are the rules taken as holding of the state the command finds.
    fn way(
        &mut self,
        aggregate: &Aggregate,
        command: &crate::model::Command,
        assumed: &[usize],
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let names = &program.names;
        let (Some(state_type), Some(input)) = (&aggregate.state, &command.input) else {
            return Err(No::Unproved);
        };
        // Any state its schema allows: that every command leaves one is asked below.
        let before = self.any(state_type, "state", true)?;
        for at in assumed {
            let check = &self.model.checks[*at];
            let held = self.call(&S::Val(check.rule.clone()), vec![before.clone()], 0)?;
            match self.truth(&held) {
                Truth::Known(true) => {}
                Truth::Known(false) => return Ok(()),
                Truth::Term(term) => self.path.push(term),
            }
        }
        let given = self.any(input, "command", true)?;
        let sent = self.construct(command.class, Some(given))?;
        let Some(decide) = aggregate.decide.get(command.tag) else {
            return Ok(());
        };
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: None,
                fields: vec![(names.met(key), S::Num(now.clone(), true))],
            }))
        };
        let decided = self.call(
            &S::Val(decide.clone()),
            vec![before.clone(), sent.clone(), clock("now")],
            0,
        )?;
        // A handler written as an effect is run: one that fails with a rejection records nothing.
        let decided = match decided {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let events: Vec<S> = match &decided {
            S::Arr(events) => events.to_vec(),
            S::Val(Value::Arr(events)) => events.iter().cloned().map(S::Val).collect(),
            // A rejection records nothing: the state stays as it was.
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(No::Unproved),
        };
        if events.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        for event in &events {
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or(No::Unproved)?,
                _ => return Err(No::Unproved),
            };
            if let Some(evolve) = aggregate.evolve.get(tag) {
                after = self.call(
                    &S::Val(evolve.clone()),
                    vec![after, event.clone(), clock("at")],
                    0,
                )?;
            }
        }
        // The state it leaves is one the schema allows: every proof here starts from one.
        let fitted = match self.fits(&after, state_type)? {
            Some(goals) if goals.is_empty() => Truth::Known(true),
            Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
            None => Truth::Known(false),
        };
        self.ask(schema_of(self.model, aggregate.name), fitted, queries);
        let asked: Vec<usize> = (0..self.model.checks.len())
            .filter(|at| {
                let check = &self.model.checks[*at];
                check.of == aggregate.name && (check.transition || assumed.contains(at))
            })
            .collect();
        for at in asked {
            let check = &self.model.checks[at];
            let given = if check.transition {
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (names.met("before"), before.clone()),
                        (names.met("after"), after.clone()),
                        (names.met("command"), sent.clone()),
                    ],
                }))
            } else {
                after.clone()
            };
            let held = self.call(&S::Val(check.rule.clone()), vec![given], 0)?;
            let held = self.truth(&held);
            self.ask(at, held, queries);
        }
        if self.given.related.iter().any(|at| {
            self.model.relations[*at]
                .over
                .iter()
                .any(|(_, of)| *of == aggregate.name)
        }) {
            let id = self.call(&S::Val(aggregate.key_of.clone()), vec![sent.clone()], 0)?;
            self.relate(&[(aggregate.name, id, before, after)], queries)?;
        }
        Ok(())
    }

    /// One instance as a relation is given it.
    fn instance(&self, id: &S, state: &S) -> S {
        S::Obj(Arc::new(SObj {
            class: None,
            fields: vec![
                (self.program.id, id.clone()),
                (self.program.names.met("state"), state.clone()),
            ],
        }))
    }

    /// Any other instance of an aggregate: one no step at hand records on. `None` where the
    /// aggregate's rules allow no such state on this way through.
    fn other(&mut self, aggregate: Sym, apart: &[S]) -> P<Option<S>> {
        let model = self.model;
        let place = model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .ok_or(No::Unproved)?;
        let defined = &model.aggregates[place];
        let trusted = self.given.provable.get(place).copied().unwrap_or(false);
        let state = self.any(defined.state.as_ref().ok_or(No::Unproved)?, "other", trusted)?;
        if trusted {
            for at in self.given.assumed.clone() {
                if model.checks[at].of != aggregate {
                    continue;
                }
                let held = self.call(&S::Val(model.checks[at].rule.clone()), vec![state.clone()], 0)?;
                match self.truth(&held) {
                    Truth::Known(true) => {}
                    Truth::Known(false) => return Ok(None),
                    Truth::Term(term) => self.path.push(term),
                }
            }
        }
        let id = self.name("other.id");
        self.declared.push(format!("(declare-const {id} String)"));
        // It is another instance: its id is none of theirs.
        for taken in apart {
            match taken {
                S::Str(term) => self.path.push(format!("(not (= {id} {term}))")),
                S::Val(Value::Str(known)) => self.path.push(format!("(not (= {id} {}))", text(known))),
                _ => return Err(No::Unproved),
            }
        }
        Ok(Some(self.instance(&S::Str(id), &state)))
    }

    /// Ask of each relation taken as holding whether it still holds once these instances are
    /// as a step left them: of each pair of them, and of each with any other instance.
    /// Each is an aggregate, an id, and the state before and after.
    fn relate(&mut self, written: &[(Sym, S, S, S)], queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        // Every relation taken as holding held, before the step, of each two of the
        // instances it wrote: what it left one may rest on what the other was.
        for assumed in self.given.related.clone() {
            let taken = &model.relations[assumed];
            let [(name_first, of_first), (name_second, of_second)] = taken.over.as_slice() else {
                continue;
            };
            for (left, one) in written.iter().enumerate() {
                for (right, two) in written.iter().enumerate() {
                    if left == right || one.0 != *of_first || two.0 != *of_second {
                        continue;
                    }
                    let before = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (*name_first, self.instance(&one.1, &one.2)),
                            (*name_second, self.instance(&two.1, &two.2)),
                        ],
                    }));
                    let held = self.call(&S::Val(taken.holds.clone()), vec![before], 0)?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        // No two instances are like this: there is nothing to ask of this way.
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
        }
        let mut pairs = 0usize;
        for at in self.given.related.clone() {
            let relation = &model.relations[at];
            let [(first, first_of), (second, second_of)] = relation.over.as_slice() else {
                return Err(No::Unproved);
            };
            let sides = |of: Sym| -> Vec<Option<usize>> {
                (0..written.len())
                    .filter(|at| written[*at].0 == of)
                    .map(Some)
                    .chain([None])
                    .collect()
            };
            for left in sides(*first_of) {
                for right in sides(*second_of) {
                    if (left.is_none() && right.is_none()) || (left.is_some() && left == right) {
                        continue;
                    }
                    pairs += 1;
                    if pairs - 1 != self.given.focus {
                        self.more |= pairs - 1 > self.given.focus;
                        continue;
                    }
                    // Before and after, for each side: one written, or any other, which no step changed.
                    let mut pair: Vec<(S, S)> = Vec::with_capacity(2);
                    for (side, of) in [(left, *first_of), (right, *second_of)] {
                        match side {
                            Some(at) => {
                                let (_, id, before, after) = &written[at];
                                pair.push((self.instance(id, before), self.instance(id, after)));
                            }
                            None => {
                                let apart: Vec<S> = written
                                    .iter()
                                    .filter(|one| one.0 == of)
                                    .map(|one| one.1.clone())
                                    .collect();
                                match self.other(of, &apart)? {
                                    Some(other) => pair.push((other.clone(), other)),
                                    None => break,
                                }
                            }
                        }
                    }
                    let [(before_first, after_first), (before_second, after_second)] = pair.as_slice() else {
                        continue;
                    };
                    // Every relation taken as holding held of the two before the step.
                    let mut reached = true;
                    for assumed in self.given.related.clone() {
                        let taken = &model.relations[assumed];
                        let [(name_first, of_first), (name_second, of_second)] = taken.over.as_slice() else {
                            continue;
                        };
                        if (of_first, of_second) != (first_of, second_of) {
                            continue;
                        }
                        let before = S::Obj(Arc::new(SObj {
                            class: None,
                            fields: vec![
                                (*name_first, before_first.clone()),
                                (*name_second, before_second.clone()),
                            ],
                        }));
                        let held = self.call(&S::Val(taken.holds.clone()), vec![before], 0)?;
                        match self.truth(&held) {
                            Truth::Known(true) => {}
                            Truth::Known(false) => {
                                reached = false;
                                break;
                            }
                            Truth::Term(term) => self.path.push(term),
                        }
                    }
                    if !reached {
                        continue;
                    }
                    let after = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![(*first, after_first.clone()), (*second, after_second.clone())],
                    }));
                    let held = self.call(&S::Val(relation.holds.clone()), vec![after], 0)?;
                    let held = self.truth(&held);
                    self.ask(relation_of(at), held, queries);
                }
            }
        }
        Ok(())
    }

    /// A relation holds of two instances that have recorded nothing. What is proved is that
    /// it holds of every two ids, each as it is or as it starts: one that has recorded
    /// nothing is at its start, so the first step either takes finds the relation holding.
    fn based(&mut self, at: usize, queries: &mut Vec<Query>) -> P<()> {
        let model = self.model;
        let relation = &model.relations[at];
        let [(first, first_of), (second, second_of)] = relation.over.as_slice() else {
            return Err(No::Unproved);
        };
        let mut sides: Vec<S> = Vec::with_capacity(2);
        let mut taken: Option<String> = None;
        for of in [*first_of, *second_of] {
            let defined = model
                .aggregates
                .iter()
                .find(|one| one.name == of)
                .ok_or(No::Unproved)?;
            let id = self.name("new.id");
            self.declared.push(format!("(declare-const {id} String)"));
            // Two names of one aggregate stand for two instances.
            if let (Some(other), true) = (&taken, first_of == second_of) {
                self.path.push(format!("(not (= {id} {other}))"));
            }
            taken = Some(id.clone());
            sides.push(self.instance(&S::Str(id), &S::Val(defined.initial.clone())));
        }
        let pair = S::Obj(Arc::new(SObj {
            class: None,
            fields: vec![(*first, sides[0].clone()), (*second, sides[1].clone())],
        }));
        let held = self.call(&S::Val(relation.holds.clone()), vec![pair], 0)?;
        let held = self.truth(&held);
        self.ask(relation_of(at), held, queries);
        Ok(())
    }
}

impl Run<'_> {
    /// One way through a decision: what the solver is asked of each rule it declares.
    fn decided(
        &mut self,
        decision: &crate::model::Decision,
        asked: &[usize],
        // As a writer: which aggregates a proof is being had of, and the rules taken of
        // the states it finds. What it leaves each of them is then asked about.
        writer: Option<(&[bool], &[usize])>,
        queries: &mut Vec<Query>,
    ) -> P<()> {
        let program = self.program;
        let model = self.model;
        let names = &program.names;
        let input = decision.command.input.as_ref().ok_or(No::Unproved)?;
        let given = self.any(input, "command", true)?;
        let sent = self.construct(decision.command.class, Some(given))?;
        let keys = self.call(&S::Val(decision.key_of.clone()), vec![sent.clone()], 0)?;
        let mut aggregates: Vec<&Aggregate> = Vec::new();
        let mut before: Vec<(Sym, S)> = Vec::new();
        let mut read: Vec<(Sym, S)> = Vec::new();
        for (slot, (name, aggregate)) in decision.reads.iter().enumerate() {
            let defined = model
                .aggregates
                .iter()
                .find(|one| one.name == *aggregate)
                .ok_or(No::Unproved)?;
            // Two names of one aggregate could be one instance: that is not followed.
            if aggregates.iter().any(|one| one.name == defined.name) {
                return Err(No::Unproved);
            }
            let place = model.aggregates.iter().position(|one| one.name == defined.name);
            let trusted = writer.is_some_and(|(provable, _)| place.is_some_and(|place| provable[place]));
            let state = self.any(defined.state.as_ref().ok_or(No::Unproved)?, "state", trusted)?;
            if let (true, Some((_, assumed))) = (trusted, writer) {
                for at in assumed.iter().filter(|at| model.checks[**at].of == defined.name) {
                    let held = self.call(&S::Val(model.checks[*at].rule.clone()), vec![state.clone()], 0)?;
                    match self.truth(&held) {
                        Truth::Known(true) => {}
                        Truth::Known(false) => return Ok(()),
                        Truth::Term(term) => self.path.push(term),
                    }
                }
            }
            let id = self.member(&keys, *name)?;
            read.push((
                *name,
                S::Obj(Arc::new(SObj {
                    class: None,
                    fields: vec![
                        (program.id, id),
                        (names.met("state"), state.clone()),
                        (
                            names.met("record"),
                            S::Val(Value::Lib(Arc::new(Lib::Slot(slot as u32)))),
                        ),
                    ],
                })),
            ));
            before.push((*name, state));
            aggregates.push(defined);
        }
        let now = self.name("now");
        self.declared.push(format!("(declare-const {now} Int)"));
        let clock = |key: &str| {
            S::Obj(Arc::new(SObj {
                class: None,
                fields: vec![(names.met(key), S::Num(now.clone(), true))],
            }))
        };
        let reads = S::Obj(Arc::new(SObj {
            class: None,
            fields: read,
        }));
        let made = self.call(
            &S::Val(decision.decide.clone()),
            vec![reads, sent.clone(), clock("now")],
            0,
        )?;
        let made = match made {
            effect @ (S::Effect(..) | S::Val(Value::Lib(_))) => match self.perform(effect) {
                Err(No::Rejected) => return Ok(()),
                made => made?,
            },
            value => value,
        };
        let rejects = |class: Option<Sym>| class.is_some_and(|class| program.kind(class) == Kind::Rejection);
        let recorded: Vec<S> = match &made {
            S::Arr(recorded) => recorded.to_vec(),
            S::Val(Value::Arr(recorded)) => recorded.iter().cloned().map(S::Val).collect(),
            S::Obj(obj) if rejects(obj.class) => return Ok(()),
            S::Val(Value::Obj(obj)) if rejects(obj.class) => return Ok(()),
            _ => return Err(No::Unproved),
        };
        if recorded.is_empty() {
            return Ok(());
        }
        let mut after = before.clone();
        let mut wrote = vec![false; before.len()];
        for one in &recorded {
            let pair: Vec<S> = match one {
                S::Arr(pair) => pair.to_vec(),
                S::Val(Value::Arr(pair)) => pair.iter().cloned().map(S::Val).collect(),
                _ => return Err(No::Unproved),
            };
            let (Some(S::Val(Value::Num(slot))), Some(event)) = (pair.first(), pair.get(1)) else {
                return Err(No::Unproved);
            };
            let slot = *slot as usize;
            if let Some(mark) = wrote.get_mut(slot) {
                *mark = true;
            }
            let defined = aggregates.get(slot).ok_or(No::Unproved)?;
            let tag = match self.member(event, program.tag)? {
                S::Val(Value::Str(tag)) => names.find(&tag).ok_or(No::Unproved)?,
                _ => return Err(No::Unproved),
            };
            if let Some(evolve) = defined.evolve.get(tag) {
                let held = after[slot].1.clone();
                after[slot].1 =
                    self.call(&S::Val(evolve.clone()), vec![held, event.clone(), clock("at")], 0)?;
            }
        }
        if let Some((provable, assumed)) = writer {
            for (slot, defined) in aggregates.iter().enumerate() {
                let place = model
                    .aggregates
                    .iter()
                    .position(|one| one.name == defined.name)
                    .ok_or(No::Unproved)?;
                if !provable[place] {
                    continue;
                }
                let state_type = defined.state.as_ref().ok_or(No::Unproved)?;
                let fitted = match self.fits(&after[slot].1, state_type)? {
                    Some(goals) if goals.is_empty() => Truth::Known(true),
                    Some(goals) => Truth::Term(format!("(and {})", goals.join(" "))),
                    None => Truth::Known(false),
                };
                self.ask(schema_of(model, defined.name), fitted, queries);
                for at in assumed.iter().filter(|at| model.checks[**at].of == defined.name) {
                    let held = self.call(
                        &S::Val(model.checks[*at].rule.clone()),
                        vec![after[slot].1.clone()],
                        0,
                    )?;
                    let held = self.truth(&held);
                    self.ask(*at, held, queries);
                }
                // What the aggregate says of each change holds of what a decision records on it.
                if !wrote[slot] {
                    continue;
                }
                for (at, check) in model.checks.iter().enumerate() {
                    if check.of != defined.name || !check.transition {
                        continue;
                    }
                    let given = S::Obj(Arc::new(SObj {
                        class: None,
                        fields: vec![
                            (names.met("before"), before[slot].1.clone()),
                            (names.met("after"), after[slot].1.clone()),
                            (names.met("command"), sent.clone()),
                        ],
                    }));
                    let held = self.call(&S::Val(check.rule.clone()), vec![given], 0)?;
                    let held = self.truth(&held);
                    self.ask(at, held, queries);
                }
            }
        }
        if writer.is_some() && !self.given.related.is_empty() {
            let mut written = Vec::new();
            for (slot, defined) in aggregates.iter().enumerate() {
                if wrote[slot] {
                    let id = self.member(&keys, decision.reads[slot].0)?;
                    written.push((defined.name, id, before[slot].1.clone(), after[slot].1.clone()));
                }
            }
            self.relate(&written, queries)?;
        }
        let record = |fields: &[(Sym, S)]| {
            S::Obj(Arc::new(SObj {
                class: None,
                fields: fields.to_vec(),
            }))
        };
        for at in asked {
            let given = S::Obj(Arc::new(SObj {
                class: None,
                fields: vec![
                    (names.met("before"), record(&before)),
                    (names.met("after"), record(&after)),
                    (names.met("command"), sent.clone()),
                ],
            }));
            let held = self.call(&S::Val(model.checks[*at].rule.clone()), vec![given], 0)?;
            let held = self.truth(&held);
            self.ask(*at, held, queries);
        }
        Ok(())
    }
}

/// Every way through something, each in turn: what the solver is asked on all of them.
fn ways(
    model: &Model,
    given: &Given,
    queries: &mut Vec<Query>,
    mut way: impl FnMut(&mut Run, &mut Vec<Query>) -> P<()>,
) -> P<()> {
    // Once for each pair of instances a relation is asked of: the first time asks the rest too.
    let mut focus = 0;
    loop {
        let given = Given {
            focus,
            ..given.clone()
        };
        if !every(model, &given, queries, &mut way)? {
            return Ok(());
        }
        focus += 1;
    }
}

/// Every way through something with one pair in focus: whether there is a pair past it.
fn every(
    model: &Model,
    given: &Given,
    queries: &mut Vec<Query>,
    way: &mut impl FnMut(&mut Run, &mut Vec<Query>) -> P<()>,
) -> P<bool> {
    let mut run = Run {
        model,
        program: &model.program,
        decisions: Vec::new(),
        at: 0,
        declared: Vec::new(),
        path: Vec::new(),
        fresh: 0,
        depth: 0,
        contexts: Vec::new(),
        given: given.clone(),
        more: false,
    };
    let mut taken = 0usize;
    loop {
        run.at = 0;
        run.declared.clear();
        run.path.clear();
        run.fresh = 0;
        run.depth = 0;
        run.contexts.clear();
        way(&mut run, queries)?;
        taken += 1;
        // The next way: the last choice with another to make takes it.
        while run.decisions.last().is_some_and(|(taken, of)| taken + 1 == *of) {
            run.decisions.pop();
        }
        match run.decisions.last_mut() {
            Some(last) => last.0 += 1,
            None => return Ok(run.more),
        }
        if taken >= PATHS {
            return Err(No::Unproved);
        }
    }
}

/// Every way through every command of an aggregate: what the solver is asked.
fn questions(model: &Model, aggregate: &Aggregate, given: &Given, assumed: &[usize]) -> P<Vec<Query>> {
    let mut queries = Vec::new();
    for command in &aggregate.commands {
        ways(model, given, &mut queries, |run, queries| {
            run.way(aggregate, command, assumed, queries)
        })?;
    }
    Ok(queries)
}

/// What a decision declares of each change it makes, proved: each by its place among the model's.
/// A decision's rule speaks of one step, so nothing is taken of the states it finds but
/// what their kind is: no rule of theirs, and nothing a schema says of a number.
fn proved_by(model: &Model, decision: &crate::model::Decision, solver: &str) -> P<Vec<usize>> {
    let asked: Vec<usize> = (0..model.checks.len())
        .filter(|at| model.checks[*at].of == decision.name)
        .collect();
    if asked.is_empty() {
        return Ok(asked);
    }
    let mut queries = Vec::new();
    ways(model, &Given::default(), &mut queries, |run, queries| {
        run.decided(decision, &asked, None, queries)
    })?;
    let answered = answers(solver, &queries).ok_or(No::Unproved)?;
    Ok(asked
        .into_iter()
        .filter(|at| {
            queries
                .iter()
                .zip(&answered)
                .all(|(query, no)| query.check != *at || *no)
        })
        .collect())
}

/// Ask the solver every question at once: which could be answered no, in order.
fn answers(solver: &str, queries: &[Query]) -> Option<Vec<bool>> {
    if queries.is_empty() {
        return Some(Vec::new());
    }
    let mut script = String::from("(set-option :timeout 5000)\n");
    for query in queries {
        script.push_str("(push)\n");
        script.push_str(&query.text);
        script.push_str("(check-sat)\n(pop)\n");
    }
    let mut child = Process::new(solver)
        .arg("-in")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    // Written from another thread: the solver answers as it reads, and a pipe holds only so much.
    let writer = std::thread::spawn(move || stdin.write_all(script.as_bytes()));
    let output = child.wait_with_output().ok()?;
    writer.join().ok()?.ok()?;
    let lines: Vec<&str> = std::str::from_utf8(&output.stdout).ok()?.lines().collect();
    // One answer for each question, or the solver said something this does not read.
    if lines.len() != queries.len() {
        return None;
    }
    Some(lines.iter().map(|line| line.trim() == "unsat").collect())
}

/// For whoever is finding out why a rule is not proved: said only where asked for.
fn note(what: &str) {
    if std::env::var_os("FORMAL_EFFECT_PROOFS").is_some() {
        eprintln!("; {what}");
    }
}

/// The place of the question every proof of an aggregate rests on: that whatever records
/// on it leaves a state its schema allows.
fn schema_of(model: &Model, aggregate: Sym) -> usize {
    usize::MAX
        - model
            .aggregates
            .iter()
            .position(|one| one.name == aggregate)
            .unwrap_or(0)
}

/// The rules aggregates declare of their states and their changes that are proved, each by
/// its place among the model's.
///
/// The rules taken as holding of any state are the ones that hold of where an instance
/// starts, less each one some writer is not shown to keep. A writer is one of the
/// aggregate's own commands, or a decision that records on it. A rule is assumed only
/// while every rule assumed with it is kept, so what is left proves itself. An aggregate
/// a writer cannot be run for, or is not shown to leave in a state its schema allows, has
/// nothing proved of it.
fn proved_of(model: &Model, solver: &str) -> (Vec<usize>, Vec<usize>) {
    let program = &model.program;
    let blank = Run {
        model,
        program,
        decisions: Vec::new(),
        at: 0,
        declared: Vec::new(),
        path: Vec::new(),
        fresh: 0,
        depth: 0,
        contexts: Vec::new(),
        given: Given::default(),
        more: false,
    };
    // Every instance starts in a state the schema allows, or no proof has a place to start.
    let mut provable: Vec<bool> = model
        .aggregates
        .iter()
        .map(|aggregate| {
            aggregate.closed
                && aggregate.state.as_ref().is_some_and(|state| {
                    matches!(blank.fits(&S::Val(aggregate.initial.clone()), state), Ok(Some(goals)) if goals.is_empty())
                })
        })
        .collect();
    let place = |name: Sym| model.aggregates.iter().position(|one| one.name == name);
    let mut assumed: Vec<usize> = (0..model.checks.len())
        .filter(|at| {
            let check = &model.checks[*at];
            let Some(aggregate) = place(check.of).filter(|at| provable[*at]) else { return false };
            !check.transition
                && matches!(
                    program.call(&check.rule, vec![model.aggregates[aggregate].initial.clone()], 0, &mut None),
                    Ok(held) if held.truthy()
                )
        })
        .collect();
    // A relation is over two instances, each of an aggregate a proof is being had of: a
    // writer that is not run could leave either anything.
    let mut related: Vec<usize> = (0..model.relations.len())
        .filter(|at| {
            let over = &model.relations[*at].over;
            over.len() == 2
                && over
                    .iter()
                    .all(|(_, of)| place(*of).is_some_and(|at| provable[at]))
        })
        .collect();
    loop {
        let mut queries = Vec::new();
        let mut changed = false;
        let given = Given {
            provable: provable.clone(),
            assumed: assumed.clone(),
            related: related.clone(),
            focus: 0,
        };
        for at in related.clone() {
            let mut more = Vec::new();
            match ways(model, &given, &mut more, |run, queries| run.based(at, queries)) {
                Ok(()) => queries.extend(more),
                Err(_) => {
                    note(&format!(
                        "{} is not run where an instance is new",
                        model.relations[at].name
                    ));
                    related.retain(|one| *one != at);
                    changed = true;
                }
            }
        }
        for (at, aggregate) in model.aggregates.iter().enumerate() {
            if !provable[at] {
                continue;
            }
            let mine: Vec<usize> = assumed
                .iter()
                .copied()
                .filter(|rule| model.checks[*rule].of == aggregate.name)
                .collect();
            match questions(model, aggregate, &given, &mine) {
                Ok(more) => queries.extend(more),
                Err(_) => {
                    note(&format!(
                        "a command of {} is not run",
                        model.program.names.text(aggregate.name)
                    ));
                    provable[at] = false;
                    changed = true;
                }
            }
        }
        for decision in &model.decisions {
            let reads: Vec<usize> = decision
                .reads
                .iter()
                .filter_map(|(_, aggregate)| place(*aggregate))
                .collect();
            if !reads.iter().any(|at| provable[*at]) {
                continue;
            }
            let mut more = Vec::new();
            let ran = ways(model, &given, &mut more, |run, queries| {
                run.decided(decision, &[], Some((&provable, &assumed)), queries)
            });
            match ran {
                Ok(()) => queries.extend(more),
                // A writer that is not run could leave anything.
                Err(_) => {
                    note(&format!("{} is not run", model.program.names.text(decision.name)));
                    for at in reads {
                        changed |= provable[at];
                        provable[at] = false;
                    }
                }
            }
        }
        if !changed {
            let Some(answered) = answers(solver, &queries) else {
                return (Vec::new(), Vec::new());
            };
            let kept = |at: usize| {
                queries
                    .iter()
                    .zip(&answered)
                    .all(|(query, no)| query.check != at || *no)
            };
            for (query, no) in queries.iter().zip(&answered) {
                if !*no {
                    note(&format!("not kept: {}\n{}", query.check, query.text));
                }
            }
            for (at, aggregate) in model.aggregates.iter().enumerate() {
                if provable[at] && !kept(schema_of(model, aggregate.name)) {
                    provable[at] = false;
                    changed = true;
                }
            }
            let before = assumed.len() + related.len();
            assumed.retain(|at| kept(*at));
            related.retain(|at| kept(relation_of(*at)));
            changed |= assumed.len() + related.len() != before;
            if !changed {
                let mut proved = assumed;
                proved.extend((0..model.checks.len()).filter(|at| {
                    let check = &model.checks[*at];
                    check.transition && place(check.of).is_some_and(|at| provable[at]) && kept(*at)
                }));
                return (proved, related);
            }
        }
        assumed.retain(|at| place(model.checks[*at].of).is_some_and(|at| provable[at]));
        related.retain(|at| {
            model.relations[*at]
                .over
                .iter()
                .all(|(_, of)| place(*of).is_some_and(|at| provable[at]))
        });
    }
}

/// Which of the model's aggregate and decision rules hold of every state and every command,
/// one for each of `model.checks` in order, and which of its relations hold of every two
/// instances, by their place among the model's. `solver` is the solver's program.
pub fn prove(model: &Model, solver: &str) -> (Vec<bool>, Vec<usize>) {
    let mut proved = vec![false; model.checks.len()];
    let (held, related) = proved_of(model, solver);
    for at in held {
        proved[at] = true;
    }
    for decision in &model.decisions {
        if let Ok(held) = proved_by(model, decision, solver) {
            for at in held {
                proved[at] = true;
            }
        }
    }
    (proved, related)
}
