import { animate, stagger } from "motion";

interface Side { title: string; context: string; url: string; before: string; hit: string; after: string }
interface Round { id: number; site: string; question: string; a: Side; b: Side }
interface Answer {
  ok: boolean; correct: boolean; truth: "clash" | "not_clash"; headline: string; explanation: string;
  sides: { title: string; url: string; value: string }[]; stats: { plays: number; spotted: number; percent: number | null }; handChecked: boolean; card: string; site: string; error?: string; withdrawn?: boolean;
}

const root = document.querySelector<HTMLElement>("[data-game]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (root) {
  const deck = JSON.parse(document.getElementById("deck")?.textContent ?? "[]") as Round[];
  const stage = root.querySelector<HTMLElement>("[data-stage]")!;
  const hud = root.querySelector<HTMLElement>("[data-hud]")!;
  let at = 0;
  let score = 0;
  let streak = 0;
  let best = 0;
  const marks: boolean[] = [];
  const played: { round: Round; picked: "clash" | "not_clash"; answer: Answer }[] = [];

  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  function drawHud() {
    hud.textContent = "";
    const parts: [string, string][] = [["Round", `${Math.min(at + 1, deck.length)} of ${deck.length}`], ["Score", String(score)], ["Streak", String(streak)]];
    for (const [k, v] of parts) {
      const d = el("div", "hud-item");
      d.append(el("span", "hud-k", k), el("span", "hud-v mono", v));
      hud.append(d);
    }
    const dots = el("div", "hud-dots");
    deck.forEach((_, i) => dots.append(el("span", `dot ${i < marks.length ? (marks[i] ? "win" : "miss") : i === at ? "now" : ""}`)));
    hud.append(dots);
  }

  function quote(side: Side, letter: string) {
    const f = el("figure", "g-card");
    f.append(el("span", "g-letter mono", `Page ${letter}`));
    const q = el("blockquote", "serif-quote");
    q.append(document.createTextNode(side.before));
    if (side.hit) q.append(el("mark", "hl", side.hit));
    q.append(document.createTextNode(side.after));
    f.append(q);
    // what a player needs to answer: the page, and the plan, region, model or table column the quote is about
    const meta = el("figcaption", "g-meta");
    const page = el("a", "g-page", side.title);
    page.href = side.url;
    page.rel = "noopener";
    meta.append(page);
    if (side.context) meta.append(el("span", "g-context", side.context));
    f.append(meta);
    return f;
  }

  /**
   * The reveal, in the landing's own motion: the two numbers move toward each other and meet on the not-equal sign, which lands where they
   * met, and then the highlighter sweeps the first number and the second. With reduced motion the finished picture is drawn at once.
   */
  function collide(pair: HTMLElement, cards: HTMLElement[], truth: "clash" | "not_clash") {
    const marks = cards.map((c) => c.querySelector<HTMLElement>("mark.hl")).filter((m): m is HTMLElement => !!m);
    if (marks.length < 2) return;
    pair.classList.add("g-met", truth === "clash" ? "g-met-clash" : "g-met-grey");
    const pr = pair.getBoundingClientRect();
    const [a, b] = marks.map((m) => m.getBoundingClientRect());
    // The sign sits in the gap between the two cards, never on a quote: beside each other it is centred in the gap at the
    // height the two numbers share; stacked, it is centred in the gap between the cards.
    const [ca, cb] = cards.map((c) => c.getBoundingClientRect());
    const sideBySide = cb.left >= ca.right - 1;
    const mid = (u: number, v: number) => (u + v) / 2;
    const mx = sideBySide ? mid(ca.right, cb.left) - pr.left : mid(pr.left, pr.right) - pr.left;
    const my = sideBySide
      ? Math.min(Math.max(mid(a.top + a.height / 2, b.top + b.height / 2), Math.max(ca.top, cb.top) + 12), Math.min(ca.bottom, cb.bottom) - 12) - pr.top
      : mid(ca.bottom, cb.top) - pr.top;
    const neq = el("span", "g-neq mono", "≠");
    neq.style.left = `${mx}px`;
    neq.style.top = `${my}px`;
    pair.append(neq);
    if (reduced) return;
    const ease = [0.22, 1, 0.36, 1] as const;
    const side = Math.abs(a.top - b.top) < 14;
    const d = side ? 22 : 12;
    animate(marks[0], side ? { x: [0, d, 0] } : { y: [0, d, 0] }, { duration: 0.6, ease });
    animate(marks[1], side ? { x: [0, -d, 0] } : { y: [0, -d, 0] }, { duration: 0.6, ease });
    animate(neq, { opacity: [0, 1], scale: [0.6, 1] }, { duration: 0.35, delay: 0.5, ease });
    marks.forEach((m, i) => animate(m, { backgroundSize: ["0% 100%", "100% 100%"] }, { duration: 0.38, delay: 0.85 + i * 0.22, ease }));
  }

  function showRound() {
    const r = deck[at];
    drawHud();
    stage.textContent = "";
    const q = el("p", "g-question");
    // a round from any site other than Netlify's says so, in words
    const own = r.site === "docs.netlify.com";
    q.append(el("span", own ? "mono g-site" : "mono g-site g-other", own ? r.site : `From ${r.site}, not Netlify`), document.createTextNode(` · ${r.question}`));
    const pair = el("div", "g-pair");
    const cards = [quote(r.a, "A"), quote(r.b, "B")];
    pair.append(...cards);
    const ask = el("p", "g-ask", "Do these two pages give two different answers to the same question?");
    const choices = el("div", "g-choices");
    const yes = el("button", "btn btn-primary", "A clash");
    const no = el("button", "btn", "Not a clash");
    yes.type = no.type = "button";
    choices.append(yes, no);
    const reveal = el("div", "g-reveal");
    reveal.hidden = true;
    reveal.setAttribute("aria-live", "polite");
    stage.append(q, pair, ask, choices, reveal);
    if (!reduced) animate(cards, { opacity: [0, 1], y: [18, 0] }, { delay: stagger(0.08), duration: 0.35 });

    const pick = async (choice: "clash" | "not_clash") => {
      yes.disabled = no.disabled = true;
      const mine = choice === "clash" ? yes : no;
      mine.classList.add("picked");
      mine.setAttribute("aria-pressed", "true");
      let a: Answer;
      try {
        const res = await fetch("/api/play/answer", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ clash: r.id, pick: choice }) });
        a = (await res.json()) as Answer;
        if (a.withdrawn) {
          // the round was taken out after this deck was dealt: say so, do not score it, and move on
          reveal.hidden = false;
          reveal.textContent = "";
          reveal.className = "g-reveal";
          reveal.append(el("p", "g-why", a.error ?? "This round was withdrawn."));
          const skip = el("button", "btn btn-primary", at + 1 < deck.length ? "Next round" : "See my result");
          skip.type = "button";
          skip.addEventListener("click", () => {
            deck.splice(at, 1);
            if (at < deck.length) showRound();
            else finish();
          });
          reveal.append(skip);
          skip.focus();
          return;
        }
        if (!a.ok) throw new Error(a.error ?? "no answer");
      } catch {
        reveal.hidden = false;
        reveal.textContent = "The answer could not be loaded. Try this round again in a moment.";
        yes.disabled = no.disabled = false;
        mine.classList.remove("picked");
        mine.removeAttribute("aria-pressed");
        return;
      }
      mine.classList.add(a.correct ? "right" : "wrong");
      mine.append(el("span", "g-mark", a.correct ? " · your pick, right" : " · your pick, wrong"));
      collide(pair, cards, a.truth);
      marks.push(a.correct);
      played.push({ round: r, picked: choice, answer: a });
      if (a.correct) {
        score++;
        streak++;
        best = Math.max(best, streak);
      } else streak = 0;
      drawHud();
      reveal.hidden = false;
      reveal.textContent = "";
      reveal.className = `g-reveal ${a.correct ? "right" : "wrong"}`;
      reveal.append(el("p", "g-result", `${a.correct ? "Spotted it." : "Not this time."} ${a.headline}.`));
      reveal.append(el("p", "g-why", a.explanation));
      const src = el("ul", "g-sources");
      a.sides.forEach((s, i) => {
        const li = el("li");
        const link = el("a", "mono", s.title);
        link.href = s.url;
        link.rel = "noopener";
        li.append(el("span", "g-letter mono", `Page ${i ? "B" : "A"}: ${s.value} `), link);
        src.append(li);
      });
      reveal.append(src);
      if (a.stats.percent !== null) reveal.append(el("p", "g-stat mono", `${a.stats.percent}% of players spotted this one (${a.stats.plays.toLocaleString("en-US")} plays).`));
      const open = el("a", "g-cardlink", "Open this card");
      open.href = a.card;
      reveal.append(open);
      const next = el("button", "btn btn-primary", at + 1 < deck.length ? "Next round" : "See my result");
      next.type = "button";
      next.addEventListener("click", () => {
        at++;
        if (at < deck.length) showRound();
        else finish();
      });
      reveal.append(next);
      next.focus({ preventScroll: true });
      reveal.scrollIntoView({ block: "nearest", behavior: "auto" });
      if (!reduced) animate(reveal, { opacity: [0, 1], y: [8, 0] }, { duration: 0.3 });
    };
    yes.addEventListener("click", () => void pick("clash"));
    no.addEventListener("click", () => void pick("not_clash"));
  }

  function finish() {
    drawHud();
    stage.textContent = "";
    const verdict = score === deck.length ? "A perfect read." : score >= Math.ceil(deck.length * 0.7) ? "You read docs like an agent that checks." : score >= Math.ceil(deck.length / 2) ? "Better than a coin toss." : "Docs are hard to read. That is the point.";
    const box = el("div", "g-final");
    box.append(el("p", "eyebrow", "Your result"), el("h2", "g-score", `${score} of ${deck.length}`), el("p", "lede", `${verdict} Best streak: ${best}.`));
    const hook = root!.dataset.hook ?? "";
    const text = `I got ${score} of ${deck.length}${hook ? ` · ${hook}` : ""} Docs in 2026: two pages, two answers. ${location.origin}/app/play?score=${score}of${deck.length}`;
    // what the deck showed, and how players did on these rounds once enough plays are stored
    const clashes = played.filter((x) => x.answer.truth === "clash").length;
    const sites = new Set(played.map((x) => x.answer.site)).size;
    box.append(el("p", "g-deckline", `This deck: ${clashes} real clash${clashes === 1 ? "" : "es"} and ${played.length - clashes} pair${played.length - clashes === 1 ? "" : "s"} that only look like one, from ${sites} docs site${sites === 1 ? "" : "s"}.`));
    const rated = played.filter((x) => x.answer.stats.percent !== null);
    if (rated.length === played.length && played.length > 0) {
      const avg = Math.round(rated.reduce((n, x) => n + (x.answer.stats.percent ?? 0), 0) / rated.length);
      box.append(el("p", "g-deckline mono", `You spotted ${score} of ${deck.length}; players so far average ${(Math.round((avg / 100) * deck.length * 10) / 10).toString()} of ${deck.length}.`));
    }
    const list = el("ol", "g-recap");
    for (const x of played) {
      const li = el("li", x.answer.correct ? "win" : "miss");
      const link = el("a", "", x.round.question);
      link.href = x.answer.card;
      li.append(link, el("span", "g-recap-pick mono", ` You said ${x.picked === "clash" ? "a clash" : "not a clash"}. Right answer: ${x.answer.truth === "clash" ? "a clash" : "not a clash"}.`));
      list.append(li);
    }
    box.append(list);
    const beatLine = el("p", "g-deckline mono");
    beatLine.hidden = true;
    box.append(beatLine);
    // the finished game is stored (the score as a share of the rounds, nothing about the player); the line shows from 20 games on
    void fetch("/api/play/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ score, rounds: deck.length }) })
      .then((r) => r.json())
      .then((j: { ok: boolean; beat: number | null; plays: number }) => {
        if (j.ok && j.beat !== null) {
          beatLine.textContent = `You beat ${j.beat}% of players (${j.plays.toLocaleString("en-US")} games so far).`;
          beatLine.hidden = false;
        }
      })
      .catch(() => undefined);
    const strip = el("p", "g-share-text mono", text);
    const actions = el("div", "g-actions");
    const share = el("button", "btn btn-primary", "Copy my result");
    share.type = "button";
    share.addEventListener("click", async () => {
      try {
        if (navigator.share) await navigator.share({ text });
        else await navigator.clipboard.writeText(text);
        share.textContent = "Copied";
      } catch {
        share.textContent = "Select the text above to copy it";
      }
    });
    const again = el("a", "btn", "Play again");
    again.href = "/app/play";
    const check = el("a", "btn", "Check your own docs");
    check.href = "/app/check";
    actions.append(share, again, check);
    box.append(strip, actions);
    stage.append(box);
    // bring the result to the top of the screen, below the sticky header
    box.scrollIntoView({ block: "start", behavior: "auto" });
  }

  if (deck.length > 0) showRound();
}
