// The live check box on the check page: starts a check, then asks for its numbers and gateway calls every second and a half.
interface Ev { id: number; kind: string; at: string; body: Record<string, any> }
interface State {
  ok: boolean; id: number; domain: string; status: string; stage: string | null; error: string | null;
  pagesTotal: number; pagesListed: number; pagesRead: number; pagesNotRead: number; numbersPages: number; numbersDone: number; note: string | null; facts: number; possibleClashes: number; reds: number; greys: number;
  calls: number; credits: number; costUsd: number; events: Ev[]; last: number; budget: { usedCredits: number; capCredits: number; open: boolean };
}

const root = document.querySelector<HTMLElement>("[data-live]");
if (root) {
  const form = root.querySelector<HTMLFormElement>("form")!;
  const input = root.querySelector<HTMLInputElement>("input[name=url]")!;
  const button = root.querySelector<HTMLButtonElement>("button[type=submit]")!;
  const msg = root.querySelector<HTMLElement>("[data-live-msg]")!;
  const run = root.querySelector<HTMLElement>("[data-live-run]")!;
  const line = root.querySelector<HTMLElement>("[data-live-line]")!;
  const stage = root.querySelector<HTMLElement>("[data-live-stage]")!;
  const bar = root.querySelector<HTMLElement>("[data-live-bar]")!;
  const log = root.querySelector<HTMLElement>("[data-live-log]")!;
  const logTitle = root.querySelector<HTMLElement>("[data-live-logtitle]")!;
  const done = root.querySelector<HTMLElement>("[data-live-done]")!;
  const budget = root.querySelector<HTMLElement>("[data-live-budget]")!;
  let timer: number | undefined;
  let after = 0;
  let shown = 0;

  const say = (text: string, problem = false) => {
    msg.textContent = text;
    msg.hidden = !text;
    msg.classList.toggle("problem", problem);
  };
  const n = (x: number) => x.toLocaleString("en-US");

  const pairs: { a: string; b: string; verdict: string; why: string; missing: string[] }[] = [];
  let lastAt = Date.now();
  let stageText = "Starting";
  let inflight: HTMLLIElement | null = null;
  let tick: number | undefined;
  /** The row that never goes quiet: what the check is waiting for, and for how long. */
  function showInflight(on: boolean) {
    if (!on) {
      if (inflight) inflight.hidden = true;
      window.clearInterval(tick);
      tick = undefined;
      return;
    }
    if (!inflight) {
      inflight = document.createElement("li");
      inflight.className = "gw gw-inflight";
      log.prepend(inflight);
    }
    inflight.hidden = false;
    if (tick === undefined) {
      tick = window.setInterval(() => {
        if (inflight) inflight.textContent = `In flight: ${stageText} · ${((Date.now() - lastAt) / 1000).toFixed(1)} s since the last answer`;
      }, 200);
    }
    if (log.firstElementChild !== inflight) log.prepend(inflight);
  }

  function addEvent(e: Ev) {
    lastAt = Date.now();
    if (e.kind === "page") {
      const li = document.createElement("li");
      li.className = "gw gw-page";
      li.append(el("span", `Read · ${e.body.title}`, "gw-head mono"), el("span", `${n(Number(e.body.facts))} fact${Number(e.body.facts) === 1 ? "" : "s"} found${e.body.example ? ` · "${e.body.example}"` : ""}`, "gw-what"));
      log.prepend(li);
      return;
    }
    if (e.kind === "pair") {
      pairs.push({ a: String(e.body.a), b: String(e.body.b), verdict: String(e.body.verdict), why: String(e.body.why ?? ""), missing: Array.isArray(e.body.missing) ? (e.body.missing as string[]) : [] });
      return;
    }
    if (e.kind === "note") {
      const li = document.createElement("li");
      li.className = "gw gw-note";
      li.append(el("span", String(e.body.text ?? ""), "gw-what"));
      log.prepend(li);
      return;
    }
    if (e.kind !== "gateway") {
      if (e.kind === "stage") {
        stageText = String(e.body.text ?? "");
        stage.textContent = stageText;
      }
      return;
    }
    const li = document.createElement("li");
    li.className = `gw gw-${String(e.body.provider ?? "").toLowerCase()}${e.body.ok ? "" : " gw-bad"}`;
    const head = document.createElement("span");
    head.className = "gw-head mono";
    head.textContent = `Netlify AI Gateway → ${e.body.provider} · ${e.body.model}`;
    const what = document.createElement("span");
    what.className = "gw-what";
    what.textContent = `${e.body.purpose}: ${e.body.verdict}${e.body.reason ? ` — ${e.body.reason}` : ""}`;
    const meta = document.createElement("span");
    meta.className = "gw-meta mono";
    meta.textContent = `${(Number(e.body.ms) / 1000).toFixed(1)} s · ${n(Number(e.body.tokensIn) + Number(e.body.tokensOut))} tokens`;
    li.append(head, what, meta);
    log.prepend(li);
    while (log.children.length > 80) log.lastElementChild?.remove();
    shown++;
  }

  const saved = root.querySelector<HTMLElement>("[data-live-saved]")!;
  const chipBox = root.querySelector<HTMLElement>("[data-live-chips]")!;
  const el = (tag: string, text: string, cls = "") => {
    const x = document.createElement(tag);
    x.textContent = text;
    if (cls) x.className = cls;
    return x;
  };
  const wireChip = (b: HTMLButtonElement) => {
    b.addEventListener("click", () => {
      if (b.disabled) return;
      input.value = b.dataset.suggest ?? "";
      void start(input.value, true);
    });
    paintWait();
  };

  /** The visitor's next fresh check: the time is kept in this browser and set from the server's answer, so the countdown survives a reload. */
  const waitLine = root.querySelector<HTMLElement>("[data-live-wait]");
  let nextAt = Number(sessionStorage.getItem("tt-next-at") ?? 0) || 0;
  const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;
  function setWait(seconds: number) {
    nextAt = Date.now() + seconds * 1000;
    sessionStorage.setItem("tt-next-at", String(nextAt));
    paintWait();
  }
  function paintWait() {
    const left = nextAt - Date.now();
    if (waitLine) {
      waitLine.hidden = left <= 0;
      if (left > 0) waitLine.textContent = `Your next fresh check is ready in ${mmss(left)}`;
    }
    root!.querySelectorAll<HTMLButtonElement>("[data-suggest]").forEach((b) => {
      const host = b.dataset.suggest ?? "";
      b.disabled = left > 0;
      b.textContent = left > 0 ? `${host} · ${mmss(left)}` : host;
    });
  }
  window.setInterval(paintWait, 1000);

  /** A site that opens as it is: say so plainly, show the calls that were made when it was checked, and offer fresh sites. */
  function showSaved(j: { domain: string; edition: string; info: { kind: string; hoursAgo: number | null; calls: number; byModel: { model: string; provider: string; calls: number }[]; stored: { provider: string; model: string; purpose: string; verdict: string }[] } | null; chips: { host: string; note: string }[] }) {
    run.hidden = true;
    saved.hidden = false;
    saved.textContent = "";
    const i = j.info;
    const when = i?.hoursAgo == null ? "recently" : i.hoursAgo < 1 ? "less than an hour ago" : `${Math.round(i.hoursAgo)} h ago`;
    saved.append(el("h3", `Checked ${when}: ${n(i?.calls ?? 0)} Netlify AI Gateway calls made in that run, 0 new now`, "live-logtitle"));
    saved.append(el("p", `${j.domain} was read ${when}${i?.kind === "live" ? " by a live check" : " by the census"}, so it opens as it is and makes no new calls. These are the calls of that one run, by model:`, "lede"));
    if (i && i.byModel.length) {
      const ul = document.createElement("ul");
      ul.className = "live-log";
      for (const m of i.byModel) {
        const li = document.createElement("li");
        li.className = `gw gw-${m.provider.toLowerCase()}`;
        li.append(el("span", `${m.provider} · ${m.model}`, "gw-head mono"), el("span", `${n(m.calls)} calls`, "gw-meta mono"));
        ul.append(li);
      }
      saved.append(ul);
    }
    if (i && i.stored.length) {
      const ul = document.createElement("ul");
      ul.className = "live-log";
      for (const s of i.stored.slice(0, 12)) {
        const li = document.createElement("li");
        li.className = `gw gw-${s.provider.toLowerCase()}`;
        li.append(el("span", `${s.provider} · ${s.model}`, "gw-head mono"), el("span", `${s.purpose}: ${s.verdict}`, "gw-what"));
        ul.append(li);
      }
      saved.append(ul);
    }
    const open = document.createElement("a");
    open.className = "btn btn-primary";
    open.href = j.edition;
    open.textContent = "Open the saved edition";
    saved.append(open);
    if (j.chips.length) {
      const p = el("p", "Or watch a fresh check, with new Gateway calls: ", "hint live-suggest");
      for (const c of j.chips) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "chip";
        b.dataset.suggest = c.host;
        b.title = c.note;
        b.textContent = c.host;
        wireChip(b);
        p.append(b);
      }
      saved.append(p);
    }
    void refreshBudget();
  }

  /** The numbers in the strip at the top of every page move as soon as a check ends. */
  async function refreshStrip() {
    try {
      const j = await (await fetch("/api/live/figures", { cache: "no-store" })).json();
      if (!j.ok) return;
      const dds = document.querySelectorAll<HTMLElement>(".netlify-strip .live-figures dd");
      const vals = [n(j.figures.calls), `${j.figures.providers.length}`, j.figures.credits.toLocaleString("en-US", { maximumFractionDigits: 2 }), n(j.figures.rows)];
      dds.forEach((d, i) => { if (vals[i] !== undefined && d.firstChild) d.firstChild.textContent = vals[i]; });
      const one = document.querySelector<HTMLElement>("[data-strip-toggle]");
      if (one && one.firstChild) one.firstChild.textContent = `Netlify AI Gateway + Database · ${n(j.figures.calls)} calls · ${j.figures.providers.length} providers `;
    } catch {
      /* the strip keeps what the page printed */
    }
  }

  async function refreshBudget() {
    try {
      const r = await fetch("/api/live/budget", { cache: "no-store" });
      const j = await r.json();
      if (j.ok) budget.textContent = j.budget.paused ? "New live checks are paused. Saved editions still open." : `Today's live-check budget: ${j.budget.usedCredits} of ${j.budget.capCredits} credits used.`;
    } catch {
      /* the figure printed with the page stays */
    }
  }

  const pagesWord = (s: State) => `${n(s.pagesRead)} of ${n(s.pagesTotal)} chosen pages read (${n(s.pagesListed)} listed)${s.pagesNotRead ? `; ${n(s.pagesNotRead)} could not be read` : ""}.`;

  function paint(s: State) {
    saved.hidden = true;
    run.hidden = false;
    const total = s.pagesTotal || 0;
    const reading = s.stage === "extract" || s.stage === "pair" || s.stage === "jury" || s.status === "done";
    // the events carry the jury's pairs, so they are read before any figure is written
    s.events.forEach(addEvent);
    // one set of figures per run: while it runs, pages and facts; once done, the pairs the jury compared in this run
    const voted = s.status === "done" ? ` · ${n(pairs.length)} pair${pairs.length === 1 ? "" : "s"} compared by the jury` : "";
    line.textContent = `${s.domain}: ${n(s.pagesRead)} of ${total || "?"} chosen pages read${s.pagesNotRead ? `, ${n(s.pagesNotRead)} could not be read` : ""} · ${n(s.facts)} facts${voted}`;
    const pct = reading && s.numbersPages ? Math.min(100, Math.round((s.numbersDone / s.numbersPages) * 100)) : total ? Math.min(100, Math.round(((s.pagesRead + s.pagesNotRead) / total) * 100)) : 0;
    bar.style.width = `${s.status === "done" ? 100 : pct}%`;
    logTitle.textContent = `Netlify AI Gateway calls: ${n(s.calls)}`;
    budget.textContent = `Today's live-check budget: ${s.budget.usedCredits} of ${s.budget.capCredits} credits used.`;
    showInflight(s.status === "running" || s.status === "queued");
    if (s.status === "done") {
      done.hidden = false;
      done.textContent = "";
      const p = document.createElement("p");
      const reds = pairs.filter((x) => x.verdict === "red").length;
      p.textContent = pairs.length
        ? `Done. The jury compared ${n(pairs.length)} pair${pairs.length === 1 ? "" : "s"} of facts with different numbers: ${n(reds)} real clash${reds === 1 ? "" : "es"}, ${n(pairs.length - reds)} not a clash. ${pagesWord(s)} This check cost ${s.credits.toFixed(2)} credits ($${s.costUsd.toFixed(3)}) in ${n(s.calls)} Netlify AI Gateway calls.`
        : `${n(s.facts)} facts read; no two of them give a number for the same thing, so there was nothing for the jury to compare. ${pagesWord(s)} This check cost ${s.credits.toFixed(2)} credits ($${s.costUsd.toFixed(3)}) in ${n(s.calls)} Netlify AI Gateway calls.`;
      const a = document.createElement("a");
      a.className = "btn btn-primary";
      a.href = `/app/site/${s.domain}`;
      a.textContent = "Open the saved edition";
      done.append(p);
      if (pairs.length) {
        const ul = document.createElement("ul");
        ul.className = "live-log live-pairs";
        for (const x of pairs) {
          const li = document.createElement("li");
          li.className = `gw ${x.verdict === "red" ? "gw-red" : "gw-grey"}`;
          li.append(el("span", `${x.verdict === "red" ? "Real clash" : "Not a clash"}`, "gw-head mono"), el("span", `${x.a}  against  ${x.b}`, "gw-what"), el("span", x.why, "gw-meta"));
          if (x.missing.length) li.append(el("span", `${x.missing.join(" and ")} did not answer in time; the vote is decided by the other ${x.missing.length === 1 ? "two" : "one"}.`, "gw-meta"));
          ul.append(li);
        }
        done.append(ul);
      }
      if (!pairs.length) {
        const tryp = el("p", "Try one of these: ", "hint live-suggest");
        root!.querySelectorAll<HTMLButtonElement>("[data-live-chips] [data-suggest]").forEach((c) => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "chip";
          b.dataset.suggest = c.dataset.suggest;
          b.textContent = c.textContent;
          wireChip(b);
          tryp.append(b);
        });
        done.append(tryp);
      }
      done.append(a);
      void refreshStrip();
      stage.textContent = s.note ? `Saved as an edition with its own address. ${s.note}` : "Saved as an edition with its own address.";
      button.disabled = false;
      window.clearInterval(timer);
      void refreshBudget();
    } else if (s.status === "failed") {
      say(`The check stopped: ${s.error ?? "it failed"}. What it had read is kept.`, true);
      button.disabled = false;
      window.clearInterval(timer);
    }
  }

  // One request at a time: a slow answer must not overlap the next tick, or the same events would be added twice.
  // An answer for a run that is no longer being watched is dropped.
  let polling = false;
  let watching = 0;
  async function poll(id: number) {
    if (polling) return;
    polling = true;
    const run = watching;
    try {
      const r = await fetch(`/api/live/${id}?after=${after}`, { cache: "no-store" });
      if (r.status === 429 || run !== watching) return;
      const s = (await r.json()) as State;
      if (run !== watching) return;
      if (!s.ok) {
        say("This check could not be read.", true);
        window.clearInterval(timer);
        return;
      }
      after = s.last;
      paint(s);
    } catch {
      /* try again on the next tick */
    } finally {
      polling = false;
    }
  }

  function watch(id: number) {
    window.clearInterval(timer);
    watching++;
    polling = false;
    after = 0;
    shown = 0;
    log.textContent = "";
    inflight = null;
    pairs.length = 0;
    lastAt = Date.now();
    done.hidden = true;
    history.replaceState(null, "", `#live=${id}`);
    void poll(id);
    timer = window.setInterval(() => void poll(id), 1500);
  }

  async function start(value: string, chip = false) {
    say("");
    button.disabled = true;
    try {
      const r = await fetch("/api/live/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: value, chip }) });
      const j = await r.json();
      if (j.ok && j.nextIn) setWait(j.nextIn);
      if (j.ok && j.wait) {
        // inside the wait: the site's latest run opens at once, with its whole stream and votes, and the time left counts down
        setWait(j.retryAfter ?? 600);
        button.disabled = false;
        if (j.id) {
          say("");
          watch(j.id);
          button.disabled = false;
        } else if (j.edition) {
          showSaved(j);
        } else {
          say("No run of this site is saved yet. You can start one when the time below is up, or try one of the suggestions.");
        }
        return;
      }
      if (j.ok && j.saved) {
        showSaved(j);
        button.disabled = false;
        return;
      }
      if (!j.ok) {
        say(j.error ?? "The check could not be started.", true);
        if (j.budget) budget.textContent = `Today's live-check budget: ${j.budget.usedCredits} of ${j.budget.capCredits} credits used.`;
        button.disabled = false;
        return;
      }
      say(j.joined ? "A check of this site is already running. Watching it." : "");
      watch(j.id);
    } catch {
      say("The check could not be started. Try again in a minute.", true);
      button.disabled = false;
    }
  }

  form.addEventListener("submit", (e) => {
    e.preventDefault();
    void start(input.value);
  });
  root.querySelectorAll<HTMLButtonElement>("[data-suggest]").forEach(wireChip);
  void refreshBudget();
  const resume = /#live=(\d+)/.exec(location.hash);
  if (resume) {
    button.disabled = true;
    watch(Number(resume[1]));
  }
}
