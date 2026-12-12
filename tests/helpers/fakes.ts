// A small fake site and a stand-in model, shared by the engine and copy tests.
export const pages: Record<string, { body: string; type: string; status?: number }> = {
  "https://x.test/robots.txt": { body: "User-agent: *\nDisallow: /private/\n", type: "text/plain" },
  "https://x.test/llms.txt": { body: "# X docs\n\n- [Backups](https://x.test/docs/backups.md)\n- [Plans](https://x.test/docs/plans.md)\n- [Gone](https://x.test/docs/gone.md)\n- [App](https://x.test/docs/app.md)\n- [Secret](https://x.test/private/s.md)\n", type: "text/markdown" },
  "https://x.test/sitemap.xml": { body: "<urlset><url><loc>https://x.test/docs/plans/</loc></url><url><loc>https://x.test/docs/extra/</loc></url></urlset>", type: "application/xml" },
  "https://x.test/docs/backups.md": { body: "# Backups\n\n| Plan | Retention |\n|---|---|\n| Free | 3 days |", type: "text/markdown" },
  "https://x.test/docs/plans.md": { body: "# Plans\n\n| Feature | Free |\n|---|---|\n| Netlify Database | 7-day backup retention |", type: "text/markdown" },
  "https://x.test/docs/app.md": { body: "x", type: "text/markdown", status: 404 },
  "https://x.test/docs/app": { body: '<html><body><div id="root"></div><script src="/a.js"></script></body></html>', type: "text/html" },
  "https://x.test/docs/extra/": { body: "<main><h1>Extra</h1><p>Files up to 10 MB.</p></main>", type: "text/html" },
};

export const fakeFetch = (async (input: RequestInfo | URL) => {
  const hit = pages[String(input)];
  if (!hit) return new Response("nope", { status: 404, headers: { "content-type": "text/html" } });
  return new Response(hit.body, { status: hit.status ?? 200, headers: { "content-type": hit.type } });
}) as typeof fetch;

// A stand-in model: reads the snippets out of the prompt and answers for the ones it knows.
export const counter = { modelCalls: 0 };
export const fakeModel = async (_system: string, user: string) => {
  counter.modelCalls++;
  const snippets = [...user.matchAll(/\[(\d+)\] Heading: .*\n(?:Table header: .*\n)?Text: (.*)/g)];
  const out = snippets.map((m) => {
    const text = m[2];
    const facts: unknown[] = [];
    if (text.includes("3 days")) facts.push({ subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "3", unit: "days", quote: "Free | 3 days" });
    if (text.includes("7-day")) facts.push({ subject: "Netlify Database", attribute: "backup retention", scope: "Free plan", value: "7", unit: "days", quote: "7-day backup retention" });
    if (text.includes("10 MB")) facts.push({ subject: "uploads", attribute: "maximum file size", scope: "", value: "up to 10", unit: "MB", quote: "up to 10 MB" });
    return { id: Number(m[1]), facts };
  });
  return { ok: true, text: JSON.stringify({ snippets: out }), tokensIn: 1000, tokensOut: 100, ms: 3 };
};

