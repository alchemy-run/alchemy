import { create, type Env } from "nanocode-ts/cloudflare/python";
import module from "nanocode-ts/python.wasm";

const runner = create({ module });
export const PythonRunner: create.ReturnType<Env>["PythonRunner"] = runner.PythonRunner;
export default runner.default;
