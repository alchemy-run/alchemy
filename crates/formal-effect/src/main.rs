//! Checks a Domain model natively.
//!
//! It is given one request, as JSON on standard input, and prints one report,
//! as JSON. Nothing else passes between it and what started it.

mod engine;
mod eval;
mod ir;
mod lower;
mod model;
mod prove;
mod reads;

use std::io::Read;

// A search makes and drops small values by the million, on every core at once.
#[global_allocator]
static ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    let mut input = String::new();
    if let Err(error) = std::io::stdin().read_to_string(&mut input) {
        fail(&format!("the request could not be read: {error}"));
    }
    let request: model::Request = match serde_json::from_str(&input) {
        Ok(request) => request,
        Err(error) => fail(&format!("the request is not one this engine reads: {error}")),
    };
    let engine = match engine::named(request.engine.as_deref()) {
        Ok(engine) => engine,
        Err(error) => fail(&error),
    };
    let model = match model::Model::load(&request) {
        Ok(model) => model,
        Err(error) => fail(&error),
    };
    let mut report = engine.check(&model);
    // What a proof settles is settled for every model, not only the ones reached.
    if request.proofs {
        let solver = request.solver.clone().unwrap_or_else(|| "z3".to_string());
        let declared = model
            .checks
            .iter()
            .filter(|check| check.lifted.is_none() && !check.helper)
            .count();
        let first = report.rules.len() - declared;
        let (checks, relations, whole) = prove::prove(&model, &solver);
        // The model's own rules come first, in the order it declares them.
        for at in whole {
            let rule = &mut report.rules[at];
            if rule.standing == "checked" {
                rule.standing = "proved";
            }
        }
        // The model's relations come after its other rules, in the order it declares them.
        let before = model.rules.len() + model.eventually.len() + model.sometimes.len();
        for at in relations {
            let rule = &mut report.rules[before + at];
            if rule.standing == "checked" {
                rule.standing = "proved";
            }
        }
        for (at, proved) in checks.into_iter().enumerate() {
            if model.checks[at].helper {
                continue;
            }
            // A rule of the model proved of each instance is the model's rule, proved.
            let rule = &mut report.rules[match model.checks[at].lifted {
                Some(of) => of,
                None => first + at,
            }];
            if proved && rule.standing == "checked" {
                rule.standing = "proved";
            }
        }
    }
    println!("{}", serde_json::to_string(&report).unwrap());
}

fn fail(reason: &str) -> ! {
    println!("{}", serde_json::json!({ "failed": reason }));
    std::process::exit(2);
}
