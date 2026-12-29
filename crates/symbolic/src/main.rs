//! Checks a Domain model natively.
//!
//! It is given one request, as JSON on standard input, and prints one report,
//! as JSON. Nothing else passes between it and what started it.

mod engine;
mod eval;
mod feedback;
mod files;
mod ir;
#[cfg(feature = "linked")]
mod linked;
mod lists;
mod lower;
mod model;
mod native;
mod optic;
mod prelude;
mod prove;
mod reads;
mod regex;
mod scope;
mod support;

use ir::Sym;
use std::io::Read;

// A search makes and drops small values by the million, on every core at once.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    // Code is read and run by functions that call themselves, as deep as it is nested: on a
    // stack with room for code nested thousands deep.
    let ran = std::thread::Builder::new()
        .stack_size(1 << 30)
        .spawn(run)
        .expect("a thread to run on")
        .join();
    if ran.is_err() {
        std::process::exit(101);
    }
}

fn run() {
    // What it runs and what it refuses, for the tests and the docs: asked with no request.
    if std::env::args().any(|arg| arg == "--support") {
        println!("{}", support::json());
        return;
    }
    // The library as it is run: each module's source, for what holds it to `effect`.
    if std::env::args().any(|arg| arg == "--prelude") {
        let modules: serde_json::Map<String, serde_json::Value> = prelude::MODULES
            .iter()
            .map(|(module, source)| ((*module).to_string(), serde_json::Value::from(*source)))
            .collect();
        println!("{}", serde_json::Value::Object(modules));
        return;
    }
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        fail(&format!("the request could not be read: {error}"));
    }
    let request: model::Request = match serde_json::from_str(&input) {
        Ok(request) => request,
        Err(error) => fail(&format!("the request is not one this engine reads: {error}")),
    };
    if let Some(unknown) = request
        .passes
        .iter()
        .flatten()
        .chain(&request.alone)
        .find(|pass| !prove::PASSES.contains(&pass.as_str()))
    {
        fail(&format!(
            "no way of proving is named {unknown}: there is {}",
            prove::PASSES.join(", ")
        ));
    }
    let engine = match engine::named(request.engine.as_deref()) {
        Ok(engine) => engine,
        Err(error) => fail(&error),
    };
    let began = std::time::Instant::now();
    let said = std::env::var_os("SYMBOLIC_SCOPE").is_some();
    let lap = |what: &str| {
        if said {
            eprintln!("; {what} at {:?}", began.elapsed());
        }
    };
    let mut request = request;
    if request.derive
        && let Err(error) = scope::derive(&mut request)
    {
        fail(&error);
    }
    lap("values made");
    // What a search sends, for whoever would send the same to the real model.
    let tried = serde_json::json!({
        "commands": request
            .aggregates
            .iter()
            .flat_map(|aggregate| &aggregate.commands)
            // A decision's command is sent as any other is.
            .chain(request.decisions.iter().map(|decision| &decision.command))
            .filter(|command| command.caller)
            .map(|command| serde_json::json!({ "name": command.name, "fields": command.fields }))
            .collect::<Vec<_>>(),
        "contexts": request.contexts,
        // What each external system is taken to answer.
        "externals": request.externals,
    });
    let mut model = match model::Model::load(&request) {
        Ok(model) => model,
        Err(error) => fail(&error),
    };
    // The model's own rules come first in a report, in the order it declares them, then
    // its relations, then what each aggregate and decision declares.
    let before = model.rules.len() + model.eventually.len() + model.sometimes.len();
    let first = before + model.relations.len();
    let declared = model
        .checks
        .iter()
        .filter(|check| check.lifted.is_none() && !check.helper)
        .count();
    // Which views what comes first makes a difference to: a proof and a search both ask.
    // Whole numbers added in another order come to the same only while they are exact: which
    // rules rest on that is found where the rest of what is taken of them is.
    prove::LENIENT.store(!request.strict, std::sync::atomic::Ordering::Relaxed);
    model.unordered = prove::unordered(&model, &solver_of_request(&request));
    model.telling = prove::telling(&model, &solver_of_request(&request));
    // What a proof settles is settled for every model, not only the ones reached: it is
    // had first, so a search need only look for the rest.
    let mut proved = vec![false; first + declared];
    // What is proved only of whole numbers that are exact, where a step can take one past
    // the ones that are: see where it is searched for.
    let mut rounds = vec![false; first + declared];
    // What is proved of whole numbers that are exact, and only of them, where the request
    // did not ask for no such proof.
    let mut given = vec![false; first + declared];
    let mut solver_of = None;
    let mut assumed = Vec::new();
    let mut inferred = Vec::new();
    // The rules the proofs took of the state a command finds: those nobody declared among
    // them are the ones kept.
    let mut taken = Vec::new();
    // What each way of proving the request names proves by itself.
    let mut alone: Vec<(String, Vec<bool>)> = Vec::new();
    if request.proofs {
        // What the program is given goes with it, each part after a tab.
        let solver = solver_of_request(&request);
        if let Some(directory) = &request.cache {
            prove::remember(directory, &request.model);
        }
        prove::LENIENT.store(!request.strict, std::sync::atomic::Ordering::Relaxed);
        // Each rule proved, by its place in a report.
        let placed =
            |model: &model::Model, found: (Vec<bool>, Vec<usize>, Vec<usize>), into: &mut Vec<bool>| {
                let (checks, relations, whole) = found;
                for at in whole {
                    into[at] = true;
                }
                for at in relations {
                    into[before + at] = true;
                }
                for (at, held) in checks.into_iter().enumerate() {
                    if model.checks[at].helper || !held {
                        continue;
                    }
                    // A rule of the model proved of each instance is the model's rule, proved.
                    let place = match model.checks[at].lifted {
                        Some(of) => of,
                        None => first + at,
                    };
                    if let Some(slot) = into.get_mut(place) {
                        *slot = true;
                    }
                }
            };
        let found = prove::prove(&model, &solver, request.passes.as_deref());
        // What was had by any way at all, by its place among the checks.
        let had = found.0.clone();
        solver_of = Some(solver.clone());
        if request.strict || request.exact {
            assumed = prove::assumed(&model, &solver, &found.0, None);
        }
        taken = prove::taken();
        lap("proved what is declared");
        // Which rules nobody declared each proof needs: said with the rule, to declare.
        inferred = feedback::inferred(
            &mut model,
            &solver,
            request.passes.as_deref(),
            &found,
            request.leans.as_deref() == Some("proved"),
        );
        lap("found what the proofs lean on");
        placed(&model, found, &mut proved);
        // A rule left unproved only because a step can take a whole number past the ones
        // JavaScript holds exactly is one nothing but such a number breaks. Which those are
        // is what is proved with whole numbers taken as exact, and not without.
        if request.strict && prove::any_inexact() {
            prove::LENIENT.store(true, std::sync::atomic::Ordering::Relaxed);
            let found = prove::prove(&model, &solver, request.passes.as_deref());
            prove::LENIENT.store(false, std::sync::atomic::Ordering::Relaxed);
            placed(&model, found, &mut rounds);
            for (at, held) in proved.iter().enumerate() {
                rounds[at] &= !*held;
            }
            lap("proved again, of exact numbers");
        }
        // Where a step can take a whole number past the ones that are exact, which proofs
        // lean on none being taken there is what is not proved with that not taken for
        // granted. Each says so, and what of the model would show it.
        if !request.strict && !request.exact && prove::any_leaning() {
            let kept = prove::hold();
            prove::forget();
            prove::LENIENT.store(false, std::sync::atomic::Ordering::Relaxed);
            let (unordered, told) = (model.unordered.clone(), model.telling.clone());
            model.unordered = prove::unordered(&model, &solver);
            model.telling = prove::telling(&model, &solver);
            // Less is taken for granted here, so nothing is proved that was not before: what
            // was not is left untried, and so is what the solver gave up on.
            let untried = (0..model.checks.len())
                .filter(|at| !taken.contains(at) && !had.get(*at).copied().unwrap_or(false))
                .collect();
            let left = prove::without(untried);
            let found = prove::prove(&model, &solver, request.passes.as_deref());
            prove::without(left);
            let mut sure = vec![false; first + declared];
            assumed = prove::assumed(&model, &solver, &found.0, None);
            placed(&model, found, &mut sure);
            (model.unordered, model.telling) = (unordered, told);
            let loose = prove::loose();
            prove::LENIENT.store(true, std::sync::atomic::Ordering::Relaxed);
            prove::give_back(&kept);
            for (at, held) in proved.iter().enumerate() {
                given[at] = *held && !sure[at];
            }
            if given.iter().any(|held| *held) {
                assumed.extend(prove::assumed(&model, &solver, &[], Some(&loose)));
            }
            lap("proved again, of any numbers");
        }
        // Each of these ways by itself, of what was asked already where it was.
        for pass in &request.alone {
            let kept = prove::hold();
            prove::forget();
            let found = prove::prove(&model, &solver, Some(std::slice::from_ref(pass)));
            prove::give_back(&kept);
            let mut held = vec![false; first + declared];
            placed(&model, found, &mut held);
            alone.push((pass.clone(), held));
        }
    }
    if said {
        eprintln!(
            "; {} questions, {} of them asked of the solver",
            prove::ASKED.load(std::sync::atomic::Ordering::Relaxed),
            prove::SOLVED.load(std::sync::atomic::Ordering::Relaxed)
        );
    }
    lap("proved");
    let mut tried = tried;
    // Where the request names the values to try, those are the ones tried: only values
    // this made itself are added to.
    if let (Some(solver), true) = (&solver_of, request.derive) {
        let found = prove::tried_by_proofs(&model, solver);
        try_what_proofs_found(&mut model, &mut tried, found, &unread_checks(&request));
        lap("examples had");
    }
    // The states the proofs failed from: the search says whether each is reached.
    if let Some(solver) = &solver_of {
        model.watch = prove::watches(&model, solver);
    }
    // What only a number past the exact ones breaks is not looked for among small ones.
    let settled: Vec<bool> = proved
        .iter()
        .zip(&rounds)
        .map(|(held, round)| *held || *round)
        .collect();
    model.settled = settled.clone();
    let open: Vec<usize> = (0..settled.len()).filter(|at| !settled[*at]).collect();
    let mut report = match (model.open, &request.leads) {
        // Each rule still open is searched for by itself, with only what can come to what
        // it reads: rules that read the same are searched for together. First with only
        // what writes what a rule reads, which is where most breaks are and is far fewer
        // models; then, for what that left open, with everything that could come to it.
        (true, Some(leads)) if !open.is_empty() => {
            // With nothing left to look for nothing is sent: a report to fill in.
            model.settled = vec![true; settled.len()];
            let mut whole = engine.check(&model);
            (whole.millis, whole.states, whole.settled, whole.transitions) = (0, 0, 0, 0);
            let mut left = open.clone();
            // What each rule was searched for with, and whether that ended: where nothing more
            // could come to it, searching again would go through the same models.
            let mut had: Vec<(usize, Option<Vec<Sym>>, bool)> = Vec::new();
            for tight in [true, false] {
                let mut groups: Vec<(Option<Vec<Sym>>, Vec<usize>)> = Vec::new();
                let mut complete = true;
                for at in &left {
                    let reached = model.reaching(leads, &[*at], tight);
                    if let Some((_, _, ended)) = had.iter().find(|(of, with, _)| of == at && *with == reached)
                    {
                        complete &= *ended;
                        continue;
                    }
                    match groups.iter_mut().find(|(known, _)| *known == reached) {
                        Some((_, rules)) => rules.push(*at),
                        None => groups.push((reached, vec![*at])),
                    }
                }
                for (relevant, rules) in groups {
                    if std::env::var_os("SYMBOLIC_SCOPE").is_some() {
                        eprintln!(
                            "; rules {rules:?} are searched for with {:?}",
                            relevant.as_ref().map(|all| all
                                .iter()
                                .map(|one| model.program.names.text(*one))
                                .collect::<Vec<_>>())
                        );
                    }
                    model.relevant = relevant.clone();
                    model.settled = (0..settled.len()).map(|at| !rules.contains(&at)).collect();
                    let found = engine.check(&model);
                    had.extend(rules.iter().map(|at| (*at, relevant.clone(), found.complete)));
                    lap("searched");
                    for at in rules {
                        if let (Some(into), Some(from)) = (whole.rules.get_mut(at), found.rules.get(at))
                            && matches!(from.standing, "broken" | "reached")
                        {
                            into.standing = from.standing;
                            into.trace = from.trace.clone();
                            into.fault = from.fault.clone();
                            left.retain(|other| *other != at);
                        }
                    }
                    whole.millis += found.millis;
                    whole.states += found.states;
                    whole.settled += found.settled;
                    whole.transitions += found.transitions;
                    complete &= found.complete;
                    for text in found.unread {
                        if !whole.unread.contains(&text) {
                            whole.unread.push(text);
                        }
                    }
                    feedback::watched(&mut whole.watched, found.watched);
                }
                // What says every model was reached is the search that sends everything.
                whole.complete = complete;
                if left.is_empty() {
                    break;
                }
            }
            whole
        }
        _ => engine.check(&model),
    };
    // What the search saw of the states the proofs failed from, and whether it reached every
    // model there is: a state it did not meet is then one that is never reached.
    let watch = std::mem::take(&mut model.watch);
    let searched = model::Searched {
        states: report.states,
        complete: report.complete
            && model.depth == u32::MAX
            && request
                .engine
                .as_deref()
                .is_none_or(|engine| engine == "explicit"),
        depth: (model.depth != u32::MAX).then_some(model.depth),
    };
    let watched = std::mem::take(&mut report.watched);
    // A search that ran out of room before it ran out of models leaves the longer sequences
    // untried: some of those are walked. A rule one breaks is searched for again, with only
    // the commands it was broken by, for the shortest sequence of them that does.
    if model.open && !report.complete {
        let unsettled = |report: &model::Report| -> Vec<bool> {
            report
                .rules
                .iter()
                .map(|rule| !matches!(rule.standing, "checked" | "unreached"))
                .zip(settled.iter().chain(std::iter::repeat(&false)))
                .map(|(stands, settled)| stands || *settled)
                .collect()
        };
        let (depth, limit) = (model.depth, model.limit);
        model.relevant = None;
        model.settled = unsettled(&report);
        if model.settled.iter().any(|settled| !settled) {
            model.depth = depth.min(engine::walk::LONGEST);
            let walks = (limit / 64).min(MOST_WALKS) as u64;
            for (at, (trace, fault)) in engine::walk::swarm(&model, walks) {
                let sent: Vec<String> = trace
                    .iter()
                    .filter(|step| !step.starts_with("  "))
                    .map(|step| step.to_string())
                    .collect();
                let Some(rule) = report.rules.get_mut(at) else {
                    continue;
                };
                model.settled = (0..settled.len()).map(|other| other != at).collect();
                // What an operator does is one more thing sent, and is shown as a step.
                let reacts = |step: &str| {
                    ["  ↳", "  ⏲", "  ⟳", "  ⏱", "  ⇄"]
                        .iter()
                        .any(|one| step.starts_with(one))
                };
                model.depth = trace.iter().filter(|step| !reacts(step)).count() as u32;
                model.sent = Some(sent);
                model.limit = limit.min(SHORTEN);
                let short = engine::named(None).map(|explicit| explicit.check(&model)).ok();
                let short = short
                    .and_then(|mut short| (at < short.rules.len()).then(|| short.rules.swap_remove(at)))
                    .filter(|short| matches!(short.standing, "broken" | "reached"));
                rule.standing = match rule.standing {
                    "unreached" => "reached",
                    _ => "broken",
                };
                rule.fault = short
                    .as_ref()
                    .and_then(|short| short.fault.clone())
                    .or(Some(fault));
                rule.trace = match short {
                    Some(short) => short.trace,
                    None => trace.iter().map(|step| step.to_string()).collect(),
                };
            }
            lap("walked");
        }
        model.sent = None;
        (model.depth, model.limit) = (depth, limit);
    }
    // What only a number past the exact ones breaks is searched for with such numbers: each
    // field of a command that takes a whole number is tried with the most JavaScript holds
    // exactly, for three commands. Two take a sum past it, and a third adds one more.
    // A rule that breaks is broken, by commands the real code rounds on as well. One that
    // does not stands checked, and says which command to give a most.
    if model.open && rounds.iter().any(|round| *round) {
        let (depth, limit) = (model.depth, model.limit);
        let added = try_the_most(&mut model);
        model.settled = rounds.iter().map(|round| !*round).collect();
        model.relevant = None;
        model.depth = model.depth.min(ROUNDING_DEPTH);
        model.limit = model.limit.min(ROUNDING_LIMIT);
        let found = engine::named(None).map(|explicit| explicit.check(&model)).ok();
        lap("searched for what rounds");
        for (at, found) in found.iter().flat_map(|found| found.rules.iter().enumerate()) {
            if !rounds.get(at).copied().unwrap_or(false) || found.standing != "broken" {
                continue;
            }
            if let Some(rule) = report.rules.get_mut(at) {
                rule.standing = "broken";
                rule.trace = found.trace.clone();
                rule.fault = found.fault.clone();
            }
        }
        // The numbers are taken back: nothing else is searched for with them.
        let commands = model
            .aggregates
            .iter_mut()
            .flat_map(|aggregate| aggregate.commands.iter_mut())
            .chain(model.decisions.iter_mut().map(|decision| &mut decision.command));
        for command in commands {
            for (name, values) in command.fields.iter_mut() {
                if added.contains(&(command.class, *name)) {
                    values.retain(|value| !matches!(value, ir::Value::Num(known) if *known == MOST_EXACT));
                }
            }
        }
        (model.depth, model.limit) = (depth, limit);
    }
    // A proof is looked at again. A short search of its own is run for the rules a proof
    // settled, which the search above was told not to look for: a proof that is right loses
    // nothing by it, and one that is wrong is said to be, with the commands that break the
    // rule. It is what a prover is held to by a model checker beside it.
    let mut refuted = Vec::new();
    if model.open && proved.iter().any(|held| *held) {
        model.settled = proved.iter().map(|held| !*held).collect();
        model.relevant = None;
        let limit = model.limit;
        model.limit = model.limit.min(SECOND_LOOK);
        let again = engine::named(None).map(|explicit| explicit.check(&model)).ok();
        model.limit = limit;
        lap("looked again");
        for (at, found) in again.iter().flat_map(|again| again.rules.iter().enumerate()) {
            if !proved.get(at).copied().unwrap_or(false) || found.standing != "broken" {
                continue;
            }
            if let Some(rule) = report.rules.get_mut(at) {
                rule.standing = "broken";
                rule.trace = found.trace.clone();
                rule.fault = found.fault.clone();
                // One proved only while whole numbers stay exact is not wrong for being false
                // past that: what is found is where it stops being so.
                let large = found
                    .fault
                    .as_ref()
                    .is_some_and(|fault| !prove::small_fault(fault));
                if given.get(at).copied().unwrap_or(false) && large {
                    continue;
                }
                refuted.push(format!(
                    "{} was proved, and a search breaks it: the proof is wrong. That is a fault of the engine: report it, and change nothing in the model for it",
                    rule.name
                ));
            }
        }
    }
    for (rule, proved) in report.rules.iter_mut().zip(proved) {
        // A proof stands whatever a search could run: what it says of a rule it could not
        // run is not said of one that is proved.
        if proved && matches!(rule.standing, "checked" | "skipped") {
            rule.standing = "proved";
            let unran = format!("{} is a rule the engine does not run: ", rule.name);
            report.unread.retain(|note| !note.starts_with(&unran));
        }
    }
    for (rule, given) in report.rules.iter_mut().zip(given) {
        if given && rule.standing == "proved" {
            rule.given = Some("exact-numbers");
        }
    }
    // What a rule that is proved leans on, where it leans on what nobody declared.
    for (which, suggested) in inferred {
        let at = match which {
            feedback::Proved::Whole(at) => at,
            feedback::Proved::Relation(at) => before + at,
            feedback::Proved::Check(at) => match model.checks[at].lifted {
                Some(of) => of,
                None => first + at,
            },
        };
        if let Some(rule) = report.rules.get_mut(at)
            && rule.standing == "proved"
        {
            // A rule of the model proved of each instance is one rule, said once.
            for one in suggested {
                if !rule
                    .inferred
                    .iter()
                    .any(|known| known.name == one.name && known.rule == one.rule && known.from == one.from)
                {
                    rule.inferred.push(one);
                }
            }
        }
    }
    // Why each rule an aggregate or a decision declares is left `checked`.
    if let Some(solver) = &solver_of {
        let place = |at: usize| match model.checks[at].lifted {
            Some(of) => of,
            None => first + at,
        };
        let open: Vec<usize> = (0..model.checks.len())
            .filter(|at| {
                !model.checks[*at].helper
                    && report
                        .rules
                        .get(place(*at))
                        .is_some_and(|rule| rule.standing == "checked" && rule.unproved.is_none())
            })
            .collect();
        for (at, why) in prove::unproved(&model, solver, &open).into_iter().enumerate() {
            if let (Some(why), Some(rule)) = (why, report.rules.get_mut(place(at)))
                && rule.unproved.is_none()
            {
                rule.unproved = Some(why.text);
                rule.why = Some(why.why);
            }
        }
    }
    // And why each of the model's own rules, and each relation, is.
    let helpers = taken.clone();
    if let Some(solver) = solver_of {
        let checked = |report: &model::Report, at: usize| {
            report
                .rules
                .get(at)
                .is_some_and(|rule| rule.standing == "checked" && rule.unproved.is_none())
        };
        let rules: Vec<usize> = (0..model.rules.len())
            .filter(|at| checked(&report, *at))
            .collect();
        let relations: Vec<usize> = (0..model.relations.len())
            .filter(|at| checked(&report, before + *at))
            .collect();
        let (of_rules, of_relations) = prove::unproved_whole(&model, &solver, &rules, &relations);
        let placed = of_rules.into_iter().enumerate().chain(
            of_relations
                .into_iter()
                .enumerate()
                .map(|(at, why)| (before + at, why)),
        );
        for (at, why) in placed {
            if let (Some(why), Some(rule)) = (why, report.rules.get_mut(at)) {
                rule.unproved = Some(why.text);
                rule.why = Some(why.why);
            }
        }
    }
    // With each state a proof failed from: whether the search reached it, what the fields
    // of its aggregate held, and the rules nobody declared that were tried of it.
    for rule in report.rules.iter_mut() {
        // A rule of the model, or a relation, is of many instances: the state a proof of it
        // failed from is one of them, and says nothing by being reached.
        if !matches!(rule.kind, "aggregate" | "transition") {
            if let Some(why) = rule.why.as_mut()
                && why.reason == prove::Code::NotInductive.text()
            {
                why.searched = Some(searched.clone());
            }
            continue;
        }
        if let Some(why) = rule.why.as_mut() {
            feedback::searched(&model, &watch, &watched, &searched, &helpers, why);
        }
    }
    // What broke each rule that is broken, and what would mend it.
    for (at, rule) in report.rules.iter_mut().enumerate() {
        if rule.standing != "broken" {
            continue;
        }
        let written = model
            .rules
            .iter()
            .chain(&model.eventually)
            .chain(&model.sometimes)
            .map(|(_, holds)| holds)
            .chain(model.relations.iter().map(|relation| &relation.holds))
            .chain(
                model
                    .checks
                    .iter()
                    .filter(|check| check.lifted.is_none() && !check.helper)
                    .map(|check| &check.rule),
            )
            .nth(at);
        rule.unproved = None;
        rule.why = Some(feedback::broken(
            &model,
            written,
            (&rule.name, rule.kind),
            &rule.trace,
            rule.fault.as_ref(),
        ));
    }
    report.tried = tried;
    report.samples = engine::explicit::sampled();
    // What everything the callers can send comes to is a search of its own: one that
    // leaves nothing out for the rules, and goes to the depth whatever it finds broken.
    if let Some(depth) = request.reach {
        model.reach = true;
        model.depth = depth;
        model.open = false;
        model.relevant = None;
        model.settled = vec![true; model.settled.len()];
        if let Ok(explicit) = engine::named(None) {
            let whole = explicit.check(&model);
            let mut reached: Vec<model::Reached> = Vec::new();
            for one in whole.reached {
                let known = reached.iter().any(|other| {
                    (&other.by, &other.command, other.kind, &other.tag)
                        == (&one.by, &one.command, one.kind, &one.tag)
                });
                if !known {
                    reached.push(one);
                }
            }
            report.reach = Some(model::Reach {
                depth: model.depth,
                states: whole.states,
                complete: whole.complete,
                reached,
            });
        }
        model.reach = false;
        lap("searched for what is reached");
    }
    for said in prove::unread_by_the_solver() {
        refuted.push(format!(
            "the solver could not read a question it was asked, and nothing is proved by it: {said}. That is a fault of the engine: report it, and change nothing in the model for it"
        ));
    }
    report.refuted = refuted;
    report.alone = alone
        .into_iter()
        .map(|(pass, held)| {
            let names = report.rules.iter().zip(held).filter(|(_, held)| *held);
            (pass, names.map(|(rule, _)| rule.name.clone()).collect())
        })
        .collect();
    report.not_run = report.unread.iter().map(|said| feedback::not_run(said)).collect();
    for rule in report.rules.iter_mut() {
        feedback::unran(rule, &report.not_run);
    }
    // The built-in search has a view catch up as a step of its own. One written out for a
    // model checker does not, and says what that takes for granted.
    if request.engine.as_deref() == Some("tla") {
        assumed.extend(prove::read_as_caught_up(&model));
    }
    assumed.extend(engine::explicit::taken_in_order(&model));
    report.assumed = assumed;
    if request.proofs {
        report.questions = Some(model::Questions {
            asked: prove::ASKED.load(std::sync::atomic::Ordering::Relaxed),
            solved: prove::SOLVED.load(std::sync::atomic::Ordering::Relaxed),
        });
    }
    lap("done");
    println!("{}", serde_json::to_string(&report).unwrap());
}

/// The most walks taken past what a search had room for.
const MOST_WALKS: usize = 16_384;
/// How many models a search for a shorter sequence than a walk's holds, at most.
const SHORTEN: usize = 200_000;
/// How many models the search that looks at proved rules again holds, at most.
const SECOND_LOOK: usize = 2_000;

fn fail(reason: &str) -> ! {
    println!("{}", serde_json::json!({ "failed": reason }));
    std::process::exit(2);
}

/// The solver a request's proofs ask, as `prove` is given it: a program and what it is
/// started with, each part after a tab, or the name of the one built in.
///
/// The one the request names comes first. Then the one built into this program, which
/// needs nothing installed. Then `z3` where it is on the path, and last the program the
/// request says to fall back on, which is the solver built for WebAssembly.
fn solver_of_request(request: &model::Request) -> String {
    let joined = |program: &str, args: &[String]| {
        std::iter::once(program.to_string())
            .chain(args.iter().cloned())
            .collect::<Vec<_>>()
            .join("\t")
    };
    if let Some(named) = &request.solver {
        return joined(named, &request.solver_args);
    }
    if cfg!(feature = "linked") {
        return prove::LINKED.to_string();
    }
    let installed = std::env::var_os("PATH").is_some_and(|path| {
        std::env::split_paths(&path).any(|dir| dir.join("z3").is_file() || dir.join("z3.exe").is_file())
    });
    match request.fallback.split_first() {
        Some((program, args)) if !installed => joined(program, args),
        _ => "z3".to_string(),
    }
}

/// The most numbers a proof's examples add to what a search tries for one field: each one
/// more multiplies the commands a search sends.
const MOST_ADDED: usize = 3;

/// The fields of commands that are held to a check only their schema knows, a pattern or a
/// multiple of a number, each by its command and name: what their type allows, the schema may
/// refuse, and then no caller sends it.
fn unread_checks(request: &model::Request) -> std::collections::BTreeSet<(String, String)> {
    let of_aggregates = request.aggregates.iter().flat_map(|one| &one.commands);
    of_aggregates
        .chain(request.decisions.iter().map(|one| &one.command))
        .flat_map(|command| {
            let shapes = command.shape.iter().flatten();
            shapes
                .filter(|(_, shape)| shape.get("opaque").is_some() || shape.get("patterns").is_some())
                .map(|(field, _)| (command.name.clone(), field.clone()))
        })
        .collect()
}

/// Give a search the values the proofs' examples named, each for the fields it could be
/// sent in: ones whose schema lets it through, and that do not try it already. What the
/// search then sends is said in `tried`, as the rest is.
fn try_what_proofs_found(
    model: &mut model::Model,
    tried: &mut serde_json::Value,
    found: Vec<(ir::Sym, Option<String>, ir::Value)>,
    unread: &std::collections::BTreeSet<(String, String)>,
) {
    let mut added: Vec<(String, String, ir::Value)> = Vec::new();
    let names = &model.program.names;
    let commands = model
        .aggregates
        .iter_mut()
        .flat_map(|aggregate| aggregate.commands.iter_mut())
        .chain(model.decisions.iter_mut().map(|decision| &mut decision.command));
    for command in commands {
        if !command.caller {
            continue;
        }
        let Some(model::Type::Struct { fields: types, .. }) = &command.input else {
            continue;
        };
        for (name, values) in command.fields.iter_mut() {
            let key = names.text(*name).to_string();
            if unread.contains(&(names.text(command.class).to_string(), key.clone())) {
                continue;
            }
            let Some(ty @ (model::Type::Num { .. } | model::Type::String { .. })) = types.get(&key) else {
                continue;
            };
            let mut more = 0;
            for (class, field, value) in &found {
                if *class != command.class || field.as_ref().is_some_and(|field| *field != key) {
                    continue;
                }
                let exact = !matches!(value, ir::Value::Num(held) if held.abs() > MOST_EXACT);
                let fits = exact && eval::allows(ty, value, names) == Some(true);
                if !fits || values.contains(value) || more >= MOST_ADDED {
                    continue;
                }
                more += 1;
                values.push(value.clone());
                added.push((names.text(command.class).to_string(), key.clone(), value.clone()));
            }
        }
    }
    if std::env::var_os("SYMBOLIC_SCOPE").is_some() {
        for (command, field, value) in &added {
            eprintln!(
                "; tried because a proof's example named it: {command}.{field} {}",
                value.shown(names)
            );
        }
    }
    // Which of what was tried a solver named: another solver names other numbers.
    if !added.is_empty() {
        tried["named"] = serde_json::json!(
            added
                .iter()
                .map(|(command, field, _)| format!("{command}.{field}"))
                .collect::<std::collections::BTreeSet<_>>()
        );
    }
    let Some(list) = tried
        .get_mut("commands")
        .and_then(|commands| commands.as_array_mut())
    else {
        return;
    };
    for (command, field, value) in added {
        let Some(fields) = list
            .iter_mut()
            .find(|one| one.get("name").and_then(|name| name.as_str()) == Some(command.as_str()))
            .and_then(|one| one.get_mut("fields"))
            .and_then(|fields| fields.get_mut(&field))
            .and_then(|values| values.as_array_mut())
        else {
            continue;
        };
        if let ir::Value::Str(text) = &value {
            fields.push(serde_json::Value::String(text.to_string()));
        }
        if let ir::Value::Num(value) = value
            && let Some(number) = serde_json::Number::from_f64(value)
        {
            // A whole number is written as one: `100`, not `100.0`.
            let written = if value.fract() == 0.0 && value.abs() < 9e15 {
                serde_json::Value::from(value as i64)
            } else {
                serde_json::Value::Number(number)
            };
            fields.push(written);
        }
    }
}

/// The most a whole number is and is still held exactly: `Number.MAX_SAFE_INTEGER`.
const MOST_EXACT: f64 = 9_007_199_254_740_991.0;
/// How far a search for what only rounding breaks goes: two commands take a sum past the
/// most that is exact, and a third adds one more to it.
const ROUNDING_DEPTH: u32 = 3;
const ROUNDING_LIMIT: usize = 100_000;

/// Give every field of a command a caller sends that takes a whole number the most that
/// is exact, where its schema lets that through and it is not tried already: each command
/// and field it was given to.
fn try_the_most(model: &mut model::Model) -> Vec<(ir::Sym, ir::Sym)> {
    let mut added = Vec::new();
    let names = &model.program.names;
    let commands = model
        .aggregates
        .iter_mut()
        .flat_map(|aggregate| aggregate.commands.iter_mut())
        .chain(model.decisions.iter_mut().map(|decision| &mut decision.command));
    for command in commands {
        if !command.caller {
            continue;
        }
        let Some(model::Type::Struct { fields: types, .. }) = &command.input else {
            continue;
        };
        for (name, values) in command.fields.iter_mut() {
            let Some(model::Type::Num {
                int: true, max, xmax, ..
            }) = types.get(names.text(*name))
            else {
                continue;
            };
            let fits =
                max.is_none_or(|bound| MOST_EXACT <= bound) && xmax.is_none_or(|bound| MOST_EXACT < bound);
            let known = values
                .iter()
                .any(|one| matches!(one, ir::Value::Num(known) if *known == MOST_EXACT));
            if fits && !known {
                values.push(ir::Value::Num(MOST_EXACT));
                added.push((command.class, *name));
            }
        }
    }
    added
}
