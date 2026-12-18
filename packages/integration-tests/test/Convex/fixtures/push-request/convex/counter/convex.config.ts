import { defineComponent } from "convex/server";
import ledger from "../../components/ledger/convex.config";

const component = defineComponent("counter");
// A component outside the functions folder, used by a component inside it.
component.use(ledger);

export default component;
