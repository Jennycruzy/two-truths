import { animate } from "motion";

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const root = document.documentElement;

// Theme switcher: the choice is kept in this browser only.
function currentTheme(): string {
  return root.getAttribute("data-theme") ?? "midnight";
}

function syncSwitch(): void {
  const active = currentTheme();
  document.querySelectorAll<HTMLButtonElement>("[data-theme-set]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.themeSet === active));
  });
}

document.querySelectorAll<HTMLButtonElement>("[data-theme-set]").forEach((b) => {
  b.addEventListener("click", () => {
    const next = b.dataset.themeSet ?? "midnight";
    if (next === "midnight") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", next);
    try {
      localStorage.setItem("tt-theme", next);
    } catch {
      /* storage can be blocked; the theme still applies for this visit */
    }
    syncSwitch();
  });
});
syncSwitch();

// Cards: a soft glow that follows the pointer (set as CSS variables, drawn in CSS).
document.querySelectorAll<HTMLElement>(".card").forEach((card) => {
  card.addEventListener("pointermove", (e) => {
    const r = card.getBoundingClientRect();
    card.style.setProperty("--mx", `${e.clientX - r.left}px`);
    card.style.setProperty("--my", `${e.clientY - r.top}px`);
  });
});

// Primary buttons lean toward the pointer with a spring, and settle back on leave.
if (!reduced && matchMedia("(hover: hover)").matches) {
  document.querySelectorAll<HTMLElement>("[data-magnetic]").forEach((el) => {
    const spring = { type: "spring", stiffness: 260, damping: 18, mass: 0.6 } as const;
    el.addEventListener("pointermove", (e) => {
      const r = el.getBoundingClientRect();
      const dx = (e.clientX - (r.left + r.width / 2)) / r.width;
      const dy = (e.clientY - (r.top + r.height / 2)) / r.height;
      animate(el, { "--bx": `${(dx * 12).toFixed(2)}px`, "--by": `${(dy * 8).toFixed(2)}px` } as never, spring);
    });
    el.addEventListener("pointerleave", () => {
      animate(el, { "--bx": "0px", "--by": "0px" } as never, spring);
    });
  });
}

// The sticky header's height, so anything scrolled into view stops below it (see scroll-padding in ui.css).
(() => {
  const header = document.querySelector<HTMLElement>(".site-header");
  if (!header) return;
  const set = () => document.documentElement.style.setProperty("--header-h", `${header.offsetHeight}px`);
  set();
  window.addEventListener("resize", set);
  if ("ResizeObserver" in window) new ResizeObserver(set).observe(header);
})();
