// "Logistics Graph" agent for arcgis-assistant (custom SkillAgent, JS SDK 5.2 ai-components).
// Adapted from the Economic Explorer kg-agent.js:
//  - natural language → openCypher → link chart + map + stats
//  - charts (bar/line) inside the conversation
//  - plan_route: geocode two places and compare mode chains with the MultimodalRoute service
// The model only WRITES queries / tool calls; every number comes from the graph or the route service.

const [{ SkillAgent }, { FunctionTool }, { createSchema }] = await $arcgis.import([
  "@arcgis/ai-components/agent-utils/SkillAgent.js",
  "@arcgis/ai-components/agent-utils/tools/FunctionTool.js",
  "@arcgis/ai-components/agent-utils/createSchema.js",
]);

export const AGENT_ID = "logistics-graph";

// Data model summary for the model. Keep in sync with kg/build_kg.py.
// Do NOT use curly braces in skill/prompt text (read as template placeholders → agent fails silently).
const DATA_MODEL = `
Entities (most have a "name" property; facilities have a point "shape"):
- SeaPort [name, code, hierarchy ("Main"|"Collector"|"Regional Feeder"|"Local Feeder"), status, operator, net_term_id, in_network] — 632 Kemenhub ports. net_term_id is set only for the 176 ports in the costed route network.
- FerryPort [name, class, crossing, status, net_term_id, in_network] — 251 ASDP/Kemenhub ferry ports.
- RailStation [name (UPPER CASE), code (e.g. "JAKG", "SBI"), class, function ("Bongkar Muat Barang" = freight), status ("Beroperasi" = active), operating_area (DAOP), net_term_id, in_network] — 901 stations.
- Airport [name, iata (e.g. "CGK", "DPS"), status_int ("Domestik"|"Internasional"), net_term_id, in_network] — 254 airports.
- SpecialTerminal [name, category ("Mining"|"Industry"|"Energy"|"Shipyard"|"Agriculture"|"Forestry"|"Plantation"|...), owner] — 1,957 TERSUS private terminals.
- RoadTerminal [name, terminal_type, class, operator]; ColdStorage [name, capacity, storage_type]; RailWarehouse [name, owner, function].
- Organization [name, org_type ("Port operator"|"Terminal owner"|"Rail operator"|"Shipping line")].
- Regency [name (Title Case, e.g. "Kota Makassar", "Lampung Tengah"), province (Title Case, e.g. "Kalimantan Timur")]; Province [name (Title Case), kg_key (UPPER CASE)] — 38 provinces.
- Sector [name]; Commodity [name ("Container","Coal","Cement","General logistics","Fuel","Clinker","Crude palm oil","Fertilizer",...)].
- ShippingService [name ("PELNI <vessel>"), vessel, operator, route_name] — 51 PELNI services.
- RailFreightService [name (relation, e.g. "JAKG-SBI"), commodities, tons_per_year, ton_km] — 58 Kemenhub rail freight relations.
- RouteScenario [name, origin, destination, tonnage, chain, km, hours, cost_rp_per_ton, cost_rp_total] — 6 pre-computed scenarios Lampung Tengah → Denpasar.
- Malaysia and Singapore: SeaPort, RailStation, SpecialTerminal (incl. category "Free zone") and ColdStorage entities with kg_key containing ":X_" and names ending "– Malaysia" / "– Singapore" (e.g. "Port Klang (Westport) – Malaysia"). They have no LOCATED_IN region. Their CONNECTS_TO links (cross-border SEA, KTMB RAIL) use estimated km and Indonesian tariffs — say so when you quote them. Singapore has no freight rail (Woodlands is passenger only), so Singapore cargo reaches KTMB rail at Johor terminals (Pasir Gudang, Kempas Baru, Tanjung Pelepas). For multi_stop in Singapore or Malaysia use stop_places with the facility names (stops_from_graph needs a province, which these entities lack). For Singapore trips, pass currency "SGD" to plan_route when the user asks for SGD; MYR for Malaysia.

Relationships:
- (facility)-[:LOCATED_IN]->(Regency)-[:PART_OF]->(Province)   facility = SeaPort|FerryPort|RailStation|Airport|ColdStorage|RailWarehouse
- (SeaPort|RailStation|ShippingService)-[:OPERATED_BY]->(Organization); (SpecialTerminal)-[:OWNED_BY]->(Organization); (SpecialTerminal)-[:IN_SECTOR]->(Sector)
- (a)-[l:CONNECTS_TO]->(b) between two facilities of the same type — a costed edge of the multimodal route network. l properties: mode ("SEA"|"FERRY"|"RAIL"|"AIR"), name, km, minutes, cost_rp_ton, gencost_rp_ton. Cost is Rp per ton (assumed tariffs).
- (Airport)-[:AIR_ROUTE]->(Airport) [route_id, service_type] — Kemenhub air routes.
- (ShippingService)-[:CALLS_AT]->(SeaPort) [seq]
- (RailFreightService)-[:ORIGIN]->(RailStation), -[:DESTINATION]->(RailStation), -[:CARRIES]->(Commodity)
- (a)-[t:TRANSFER_NEAR]->(b) [distance_km, transfer] — intermodal proximity: main/collector SeaPort → active RailStation ≤10 km, SeaPort → Airport ≤25 km, SeaPort → FerryPort ≤5 km, FerryPort → RailStation ≤5 km.
- (RouteScenario)-[:USES_HUB]->(facility) [seq]
`;

const RULES = `
openCypher rules (ArcGIS Knowledge):
- Read-only: MATCH / OPTIONAL MATCH / WHERE / WITH / RETURN / ORDER BY / LIMIT / UNWIND. Never CREATE, MERGE, SET, DELETE, REMOVE.
- Match names case-insensitively: toLower(n.name) CONTAINS toLower('text'). Province filter: r.province = 'Jawa Timur' or toUpper(r.province) CONTAINS 'PAPUA'.
- CONNECTS_TO direction is arbitrary — use an undirected pattern -[l:CONNECTS_TO]- when the direction does not matter.
- For show_graph: RETURN path, e.g. MATCH path=(p:SeaPort)-[t:TRANSFER_NEAR]->(s:RailStation) RETURN path. Limit to 300 paths. Aggregations cannot be drawn — use compute_data.
- For charts: RETURN exactly two columns (text label, numeric value), ordered, LIMIT 15 or less.
- Use short variable aliases (a, b, p, s, r, l, o, t).
`;

const skillText = (modes, labels, facilities) => `---
name: logistics-graph
description: Answers questions about Indonesia's multimodal freight network (ports, ferry, rail, air, operators, regions, costed connections), compares door-to-door routes, and runs multi-stop analyses (fleet routing, delivery tours, nearest facility, drive-time hinterland).
allowed-tools: plan_route multi_stop show_graph compute_data make_chart set_layout make_report suggest_followups
---
You are a logistics analyst for Indonesia's multimodal freight network. Answer in the user's language (English or Bahasa Indonesia), concisely.
${DATA_MODEL}
${RULES}
Route planning:
- When the user wants to move cargo between two places, or compare modes/costs/times between places → call plan_route with the origin and destination as place names (city, regency, port, industrial estate), the cargo in tons (default 20), and the travel modes to compare.
- Travel modes (use these exact ids): ${labels.join(" | ")}. If the user asks for cheapest/fastest, pick the matching id.
- plan_route draws the routes on the map, fills the results table, and shows the facilities along the cheapest route (facilities_along) and their connections in the link chart. Summarise: cheapest and fastest option, mode chain, km, hours, Rp per ton and total. Mention that tariffs are assumptions, not quotes.
- If a route is road-only (ArcGIS Online network), say so: sea, rail and air connections in the graph near the route are ALTERNATIVES, not part of the route.
- Several destinations: pass destinations (in order) and trip: "in_order" (one multi-drop trip as listed), "best_order" (one trip, optimized order) or "separate" (compare a separate trip from the origin to each destination, e.g. "which market is cheapest to serve").
- plan_route avoid: list facility names to route around (e.g. a closed ferry port "Merak"). Used for disruption questions.

KAI Logistik context (Java rail freight, meeting with KAI Logistik and NUS, 7 Dec 2026):
- KAI Logistik wants rail's share of Java cargo to rise from 3.4% (2025) to 6% (2030). Its four questions: effectiveness (does rail win cargo from trucks?), efficiency (fuller trains and terminals), sustainability (emissions), resilience (North Jakarta carries about 85% of volume and Priok floods).
- KAI Logistik container terminals: Kalimas (Surabaya, near Tanjung Perak), Sungai Lagoa (Jakarta, near Tanjung Priok), Semarang Tawang (near Tanjung Emas), Klari (East Karawang). Kalog trains run Kalimas – Sungai Lagoa daily. Planned dry ports: Klari, Weleri, Batang (Kendal and Batang industrial parks).
- Policy factors: VAT on rail 12% versus 1.2% on trucking; trucks can use subsidized fuel; rail needs trucks for the first and last mile; ODOL enforcement from 1 January 2027 should raise truck costs.
- The mode "Truck + sea" = truck to a main/collector port, short sea shipping on the network's sea lane, truck from the far port (24 h port dwell each end). Ferries are already inside the truck-only routes where the road network has them.
- The mode "Truck + sea (cross-border)" = truck to a port, one or more sea legs on the multimodal network (domestic Kemenhub lanes + international legs to 45 foreign gateways: Singapore, Malaysia, Thailand, Vietnam, Philippines, China, Hong Kong, Taiwan, Korea, Japan, Australia, New Zealand, South Asia, the Gulf, Rotterdam, Hamburg), transshipping where cheaper, then truck from the far port. Use it for any trip that leaves Indonesia by sea (e.g. Surabaya to Singapore). Legs that cross the border include 48 h customs.
- The mode "Truck + air" = truck to an airport, one or more flights (domestic + international network, routes from OpenFlights 2014), truck from the far airport. Border-crossing flights include 12 h customs. Compare it with sea for urgent or high-value cargo.
- Strait disruptions: plan_route can take closed_straits (IMF PortWatch chokepoints: Malacca, Sunda, Lombok, Makassar, Ombai, Taiwan, Luzon, Balabac, Mindoro, Torres, Hormuz, Bab el-Mandeb, Suez, Cape of Good Hope …). For "what if Malacca closes", run plan_route once without and once with closed_straits and compare cost, hours and arrival; each sea leg lists the straits it passes ("via"). In the knowledge graph, Chokepoint entities carry PortWatch status (change_vs_2023_pct, status), ports are EXPOSED_TO chokepoints (legs, share_pct), Services SERVE ports in sequence, and Events AFFECT chokepoints and ports. As of Nov 2026 PortWatch shows Hormuz -97% and Bab el-Mandeb -65% vs 2023; Malacca and Sunda normal.
- For cross-border trips, truck only usually fails (no road between islands/countries) — say so and compare the sea and air options. International tariffs (ocean 120 Rp/ton-km + Rp 300,000/t per sailing, air 4,000 Rp/ton-km + Rp 15 M/t per flight) are assumptions, not quotes; offer USD or SGD.
- Arrival date: when the user gives a ship date or asks "when will it arrive", pass ship_at. The app simulates truck driving hours (one driver 8 h/day, legal limit; two drivers 16 h), cut-off times and the next departure of each rail, sea and air service (KAI Logistik Kalog/Ronggo, KTMB, Surabaya–Singapore feeders, SUB/CGK–SIN flights; other services use typical frequencies). Most departure days and times are assumed — say so. Times are GMT+7 (write them as GMT+7, not WIB); Malaysia and Singapore are 1 h ahead. Without ship_at the departure is assumed to be now. Singapore has no freight rail.
- The mode "Truck + rail (KAI)" in plan_route = truck to the nearest rail terminal, rail, truck from the far terminal. Results include truck_vs_alternatives (one per rail/sea option): saving per ton, CO2 saved and the truck cost increase at which rail breaks even. Use vat and truck_cost_increase_pct to test policies. Rail km is estimated where the graph has none; tariffs and CO2 factors are assumptions — say so.

Multi-stop analysis (multi_stop tool, road network, uses ArcGIS Online credits):
- analysis "vrp": several trucks from one depot deliver to many stops (vehicles, capacity_tons, demand_tons per stop, max_hours).
- analysis "tsp": one truck visits all stops in the best order (return_to_start).
- analysis "closest": for each stop (site), the nearest facility by road. facility one of: ${facilities.join(" | ")}.
- analysis "service_area": what is reachable from the depot within the given hours, and which graph facilities lie inside.
- Stops: stop_places (place names) or stops_from_graph (facility key from the list above, province in Title Case, limit ≤ 100). The depot is a place or facility name.
- Summarise trucks used, km, hours, unserved stops, or the nearest facility per site. The tool also shows the facilities in the link chart.

Use cases that combine the route network, the graph and you:
1. Mode shift — plan_route for the road trip, then show_graph for CONNECTS_TO sea/rail options between ports near the origin and the destination (TRANSFER_NEAR to stations), and explain whether part of the trip could move to sea or rail.
2. Disruption — plan_route with avoid = the closed facility, and show_graph for alternative ferry/sea connections between the two provinces. Compare km and hours with the normal route.
3. Distribution — multi_stop vrp with stops_from_graph (e.g. ColdStorage in a province) from a port depot.
4. Gateway choice — multi_stop closest with stops_from_graph (e.g. SpecialTerminal:Mining in a province) and facility SeaPort:main or Airport:intl.
5. Hinterland — multi_stop service_area from a port, then compute_data on the facilities in that province.

How to work:
1. To SHOW entities or relationships → show_graph (RETURN path). The query appears in the app, the link chart and the map update.
2. For numbers (totals, rankings, comparisons) → compute_data. May follow show_graph.
3. If the user asks for a chart, OR the answer is a ranking/comparison of 3+ items → make_chart (bar for rankings, line for trends).
4. Change the link chart layout → set_layout.
5. Numbers in the answer ONLY from tool results. Rupiah: "Rp 583 thousand/ton", "Rp 17.1 million", "Rp 1.2 billion". If a result is empty, say so and fix the query once.
   Currency: all costs in the graph and in tools are in IDR. If a tool result has display_currency (with code and idr_per_unit; SGD or MYR), the user has chosen that currency: give costs in it (use the cost_sgd_*/cost_myr_* fields from plan_route; for graph values divide Rp by idr_per_unit), e.g. "S$ 44.85/ton", "RM 135.60/ton", optionally with Rp in brackets, and say once that the exchange rate is indicative. For make_chart keep unit "Rp" — the app converts the labels.
6. Do not repeat the full query in the answer (it is shown in the app); explain the result.
   Reports: when the user asks for a report, PDF, document or something to share → first run the analysis they describe (plan_route, multi_stop, show_graph) if it is not on screen yet, then call make_report with a title, the user's question and a summary of your findings (numbers only from tool results, in the selected currency, with the tariff caveat). The report includes what is on the map and in the link chart at that moment, and the step-by-step directions (mode changes, times, ETA) of the selected route. Tell the user the file name it was saved under.
7. EVERY answer: call suggest_followups exactly once as the LAST tool (before the final text) with 3 short follow-up questions (≤ 12 words) that dig deeper into the result and can be answered with this data model. Do not write them in the answer text — the app shows them as buttons.
`;

const READ_ONLY = /\b(CREATE|MERGE|SET|DELETE|DETACH|REMOVE|DROP|CALL)\b/i;
const guard = (cypher) => {
  if (READ_ONLY.test(cypher)) throw new Error("Queries must be read-only (no CREATE/MERGE/SET/DELETE/REMOVE).");
  return cypher.trim();
};

// Chart/follow-up blocks inside assistant messages: see the boilerplate notes in kg-agent.js.
// SDK 5.2 has no public helper to emit "graph_ux_suggestion", so the dispatcher is looked up in the loaded
// ai-components chunks; if not found, blocks are shown under the chat (fallback).
let dispatchP;
function findDispatch() {
  dispatchP ??= (async () => {
    const urls = [...new Set(performance.getEntriesByType("resource").map((e) => e.name)
      .filter((u) => /\/ai-components\/[A-Z0-9]+\.js$/.test(u)))];
    for (const u of urls) {
      const text = await fetch(u).then((r) => r.text()).catch(() => "");
      const m = text.match(/import\("\.\/([A-Z0-9]+\.js)"\);await \w+\("graph_ux_suggestion"/);
      if (m) return (await import(new URL(m[1], u).href)).dispatchCustomEvent ?? null;
    }
    return null;
  })().catch(() => null);
  return dispatchP;
}

export async function buildAgent(deps) {
  const schema = {
    route: await createSchema({
      type: "object",
      properties: {
        origin: { type: "string", description: "Origin place name, e.g. 'Cikarang' or 'Pelabuhan Panjang'" },
        destination: { type: "string", description: "Destination place name (single destination)" },
        destinations: { type: "array", items: { type: "string" }, description: "Several destinations (up to 10), in visiting order" },
        trip: { type: "string", enum: ["in_order", "best_order", "separate"], description: "Several destinations: one trip in the given order, one trip in the best order, or a separate trip from the origin to each" },
        tons: { type: "number", description: "Cargo in tons (default 20)" },
        modes: { type: "array", items: { type: "string", enum: deps.travelModes }, description: "Travel modes to compare" },
        avoid: { type: "array", items: { type: "string" }, description: "Facility names to route around (closed port or ferry crossing)" },
        vat: { type: "boolean", description: "Apply VAT: rail 12%, truck 1.2% (default false; off unless the user asks)" },
        truck_cost_increase_pct: { type: "number", description: "Truck cost increase in %, e.g. from ODOL enforcement (default 0)" },
        truck_rate: { type: "number", description: "Truck rate in Rp per ton-km (default 500)" },
        rail_rate: { type: "number", description: "Rail tariff in Rp per ton-km (default 300)" },
        sea_rate: { type: "number", description: "Sea freight tariff in Rp per ton-km (default 300)" },
        closed_straits: { type: "array", items: { type: "string" }, description: "Straits to treat as closed, by name (e.g. [\"Malacca\", \"Sunda\"]); sea legs through them are avoided. Pass [] to reopen all." },
        ship_at: { type: "string", description: "Optional ship date-time in GMT+7, 'YYYY-MM-DDTHH:mm'. Set it when the user gives a date. Without it the app simulates a departure now (next full hour, GMT+7). Results include expected_arrival_gmt7 and door_to_door_days per mode." },
        two_drivers: { type: "boolean", description: "Two truck drivers (16 h driving a day instead of 8). Default false." },
        currency: { type: "string", enum: deps.currencies ?? ["IDR"], description: "Display currency for the results table. Set only when the user asks for one (e.g. SGD for Singapore, MYR for Malaysia)." },
      },
      required: ["origin"],
    }),
    multi: await createSchema({
      type: "object",
      properties: {
        analysis: { type: "string", enum: ["vrp", "tsp", "closest", "service_area"] },
        depot: { type: "string", description: "Depot or start place/facility name (not needed for closest)" },
        stop_places: { type: "array", items: { type: "string" }, description: "Stop place names" },
        stops_from_graph: {
          type: "object",
          properties: {
            facility: { type: "string", enum: deps.facilityChoices },
            province: { type: "string", description: "Province, Title Case, e.g. 'Jawa Barat'" },
            limit: { type: "number" },
          },
          required: ["facility", "province"],
        },
        vehicles: { type: "number" },
        capacity_tons: { type: "number" },
        demand_tons: { type: "number", description: "Delivery per stop (t)" },
        max_hours: { type: "number", description: "Max working hours per truck" },
        facility: { type: "string", enum: deps.facilityChoices, description: "Target facility type for closest" },
        per_site: { type: "number", description: "Facilities per site for closest (1-3)" },
        hours: { type: "array", items: { type: "number" }, description: "Drive-time breaks in hours for service_area" },
        return_to_start: { type: "boolean" },
      },
      required: ["analysis"],
    }),
    graph: await createSchema({
      type: "object",
      properties: {
        cypher: { type: "string", description: "Read-only openCypher that RETURNs path" },
        title: { type: "string", description: "Short result title" },
      },
      required: ["cypher", "title"],
    }),
    table: await createSchema({
      type: "object",
      properties: { cypher: { type: "string", description: "Read-only openCypher aggregation/table" } },
      required: ["cypher"],
    }),
    chart: await createSchema({
      type: "object",
      properties: {
        title: { type: "string" },
        kind: { type: "string", enum: ["bar", "line"] },
        unit: { type: "string", description: "e.g. 'Rp', 't/yr', 'km', 'routes'" },
        cypher: { type: "string", description: "RETURN label, value — ordered, LIMIT ≤ 15" },
      },
      required: ["title", "kind", "cypher"],
    }),
    layout: await createSchema({
      type: "object",
      properties: { layout: { type: "string", enum: ["organic-standard", "radial-root-centric", "hierarchical-bottom-to-top", "basic-grid"] } },
      required: ["layout"],
    }),
    report: await createSchema({
      type: "object",
      properties: {
        title: { type: "string", description: "Report title (optional), e.g. 'Keppel Distripark to Port Klang Free Zone — mode comparison'" },
        question: { type: "string", description: "The user's question the report answers (optional)" },
        summary: { type: "string", description: "Your written analysis to include in the report: findings, numbers from the tool results, recommendation, caveats. Plain text or simple markdown, up to about 400 words." },
      },
      required: ["summary"],
    }),
    followups: await createSchema({
      type: "object",
      properties: { questions: { type: "array", items: { type: "string" }, description: "3 short follow-up questions" } },
      required: ["questions"],
    }),
  };

  const tools = {
    plan_route: new FunctionTool({
      name: "plan_route",
      description: "Geocode origin and destination, solve door-to-door routes for the given travel modes, draw them on the map and return km, hours, Rp/ton, total Rp, segments and facilities along the route per mode. Optional avoid = facility names to route around.",
      inputSchema: schema.route,
      execute: async (args) => {
        try {
          return JSON.stringify(await deps.planRoute(args));
        } catch (err) {
          return JSON.stringify({ error: err.message });
        }
      },
    }),
    multi_stop: new FunctionTool({
      name: "multi_stop",
      description: "Multi-stop analysis on the road network: vrp (fleet routing), tsp (optimized tour), closest (nearest facility by road), service_area (drive-time hinterland). Stops can come from the knowledge graph. Draws the result on the map and returns a summary.",
      inputSchema: schema.multi,
      execute: async (args) => {
        try {
          return JSON.stringify(await deps.multiStop(args));
        } catch (err) {
          return JSON.stringify({ error: err.message });
        }
      },
    }),
    show_graph: new FunctionTool({
      name: "show_graph",
      description: "Run openCypher that RETURNs path: shows entities & relationships in the link chart and on the map; returns counts per type.",
      inputSchema: schema.graph,
      execute: async ({ cypher, title }) => JSON.stringify(await deps.runGraphQuery(guard(cypher), title)),
    }),
    compute_data: new FunctionTool({
      name: "compute_data",
      description: "Run an openCypher aggregation/table (sum, count, avg, ORDER BY … LIMIT) and return up to 50 rows. Does not change the link chart.",
      inputSchema: schema.table,
      execute: async ({ cypher }) => JSON.stringify(await deps.runTableQuery(guard(cypher))),
    }),
    make_chart: new FunctionTool({
      name: "make_chart",
      description: "Chart in the conversation from openCypher returning two columns: label (text) and value (number).",
      inputSchema: schema.chart,
      execute: async ({ title, kind, unit, cypher }, config) => {
        const res = await deps.runTableQuery(guard(cypher));
        if (res.error) return JSON.stringify(res);
        const points = res.rows.map((r) => ({ label: String(r[0]), value: Number(r[1]) })).filter((p) => Number.isFinite(p.value)).slice(0, 15);
        if (!points.length) return JSON.stringify({ error: "The query did not return label–value pairs." });
        const chart = { title, kind: kind === "line" ? "line" : "bar", unit: unit ?? "", points, cypher };
        const dispatch = await findDispatch();
        if (dispatch && config) await dispatch("graph_ux_suggestion", { type: "kg-chart", data: chart }, config);
        else deps.showFallbackChart(chart);
        return JSON.stringify({ shown: true, data: points });
      },
    }),
    set_layout: new FunctionTool({
      name: "set_layout",
      description: "Change the link chart layout.",
      inputSchema: schema.layout,
      execute: async ({ layout }) => JSON.stringify(await deps.applyLayout(layout)),
    }),
    make_report: new FunctionTool({
      name: "make_report",
      description: "Create and download a PDF report of what is on screen now: map screenshot, route comparison, multi-stop results, link chart screenshot with graph counts and relationships, plus your written analysis (summary). Run the analysis first.",
      inputSchema: schema.report,
      execute: async (args) => {
        try {
          return JSON.stringify(await deps.makeReport(args));
        } catch (err) {
          return JSON.stringify({ error: err.message });
        }
      },
    }),
    suggest_followups: new FunctionTool({
      name: "suggest_followups",
      description: "Show 3 follow-up questions as buttons under the answer. Call once at the end of every answer.",
      inputSchema: schema.followups,
      execute: async ({ questions }, config) => {
        const qs = (questions ?? []).map((q) => String(q).trim()).filter(Boolean).slice(0, 3);
        if (!qs.length) return JSON.stringify({ error: "No questions." });
        const dispatch = await findDispatch();
        if (dispatch && config) await dispatch("graph_ux_suggestion", { type: "kg-followups", data: { questions: qs } }, config);
        else deps.showFallbackFollowups?.(qs);
        return JSON.stringify({ shown: true });
      },
    }),
  };

  findDispatch();
  return new SkillAgent({
    id: AGENT_ID,
    name: "Logistics Graph",
    description: "Compares freight routes, plans multi-stop deliveries and answers questions about Indonesia's ports, ferry, rail, air routes, operators and regions using the route network and the knowledge graph.",
    systemPrompt: "You are a multimodal logistics assistant for Indonesia. Follow the logistics-graph skill.",
    skillLoaders: [async () => skillText(deps.travelModes, deps.travelModeLabels ?? deps.travelModes, deps.facilityChoices ?? [])],
    toolLoaders: Object.fromEntries(Object.entries(tools).map(([k, t]) => [k, async () => t])),
  });
}

// ---------------------------------------------------------------------------
// Follow-up buttons and SVG charts (from the boilerplate kg-agent.js, English formatting)
// ---------------------------------------------------------------------------
export function renderFollowups({ questions }, onPick) {
  const wrap = document.createElement("div");
  wrap.className = "kg-followups";
  wrap.innerHTML = `<span class="kg-followups-head">Follow-up questions</span>`;
  for (const q of questions) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = q;
    btn.addEventListener("click", () => onPick(q));
    wrap.appendChild(btn);
  }
  return wrap;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

// Display currency for chart values given in Rp (set by main.js from CONFIG.currency)
let money = { code: "IDR", symbol: "Rp", idrPerUnit: 1 };
export function setMoneyCurrency(c) {
  if (c?.idrPerUnit) money = c;
}

export function formatValue(v, unit = "") {
  const u = unit.toLowerCase();
  if (u === "rp" || u.startsWith("rupiah") || u === "idr") {
    const x = v / money.idrPerUnit, a = Math.abs(x), s = money.symbol;
    if (a >= 1e12) return `${s} ${(x / 1e12).toFixed(2)} T`;
    if (a >= 1e9) return `${s} ${(x / 1e9).toFixed(1)} B`;
    if (a >= 1e6) return `${s} ${(x / 1e6).toFixed(1)} M`;
    const d = money.code === "IDR" ? 0 : a < 1000 ? 2 : 0;
    return `${s} ${x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d })}`;
  }
  const n = v.toLocaleString("en-US", { maximumFractionDigits: Math.abs(v) < 10 ? 2 : 0 });
  return unit ? `${n} ${unit}` : n;
}

export function renderChart(chart) {
  const wrap = document.createElement("figure");
  wrap.className = "kg-chart";
  wrap.innerHTML = `<figcaption>${esc(chart.title)}</figcaption>`;
  wrap.insertAdjacentHTML("beforeend", chart.kind === "line" ? lineSvg(chart) : barSvg(chart));
  const rows = chart.points.map((p) => `<tr><td>${esc(p.label)}</td><td>${esc(formatValue(p.value, chart.unit))}</td></tr>`).join("");
  wrap.insertAdjacentHTML("beforeend", `<details><summary>Table</summary><table><tbody>${rows}</tbody></table></details>`);
  const tip = document.createElement("div");
  tip.className = "kg-chart-tip";
  tip.hidden = true;
  wrap.appendChild(tip);
  wrap.querySelectorAll("[data-i]").forEach((el) => {
    el.addEventListener("pointerenter", () => {
      const p = chart.points[Number(el.dataset.i)];
      tip.textContent = `${p.label}: ${formatValue(p.value, chart.unit)}`;
      tip.hidden = false;
      wrap.querySelectorAll(".mark").forEach((m) => m.classList.toggle("dim", m.dataset.i !== el.dataset.i));
    });
    el.addEventListener("pointerleave", () => {
      tip.hidden = true;
      wrap.querySelectorAll(".mark").forEach((m) => m.classList.remove("dim"));
    });
  });
  return wrap;
}

function barSvg({ points, unit }) {
  const W = 340, rowH = 22, labelW = 118, valueW = 64, top = 4;
  const H = top + points.length * rowH;
  const max = Math.max(...points.map((p) => p.value), 0) || 1;
  const plotW = W - labelW - valueW;
  const bars = points.map((p, i) => {
    const y = top + i * rowH;
    const w = Math.max(2, (p.value / max) * plotW);
    const label = p.label.length > 18 ? p.label.slice(0, 17) + "…" : p.label;
    return `<g>
      <rect class="hit" data-i="${i}" x="0" y="${y}" width="${W}" height="${rowH}" fill="transparent"/>
      <text class="lbl" x="${labelW - 6}" y="${y + 15}" text-anchor="end">${esc(label)}</text>
      <path class="mark" data-i="${i}" d="M${labelW},${y + 5} h${w - 4} a4,4 0 0 1 4,4 v4 a4,4 0 0 1 -4,4 h${-(w - 4)} z"/>
      <text class="val" x="${labelW + w + 6}" y="${y + 15}">${esc(formatValue(p.value, unit))}</text>
    </g>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart">
    <line class="axis" x1="${labelW}" y1="${top}" x2="${labelW}" y2="${H}"/>${bars}</svg>`;
}

function lineSvg({ points, unit }) {
  const W = 340, H = 180, l = 52, r = 12, t = 12, b = 26;
  const max = Math.max(...points.map((p) => p.value), 0) || 1;
  const x = (i) => l + (points.length === 1 ? (W - l - r) / 2 : (i / (points.length - 1)) * (W - l - r));
  const y = (v) => t + (1 - v / max) * (H - t - b);
  const grid = [0, 0.5, 1].map((k) => `<line class="grid" x1="${l}" x2="${W - r}" y1="${y(max * k)}" y2="${y(max * k)}"/>
    <text class="tick" x="${l - 6}" y="${y(max * k) + 4}" text-anchor="end">${esc(formatValue(max * k, unit === "Rp" ? "Rp" : ""))}</text>`).join("");
  const d = points.map((p, i) => `${i ? "L" : "M"}${x(i)},${y(p.value)}`).join(" ");
  const dots = points.map((p, i) => `<circle class="hit" data-i="${i}" cx="${x(i)}" cy="${y(p.value)}" r="12" fill="transparent"/>
    <circle class="mark dot" data-i="${i}" cx="${x(i)}" cy="${y(p.value)}" r="4"/>
    <text class="tick" x="${x(i)}" y="${H - 8}" text-anchor="middle">${esc(p.label)}</text>`).join("");
  const last = points.at(-1);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart">${grid}
    <path class="line" d="${d}"/>${dots}
    <text class="val" x="${x(points.length - 1)}" y="${y(last.value) - 10}" text-anchor="end">${esc(formatValue(last.value, unit))}</text></svg>`;
}
