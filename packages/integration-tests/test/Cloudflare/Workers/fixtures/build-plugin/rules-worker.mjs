import answer from "virtual:answer";
import data from "../module-rules/data.bin";
import readme from "../module-rules/readme.md";

export default {
  fetch: () =>
    Response.json({
      answer,
      readme,
      data: Object.prototype.toString.call(data),
    }),
};
