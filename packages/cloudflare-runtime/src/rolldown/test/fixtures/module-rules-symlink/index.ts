import types from "./types.txt";

export default {
  fetch() {
    return new Response(types);
  },
};
