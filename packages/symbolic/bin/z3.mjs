#!/usr/bin/env node
// `z3 -in`, for where no z3 is installed: the solver this package depends on, built for
// WebAssembly, given what is written to it and saying what z3 would.
import { init } from "z3-solver";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const { Z3 } = await init();
const context = Z3.mk_context(Z3.mk_config());
process.stdout.write(await Z3.eval_smtlib2_string(context, Buffer.concat(chunks).toString("utf8")));
process.exit(0);
