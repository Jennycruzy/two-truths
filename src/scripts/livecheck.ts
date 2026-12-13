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

  function addEvent(e: Ev) {
    if (e.kind !== "gateway") {
      if (e.kind === "stage") stage.textContent = String(e.body.text ?? "");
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
    while (log.children.length > 60) log.lastElementChild?.remove();
    shown++;
  }

  function paint(s: State) {
    run.hidden = false;
    const total = s.pagesTotal || 0;
    const reading = s.stage === "extract" || s.stage === "pair" || s.stage === "jury" || s.status === "done";
    line.textContent = `${s.domain}: read ${n(s.pagesRead + s.pagesNotRead)}/${total || "?"} pages · ${n(s.facts)} facts · ${n(s.possibleClashes)} possible clashes`;
    const pct = reading && s.numbersPages ? Math.min(100, Math.round((s.numbersDone / s.numbersPages) * 100)) : total ? Math.min(100, Math.round(((s.pagesRead + s.pagesNotRead) / total) * 100)) : 0;
    bar.style.width = `${s.status === "done" ? 100 : pct}%`;
    logTitle.textContent = `Netlify AI Gateway calls: ${n(s.calls)}`;
    budget.textContent = `Today's live-check budget: ${s.budget.usedCredits} of ${s.budget.capCredits} credits used.`;
    s.events.forEach(addEvent);
    if (s.status === "done") {
      done.hidden = false;
      done.textContent = "";
      const p = document.createElement("p");
      p.textContent = `Done. ${n(s.reds)} red, ${n(s.greys)} grey, ${n(s.pagesNotRead)} pages not read. This check cost ${s.credits.toFixed(2)} credits ($${s.costUsd.toFixed(3)}) in ${n(s.calls)} Netlify AI Gateway calls.`;
      const a = document.createElement("a");
      a.className = "btn btn-primary";
      a.href = `/app/site/${s.domain}`;
      a.textContent = "Open the saved edition";
      done.append(p, a);
      stage.textContent = s.note ? `Saved as an edition with its own address. ${s.note}` : "Saved as an edition with its own address.";
      button.disabled = false;
      window.clearInterval(timer);
    } else if (s.status === "failed") {
      say(`The check stopped: ${s.error ?? "it failed"}. What it had read is kept.`, true);
      button.disabled = false;
      window.clearInterval(timer);
    }
  }

  async function poll(id: number) {
    try {
      const r = await fetch(`/api/live/${id}?after=${after}`, { cache: "no-store" });
      if (r.status === 429) return;
      const s = (await r.json()) as State;
      if (!s.ok) {
        say("This check could not be read.", true);
        window.clearInterval(timer);
        return;
      }
      after = s.last;
      paint(s);
    } catch {
      /* try again on the next tick */
    }
  }

  function watch(id: number) {
    window.clearInterval(timer);
    after = 0;
    shown = 0;
    log.textContent = "";
    done.hidden = true;
    history.replaceState(null, "", `#live=${id}`);
    void poll(id);
    timer = window.setInterval(() => void poll(id), 1500);
  }

  async function start(value: string) {
    say("");
    button.disabled = true;
    try {
      const r = await fetch("/api/live/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ url: value }) });
      const j = await r.json();
      if (j.ok && j.saved) {
        say("This site was checked recently. Opening its saved edition.");
        location.href = j.edition;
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
  root.querySelectorAll<HTMLButtonElement>("[data-suggest]").forEach((b) =>
    b.addEventListener("click", () => {
      input.value = b.dataset.suggest ?? "";
      void start(input.value);
    }),
  );
  const resume = /#live=(\d+)/.exec(location.hash);
  if (resume) {
    button.disabled = true;
    watch(Number(resume[1]));
  }
}
