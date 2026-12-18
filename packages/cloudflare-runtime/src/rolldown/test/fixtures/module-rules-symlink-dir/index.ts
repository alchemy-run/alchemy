import data from "./linked/data.txt";
import note from "./linked/note.md";

export default {
  fetch() {
    return new Response(`${note}${data instanceof ArrayBuffer ? "Data" : "Text"}`);
  },
};
