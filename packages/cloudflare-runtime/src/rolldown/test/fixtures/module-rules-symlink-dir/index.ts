import note from "./linked/note.md";

export default {
  fetch() {
    return new Response(note);
  },
};
