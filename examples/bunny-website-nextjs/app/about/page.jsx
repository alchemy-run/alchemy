// Prerendered at build time. Next marks it cacheable (`s-maxage`), so the
// pull zone keeps it at the edge until the next deploy purges it.
export const metadata = {
  title: "About",
};

export default function About() {
  return (
    <main>
      <h1 className="text-3xl font-bold">About this site</h1>
      <p className="mt-4 text-slate-600">A static page, served from bunny.net&apos;s edge.</p>
    </main>
  );
}
