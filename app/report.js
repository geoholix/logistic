// PDF report: map + link chart screenshots and the current analysis (route comparison, multi-stop,
// knowledge graph result, last AI assistant answer). jsPDF is loaded from the CDN on first use.

const JSPDF_URL = "https://cdn.jsdelivr.net/npm/jspdf@2.5.2/+esm";
const AUTOTABLE_URL = "https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.4/+esm";

const BRAND = [0, 121, 194];
const INK = [33, 33, 33];
const MUTED = [110, 110, 110];

// The standard PDF fonts only cover Latin-1 (WinAnsi): map the symbols the app uses, drop the rest
const SYMBOLS = { "→": "->", "←": "<-", "⇄": "<->", "≤": "<=", "≥": ">=", "₂": "2", "×": "x", "≈": "~", "✓": "v", "•": "-",
  "–": "-", "—": "-", "‘": "'", "’": "'", "“": '"', "”": '"', "…": "...", " ": " ", " ": " " };
const clean = (s) => String(s ?? "")
  .replace(/[→←⇄≤≥₂×≈✓•–—‘’“”…  ]/g, (c) => SYMBOLS[c])
  .replace(/[^\x00-\xFF]/g, "")
  .replace(/[ \t]+/g, " ")
  .trim();
const rgb = (hex) => {
  const n = parseInt(String(hex).replace("#", ""), 16);
  return Number.isFinite(n) ? [(n >> 16) & 255, (n >> 8) & 255, n & 255] : [136, 136, 136];
};
const stripMarkdown = (s) => String(s ?? "")
  .replace(/```[\s\S]*?```/g, "")
  .replace(/^#+\s*/gm, "")
  .replace(/\*\*(.*?)\*\*/g, "$1")
  .replace(/`([^`]*)`/g, "$1")
  .replace(/^\s*[-*]\s+/gm, "- ");

let libs;
async function loadLibs() {
  // The CDN's ESM build of jspdf-autotable wraps the CommonJS module: the function sits at default.default
  const fn = (...c) => c.find((f) => typeof f === "function");
  libs ??= Promise.all([import(JSPDF_URL), import(AUTOTABLE_URL)]).then(([j, a]) => {
    const out = { jsPDF: fn(j.jsPDF, j.default?.jsPDF, j.default), autoTable: fn(a.autoTable, a.default?.autoTable, a.default?.default, a.default) };
    if (!out.jsPDF || !out.autoTable) throw new Error("unexpected module format");
    return out;
  });
  return libs.catch((e) => {
    libs = null;
    throw new Error(`Could not load the PDF library (internet access to cdn.jsdelivr.net is needed): ${e.message}`);
  });
}

/** Screenshot of a map or link chart view as { url, w, h }, or null. */
export async function snapshot(view, width = 1600) {
  if (!view?.width || !view?.height) return null;
  try {
    const shot = await view.takeScreenshot({ format: "png", width: Math.min(width, view.width * 2) });
    return { url: shot.dataUrl, w: shot.data.width, h: shot.data.height };
  } catch (e) {
    console.warn("[report] screenshot", e);
    return null;
  }
}

/**
 * Build and download the PDF.
 * @param r report content, assembled by main.js:
 *   { title, subtitle, currencyNote, mapShot, chartShot, trip, routes, verdicts, routeNote, legs, legsTitle, corridor,
 *     multi: { title, description, depot, stops, vehicle, resultsEl }, graph: { title, counts, relations, cypher }, assistant }
 */
export async function buildReport(r) {
  const { jsPDF, autoTable } = await loadLibs();
  const doc = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const M = 14, CW = W - 2 * M, BOTTOM = H - 16;
  let y = M;

  const ensure = (h) => {
    if (y + h > BOTTOM) {
      doc.addPage();
      y = M;
    }
  };
  const heading = (text) => {
    ensure(14);
    y += 3;
    doc.setFont("helvetica", "bold").setFontSize(12.5).setTextColor(...BRAND);
    doc.text(clean(text), M, y);
    y += 1.8;
    doc.setDrawColor(...BRAND).setLineWidth(0.4).line(M, y, M + CW, y);
    y += 5;
  };
  const sub = (text) => {
    ensure(8);
    doc.setFont("helvetica", "bold").setFontSize(10).setTextColor(...INK);
    doc.text(clean(text), M, y);
    y += 5;
  };
  const para = (text, { size = 9, color = INK, style = "normal", font = "helvetica", gap = 2 } = {}) => {
    const t = clean(text);
    if (!t) return;
    doc.setFont(font, style).setFontSize(size).setTextColor(...color);
    const lh = size * 0.42;
    for (const line of doc.splitTextToSize(t, CW)) {
      ensure(lh + 1);
      doc.text(line, M, y);
      y += lh;
    }
    y += gap;
  };
  const lines = (text, opts) => String(text ?? "").split(/\n+/).forEach((l) => para(l, { gap: 0.8, ...opts }));
  const image = (shot, caption, maxH = 125) => {
    if (!shot) return para(`${caption}: not available (the view was hidden or empty).`, { color: MUTED });
    let w = CW, h = (shot.h / shot.w) * w;
    if (h > maxH) { h = maxH; w = (shot.w / shot.h) * h; }
    ensure(h + 8);
    doc.addImage(shot.url, "PNG", M + (CW - w) / 2, y, w, h, undefined, "FAST");
    doc.setDrawColor(200).setLineWidth(0.2).rect(M + (CW - w) / 2, y, w, h);
    y += h + 4;
    para(caption, { size: 8, color: MUTED });
  };
  const table = (head, body, opts = {}) => {
    if (!body.length) return;
    autoTable(doc, {
      startY: y, head: [head.map(clean)], body: body.map((row) => row.map((c) => (typeof c === "object" && c ? { ...c, content: clean(c.content) } : clean(c)))),
      margin: { left: M, right: M, bottom: 18 }, theme: "grid",
      styles: { font: "helvetica", fontSize: 8, cellPadding: 1.6, textColor: INK, lineColor: [215, 215, 215], lineWidth: 0.1, overflow: "linebreak" },
      headStyles: { fillColor: BRAND, textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [246, 248, 250] },
      ...opts,
    });
    y = doc.lastAutoTable.finalY + 5;
  };
  /** An HTML results block (multi-stop): tables become PDF tables, other text becomes paragraphs. */
  const htmlBlock = (el) => {
    for (const child of el.children) {
      const tbl = child.tagName === "TABLE" ? child : null;
      if (tbl) {
        const head = [...tbl.querySelectorAll("thead th")].map((th) => th.innerText);
        const body = [...tbl.querySelectorAll("tbody tr")].map((tr) => [...tr.children].map((td) => td.innerText.replace(/\s*\n\s*/g, " ")));
        table(head, body);
      } else if (child.classList.contains("stat-grid")) {
        table(["Measure", "Value"], [...child.querySelectorAll(".stat-card")].map((c) => [c.querySelector(".k")?.innerText ?? "", c.querySelector(".v")?.innerText ?? ""]));
      } else if (child.tagName === "OL") {
        [...child.querySelectorAll("li")].forEach((li, i) => para(`${i + 1}. ${li.innerText}`, { gap: 0.6 }));
        y += 2;
      } else {
        para(child.innerText, { size: child.classList.contains("small") ? 8 : 9, color: child.classList.contains("muted") ? MUTED : INK });
      }
    }
  };

  // ── Title block ──────────────────────────────────────────────────────────────
  doc.setFillColor(...BRAND).rect(0, 0, W, 26, "F");
  doc.setFont("helvetica", "bold").setFontSize(17).setTextColor(255);
  doc.text(clean(r.title), M, 12);
  doc.setFont("helvetica", "normal").setFontSize(9.5);
  doc.text(clean(r.subtitle), M, 19.5);
  y = 34;
  if (r.currencyNote) para(r.currencyNote, { size: 8.5, color: MUTED });

  // ── Map ───────────────────────────────────────────────────────────────────────
  heading("Map");
  image(r.mapShot, "Map view at the time of the report: compared routes, multi-stop results and graph facilities.");

  // ── Route comparison ──────────────────────────────────────────────────────────
  if (r.routes?.length) {
    heading("Route comparison");
    if (r.trip) table(["Trip", ""], r.trip, { showHead: false, columnStyles: { 0: { fontStyle: "bold", cellWidth: 38 } } });
    table(["", "Mode", "Chain", "km", "Hours", `Cost / ton`, "Total", "CO2 kg/t"],
      r.routes.map((x) => x.error
        ? [{ content: "", styles: { fillColor: rgb(x.color) } }, x.label + (x.dest ? ` (to ${x.dest})` : ""), { content: x.error, colSpan: 6, styles: { textColor: [190, 60, 30] } }]
        : [{ content: "", styles: { fillColor: rgb(x.color) } }, x.label + (x.dest ? ` (to ${x.dest})` : ""), x.chain, x.km, x.hours, x.cost, x.total, x.co2]),
      { columnStyles: { 0: { cellWidth: 3 }, 1: { cellWidth: 34 }, 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" } } });
    for (const v of r.verdicts ?? []) para(v, { size: 8.5 });
    if (r.directions?.length) {
      sub(r.directionsTitle ?? "Route directions");
      if (r.directionsSummary) para(r.directionsSummary, { size: 8.5 });
      if (r.routeShot) image(r.routeShot, "Selected route: arrows show the direction of travel; S = start, numbers = mode changes, E = arrival.");
      table(["#", "Step", "Place / segment", "Time and notes"], r.directions,
        { columnStyles: { 0: { cellWidth: 8, halign: "center", fontStyle: "bold" }, 1: { cellWidth: 46 }, 2: { cellWidth: 58 } } });
      if (r.directionsNote) para(r.directionsNote, { size: 7.5, color: MUTED });
    }
    if (r.legs?.length) {
      sub(r.legsTitle ?? "Route segments");
      table(["Mode", "From -> to", "km", "Hours", "Cost / ton"], r.legs, { columnStyles: { 0: { cellWidth: 22 }, 2: { halign: "right" }, 3: { halign: "right" }, 4: { halign: "right" } } });
    }
    if (r.corridor?.length) {
      sub(`Facilities along the route (knowledge graph) — ${r.corridor.length}`);
      table(["Facility", "Type", "At km", "Off route (km)"], r.corridor, { columnStyles: { 2: { halign: "right" }, 3: { halign: "right" } } });
    }
    if (r.routeNote) para(r.routeNote, { size: 7.5, color: MUTED });
  }

  // ── Multi-stop ────────────────────────────────────────────────────────────────
  if (r.multi) {
    heading(`Multi-stop analysis — ${r.multi.title}`);
    para(r.multi.description, { color: MUTED, size: 8.5 });
    table(["Setting", ""], [
      ...(r.multi.depot ? [["Depot / start", r.multi.depot]] : []),
      ["Stops / sites", String(r.multi.stops)],
      ["Vehicle", r.multi.vehicle ?? ""],
    ], { showHead: false, columnStyles: { 0: { fontStyle: "bold", cellWidth: 38 } } });
    htmlBlock(r.multi.resultsEl);
  }

  // ── Knowledge graph ───────────────────────────────────────────────────────────
  if (r.graph) {
    heading("Knowledge graph");
    if (r.graph.title) para(r.graph.title, { style: "bold" });
    image(r.chartShot, "Link chart: entities and relationships from the last graph query.", 115);
    if (r.graph.counts?.length) table(["Entity type", "Count"], r.graph.counts, { columnStyles: { 1: { halign: "right", cellWidth: 25 } } });
    if (r.graph.relations?.length) {
      sub(`Relationships${r.graph.moreRelations ? ` (first ${r.graph.relations.length} of ${r.graph.relations.length + r.graph.moreRelations})` : ""}`);
      table(["From", "Relationship", "To"], r.graph.relations, { columnStyles: { 1: { cellWidth: 52 } } });
    }
    if (r.graph.cypher) {
      sub("openCypher query");
      lines(r.graph.cypher, { font: "courier", size: 7.5, color: MUTED });
      y += 2;
    }
  }

  // ── AI assistant ──────────────────────────────────────────────────────────────
  if (r.assistant) {
    heading(r.assistant.heading ?? "AI assistant — last answer");
    if (r.assistant.question) para(`Question: ${r.assistant.question}`, { style: "italic", color: MUTED });
    lines(stripMarkdown(r.assistant.answer));
  }

  // ── Footer on every page ─────────────────────────────────────────────────────
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal").setFontSize(7.5).setTextColor(...MUTED);
    doc.text(clean("Multimodal Logistics Explorer · costs use assumed tariffs, not quotes"), M, H - 8);
    doc.text(`Page ${i} of ${n}`, W - M, H - 8, { align: "right" });
  }
  doc.save(r.fileName);
}
