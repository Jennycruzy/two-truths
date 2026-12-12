import { animate, stagger } from "motion";

const root = document.querySelector<HTMLElement>("[data-round]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

if (root) {
  const round = root.querySelector<HTMLElement>(".round")!;
  const picks = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-pick]"));
  const answer = root.querySelector<HTMLElement>("[data-answer]")!;
  const oddDays = Number(root.dataset.oddDays);
  const commonDays = Number(root.dataset.commonDays);
  const unit = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

  // Cards are dealt in, and tilt a few degrees toward the pointer.
  if (!reduced) {
    animate(picks, { opacity: [0, 1], y: [24, 0], rotateX: [14, 0] }, { delay: stagger(0.09), type: "spring", stiffness: 180, damping: 20 });
    if (matchMedia("(hover: hover)").matches) {
      for (const el of picks) {
        el.style.transformStyle = "preserve-3d";
        el.addEventListener("pointermove", (e) => {
          if (round.classList.contains("revealed")) return;
          const r = el.getBoundingClientRect();
          const px = (e.clientX - r.left) / r.width - 0.5;
          const py = (e.clientY - r.top) / r.height - 0.5;
          animate(el, { rotateY: px * 7, rotateX: -py * 7 }, { type: "spring", stiffness: 220, damping: 20 });
        });
        el.addEventListener("pointerleave", () => animate(el, { rotateY: 0, rotateX: 0 }, { type: "spring", stiffness: 220, damping: 20 }));
      }
    }
  }

  const reveal = (chosen: HTMLButtonElement) => {
    if (round.classList.contains("revealed")) return;
    round.classList.add("revealed");
    picks.forEach((p) => {
      p.disabled = false;
      p.style.cursor = "default";
    });
    const right = chosen.dataset.pick === "odd";
    answer.hidden = false;
    answer.textContent = right
      ? `Yes. One page says ${unit(oddDays)}, and two pages say ${unit(commonDays)}. Same plan, same question.`
      : `Not that one. The odd one out says ${unit(oddDays)}; the other two say ${unit(commonDays)}. Same plan, same question.`;
    if (!reduced) {
      animate(answer, { opacity: [0, 1], y: [8, 0] }, { duration: 0.4 });
      const target = picks.find((p) => p.dataset.pick === "odd");
      if (target) animate(target, { scale: [1, 1.03, 1] }, { duration: 0.45 });
    }
  };

  picks.forEach((p) =>
    p.addEventListener("click", (e) => {
      if ((e.target as HTMLElement).closest("[data-stop]")) return;
      reveal(p);
    }),
  );
  root.querySelectorAll("[data-stop]").forEach((a) => a.addEventListener("click", (e) => e.stopPropagation()));
}
