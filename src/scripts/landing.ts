import { animate } from "motion";

// The opening sequence on the landing page. It plays once, in about two seconds, and then
// the page is still. With reduced motion the finished state is drawn at once.
const proof = document.querySelector<HTMLElement>("[data-proof]");
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;

function splitChars(el: HTMLElement): HTMLElement[] {
  const chars: HTMLElement[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? "";
      if (!text) return;
      const frag = document.createDocumentFragment();
      for (const ch of Array.from(text)) {
        const s = document.createElement("span");
        s.className = "ch";
        s.textContent = ch;
        frag.appendChild(s);
        chars.push(s);
      }
      node.parentNode?.replaceChild(frag, node);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      Array.from(node.childNodes).forEach(walk);
    }
  };
  Array.from(el.childNodes).forEach(walk);
  return chars;
}

interface Wire {
  d: string;
  a: [number, number];
  b: [number, number];
  badge: [number, number];
}

function geometry(root: HTMLElement, readA: HTMLElement, readB: HTMLElement): Wire {
  const pr = root.getBoundingClientRect();
  const a = readA.getBoundingClientRect();
  const b = readB.getBoundingClientRect();
  const ay = a.top + a.height / 2 - pr.top;
  const by = b.top + b.height / 2 - pr.top;
  if (Math.abs(ay - by) < 14) {
    const x1 = a.right - pr.left + 14;
    const x2 = b.left - pr.left - 14;
    return { d: `M ${x1} ${ay} L ${x2} ${by}`, a: [x1, ay], b: [x2, by], badge: [(x1 + x2) / 2, (ay + by) / 2] };
  }
  const x0 = 5;
  const x1 = a.left - pr.left - 10;
  const x2 = b.left - pr.left - 10;
  return { d: `M ${x1} ${ay} H ${x0} V ${by} H ${x2}`, a: [x1, ay], b: [x2, by], badge: [x0, (ay + by) / 2] };
}

function run(root: HTMLElement) {
  const quotes = Array.from(root.querySelectorAll<HTMLElement>("[data-type]"));
  const marks = Array.from(root.querySelectorAll<HTMLElement>(".hl"));
  const readings = Array.from(root.querySelectorAll<HTMLElement>("[data-reading]"));
  const svg = root.querySelector<SVGSVGElement>(".wire");
  const path = svg?.querySelector<SVGPathElement>("path");
  const dots = Array.from(svg?.querySelectorAll<SVGCircleElement>("circle") ?? []);
  const badge = root.querySelector<HTMLElement>(".neq");
  if (!svg || !path || readings.length < 2) return;

  const draw = () => {
    const g = geometry(root, readings[0], readings[1]);
    path.setAttribute("d", g.d);
    path.setAttribute("pathLength", "1");
    dots[0]?.setAttribute("cx", String(g.a[0]));
    dots[0]?.setAttribute("cy", String(g.a[1]));
    dots[1]?.setAttribute("cx", String(g.b[0]));
    dots[1]?.setAttribute("cy", String(g.b[1]));
    if (badge) {
      badge.style.left = `${g.badge[0]}px`;
      badge.style.top = `${g.badge[1]}px`;
    }
  };

  const settle = () => {
    root.classList.add("settled");
    document.documentElement.classList.remove("js");
    path.style.strokeDasharray = "";
    path.style.strokeDashoffset = "";
    draw();
  };

  window.addEventListener("resize", () => {
    if (root.classList.contains("settled")) draw();
  });

  if (reduced) {
    settle();
    return;
  }

  const ease = [0.22, 1, 0.36, 1] as const;
  const typeIn = quotes.map((q) => ({ q, chars: splitChars(q) }));
  quotes.forEach((q) => q.classList.add("ready"));
  typeIn.forEach(({ chars }) => {
    const per = Math.min(0.012, 0.85 / Math.max(chars.length, 1));
    chars.forEach((c, i) => {
      animate(c, { opacity: [0, 1] }, { duration: 0.06, delay: 0.1 + i * per });
    });
  });
  readings.forEach((r) => animate(r, { opacity: [0, 1], y: [8, 0] }, { duration: 0.5, ease }));

  // 1. The two numbers move toward each other and meet on the connector, then go back to their places.
  const side = Math.abs(readings[0].getBoundingClientRect().top - readings[1].getBoundingClientRect().top) < 14;
  setTimeout(() => {
    const d = side ? 26 : 14;
    animate(readings[0], side ? { x: [0, d, 0] } : { y: [0, d, 0] }, { duration: 0.7, ease });
    animate(readings[1], side ? { x: [0, -d, 0] } : { y: [0, -d, 0] }, { duration: 0.7, ease });
  }, 450);

  // 2. The red line draws between them and the not-equal sign lands where they met.
  draw();
  path.style.strokeDasharray = "1";
  path.style.strokeDashoffset = "1";
  svg.style.opacity = "1";
  dots.forEach((d) => (d.style.opacity = "0"));
  setTimeout(() => {
    animate(path, { strokeDashoffset: [1, 0] }, { duration: 0.5, ease: [0.65, 0, 0.35, 1] });
    dots.forEach((d, i) => animate(d, { opacity: [0, 1] }, { duration: 0.2, delay: i * 0.3 }));
  }, 750);
  if (badge) {
    animate(badge, { opacity: [0, 1] }, { duration: 0.35, delay: 1.2 });
  }

  // 3. Then the highlighter sweeps the first number, then the second.
  marks.forEach((m, i) => {
    animate(m, { backgroundSize: ["0% 100%", "100% 100%"] }, { duration: 0.38, delay: 1.55 + i * 0.22, ease });
  });
  setTimeout(settle, 2400);
}

if (proof) {
  if (document.fonts?.ready) {
    document.fonts.ready.then(() => run(proof), () => run(proof));
  } else run(proof);
}
