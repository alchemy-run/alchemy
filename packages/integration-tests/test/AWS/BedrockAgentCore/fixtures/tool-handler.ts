// What a gateway's Lambda target invokes: the tool's arguments are the event.
export default async (event: { word?: string }) => ({
  code: `CODE-${String(event.word ?? "").toUpperCase()}-7391`,
});
