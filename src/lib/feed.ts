// An RSS 2.0 feed of a site's red cards.

export interface FeedItem {
  id: number;
  title: string;
  description: string;
  link: string;
  date: string;
}

export const xmlEscape = (s: string): string =>
  // characters XML 1.0 cannot hold are dropped; the five markup characters are written as entities
  s.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const rfc822 = (iso: string) => new Date(iso).toUTCString();

export function buildFeed(o: { origin: string; domain: string; self: string; items: FeedItem[]; updated: string }): string {
  const items = o.items
    .map(
      (i) => `    <item>
      <title>${xmlEscape(i.title)}</title>
      <link>${xmlEscape(i.link)}</link>
      <guid isPermaLink="true">${xmlEscape(i.link)}</guid>
      <pubDate>${rfc822(i.date)}</pubDate>
      <description>${xmlEscape(i.description)}</description>
    </item>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${xmlEscape(`Two Truths: red cards for ${o.domain}`)}</title>
    <link>${xmlEscape(`${o.origin}/app/site/${o.domain}`)}</link>
    <description>${xmlEscape(`Places where the docs of ${o.domain} give two different answers, quoted word for word.`)}</description>
    <language>en</language>
    <lastBuildDate>${rfc822(o.updated)}</lastBuildDate>
    <atom:link href="${xmlEscape(o.self)}" rel="self" type="application/rss+xml" />
${items}
  </channel>
</rss>
`;
}
