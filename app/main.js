// ---- loading screen -----------------------------------------------------------
const loading = (() => {
  const el = document.getElementById("app-loading");
  const step = document.getElementById("app-loading-step");
  const bar = document.getElementById("app-loading-progress");
  let done = false;
  const hide = () => {
    if (done || !el) return;
    done = true;
    el.classList.add("done");
    setTimeout(() => el.remove(), 600);
  };
  // Never leave the user stuck behind the screen (slow service or an error during start-up)
  setTimeout(() => { if (!done) { step.textContent = "Some services are still loading…"; setTimeout(hide, 2500); } }, 45000);
  window.addEventListener("error", () => setTimeout(hide, 1500));
  window.addEventListener("unhandledrejection", () => setTimeout(hide, 1500));
  return { step: (text, pct) => { if (step) step.textContent = text; if (bar && pct != null) bar.style.width = `${pct}%`; }, hide };
})();
loading.step("Loading map and UI components…", 10);
// Multimodal Logistics Explorer
//  Route planner (GP web tool MultimodalRoute, travel modes T1–T6) + logistics knowledge graph
//  (ArcGIS Knowledge: map, link chart, openCypher) + AI assistant (custom SkillAgent).
//  Patterns follow the Economic Explorer boilerplate (knowledge.js / kg-agent.js / server.mjs).
const CONFIG = window.APP_CONFIG;
const KG = CONFIG.knowledgeGraph;
const RS = CONFIG.routeService;

const [esriConfig, KGModule, KnowledgeGraphLayer, LinkChartLayer, GraphicsLayer, Graphic, esriRequest, locator,
  routeRest, RouteParameters, FeatureSet, networkService, reactiveUtils, webMercatorUtils] =
  await $arcgis.import([
    "@arcgis/core/config.js",
    "@arcgis/core/rest/knowledgeGraphService.js",
    "@arcgis/core/layers/KnowledgeGraphLayer.js",
    "@arcgis/core/layers/LinkChartLayer.js",
    "@arcgis/core/layers/GraphicsLayer.js",
    "@arcgis/core/Graphic.js",
    "@arcgis/core/request.js",
    "@arcgis/core/rest/locator.js",
    "@arcgis/core/rest/route.js",
    "@arcgis/core/rest/support/RouteParameters.js",
    "@arcgis/core/rest/support/FeatureSet.js",
    "@arcgis/core/rest/networkService.js",
    "@arcgis/core/core/reactiveUtils.js",
    "@arcgis/core/geometry/support/webMercatorUtils.js",
  ]);
if (CONFIG.aiPortalUrl) esriConfig.portalUrl = CONFIG.aiPortalUrl;

// ---------------------------------------------------------------------------
// Entity types (labels/colours used in chips, stats and the link chart)
// ---------------------------------------------------------------------------
const TYPES = {
  SeaPort: { label: "Sea port", color: "#0079c2", mode: "SEA" },
  FerryPort: { label: "Ferry port", color: "#50a7da", mode: "FERRY" },
  RailStation: { label: "Rail station", color: "#a066d3", mode: "RAIL" },
  Airport: { label: "Airport", color: "#f2b134", mode: "AIR" },
  SpecialTerminal: { label: "Special terminal", color: "#6e6e6e" },
  RoadTerminal: { label: "Road terminal", color: "#9e9e9e" },
  ColdStorage: { label: "Cold storage", color: "#00a3a3" },
  RailWarehouse: { label: "Rail warehouse", color: "#7b5cb8" },
  Organization: { label: "Organization", color: "#da4d1e" },
  Regency: { label: "Regency / city", color: "#34ac46" },
  Province: { label: "Province", color: "#1e7a2e" },
  Sector: { label: "Sector", color: "#c2185b" },
  Commodity: { label: "Commodity", color: "#edd317" },
  ShippingService: { label: "PELNI service", color: "#004575" },
  RailFreightService: { label: "Rail freight service", color: "#6b1978" },
  RouteScenario: { label: "Route scenario", color: "#ffffff" },
  PortWatchPort: { label: "PortWatch port", color: "#80cbc4" },
};
const typeInfo = (t) => TYPES[t] ?? { label: t ?? "?", color: "#8a8a8a" };
const { facilitySymbol } = await import("./icons.js");
/** Facility icon in its type colour, or a plain dot for types without a glyph (regency, operator, …). */
const facilityMarker = (type, size, fallbackSize = size * 0.6) =>
  facilitySymbol(type, typeInfo(type).color, size) ?? { type: "simple-marker", style: "circle", size: fallbackSize, color: typeInfo(type).color, outline: { color: [255, 255, 255, 0.8], width: 0.75 } };
const MODE_TYPE = { SEA: "SeaPort", FERRY: "FerryPort", RAIL: "RailStation", AIR: "Airport" };
const MODE_COLOR = { ROAD: "#bdbdbd", SEA: "#0079c2", FERRY: "#50a7da", RAIL: "#a066d3", AIR: "#f2b134" };

// ---------------------------------------------------------------------------
// Preset questions
// ---------------------------------------------------------------------------
// SQL-style literal for openCypher
const litS = (v) => `'${String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const lowS = (v) => litS(String(v).toLowerCase().trim());
const PROVINCE = (def, allowAll = false) => ({ key: "province", label: "Province", type: "province", default: def, allowAll });

// Each preset: params (shown under the list), q(values) → openCypher, ask(values) → prompt for the AI assistant
const JAVA = "['Banten','Dki Jakarta','Jawa Barat','Jawa Tengah','Daerah Istimewa Yogyakarta','Jawa Timur']";
// Singapore and Malaysian ports in the graph (kg/raw/foreign_ports.csv)
const SGMY_PORTS = {
  Singapore: "SEA:X_SGSIN", "Port Klang (Westport)": "SEA:X_MYPKG", "Tanjung Pelepas": "SEA:X_MYTPP", "Johor Port (Pasir Gudang)": "SEA:X_MYPGU",
  "Penang": "SEA:X_MYPEN", "Kuantan": "SEA:X_MYKUA", "Kuching": "SEA:X_MYKCH", "Kota Kinabalu": "SEA:X_MYBKI",
};
const PRESETS = [
  // ── KAI Logistik: Java rail freight (from the KAI Logistik – NUS – Esri meeting, 7 Dec 2026) ──
  {
    id: "kai-ports", group: "KAI Logistik — Java rail freight", icon: "train",
    title: "Rail access at Priok, Tanjung Emas and Tanjung Perak",
    desc: "Stations within 10 km of the three ports KAI Logistik serves (Sungai Lagoa, Semarang Tawang, Kalimas…).",
    params: [{ key: "port", label: "Port", type: "select", default: "All three", options: ["All three", "Tg. Priok", "Tanjung Emas", "Tanjung Perak"] }],
    pattern: ["SeaPort", "TRANSFER_NEAR", "RailStation"],
    q: (v) => `MATCH path=(p:SeaPort)-[t:TRANSFER_NEAR]->(s:RailStation) WHERE ${v.port === "All three" ? "p.name IN ['Tg. Priok','Tanjung Emas','Tanjung Perak']" : `p.name = ${litS(v.port)}`} RETURN path`,
    ask: (v) => `Which rail stations near ${v.port === "All three" ? "Tanjung Priok, Tanjung Emas and Tanjung Perak" : v.port} handle freight (function "Bongkar Muat Barang")? Which port has the best rail access for KAI Logistik container trains?`,
  },
  {
    id: "kai-services", group: "KAI Logistik — Java rail freight", icon: "freight",
    title: "Rail freight services in Java and what they carry",
    desc: "Kemenhub rail freight relations starting or ending in Java, with commodities and tons per year.",
    params: [{ key: "commodity", label: "Commodity", type: "select", default: "Any", options: ["Any", "Container", "Coal", "Cement", "Fuel", "General logistics", "Fertilizer", "Consumables"] }],
    pattern: ["Commodity", "CARRIES", "RailFreightService", "ORIGIN/DESTINATION", "RailStation", "LOCATED_IN", "Regency"],
    q: (v) => `MATCH path=(c:Commodity)<-[:CARRIES]-(f:RailFreightService)-[:ORIGIN|DESTINATION]->(s:RailStation)-[:LOCATED_IN]->(r:Regency) WHERE r.province IN ${JAVA}${v.commodity !== "Any" ? ` AND c.name = ${litS(v.commodity)}` : ""} RETURN path`,
    ask: (v) => `Rank the Java rail freight services${v.commodity !== "Any" ? ` carrying ${v.commodity}` : ""} by tons per year and chart the top 10. Where is rail volume concentrated, and which corridors are missing?`,
  },
  {
    id: "kai-dryports", group: "KAI Logistik — Java rail freight", icon: "home",
    title: "Planned dry ports: Klari, Weleri and Batang",
    desc: "What lies in the same regency as each planned dry-port station — ports, stations, cold storage, industry.",
    params: [{ key: "site", label: "Dry port", type: "select", default: "All three", options: ["All three", "Klari", "Weleri", "Batang"] }],
    pattern: ["RailStation (dry port)", "LOCATED_IN", "Regency", "LOCATED_IN", "Facility"],
    q: (v) => `MATCH path=(s:RailStation)-[:LOCATED_IN]->(r:Regency)<-[:LOCATED_IN]-(n) WHERE s.code IN ${v.site === "All three" ? "['KLI','WLR','BTG']" : `['${{ Klari: "KLI", Weleri: "WLR", Batang: "BTG" }[v.site]}']`} AND n <> s RETURN path LIMIT 300`,
    ask: (v) => `For the planned dry port at ${v.site === "All three" ? "Klari, Weleri and Batang" : v.site}, what freight sources are nearby (ports, industrial terminals, cold storage)? Then show what trucks reach within 2 hours of it.`,
  },
  {
    id: "kai-priok-flood", group: "KAI Logistik — Java rail freight", icon: "exclamation-mark-triangle",
    title: "North Jakarta corridor at risk (Priok flooding)",
    desc: "Ports, stations and terminals in North Jakarta, which carries about 85% of KAI Logistik's volume.",
    params: [],
    pattern: ["Facility", "LOCATED_IN", "Regency (Kota Jakarta Utara)"],
    q: () => "MATCH path=(n)-[:LOCATED_IN]->(r:Regency) WHERE r.name = 'Kota Jakarta Utara' RETURN path",
    ask: () => "If the Tanjung Priok area floods, which rail freight stations and ports in North Jakarta are affected? Which alternative ports and rail terminals (e.g. Patimban, Klari) could take the cargo, and how far are they by road?",
  },
  // ── Singapore & Malaysia (cross-border ports, KTMB rail, free zones, cold chain) ──
  {
    id: "sgmy-sea", group: "Singapore & Malaysia", icon: "anchor",
    title: "Sea links into Singapore or a Malaysian port",
    desc: "Every port with a sea connection to the chosen port, with km and cost per ton (estimated km, Indonesian tariffs).",
    params: [{ key: "port", label: "Port", type: "select", default: "Singapore", options: Object.keys(SGMY_PORTS) }],
    pattern: ["SeaPort", "CONNECTS_TO", "SeaPort (SG / MY)"],
    q: (v) => `MATCH path=(a:SeaPort)-[l:CONNECTS_TO]-(s:SeaPort) WHERE s.kg_key = ${litS(SGMY_PORTS[v.port])} RETURN path`,
    ask: (v) => `Which ports have a direct sea link to ${v.port}? Rank them by cost per ton, chart the top 10, and say which Indonesian ports are the natural feeders.`,
  },
  {
    id: "sgmy-feeder", group: "Singapore & Malaysia", icon: "routes",
    title: "From an Indonesian port to Singapore — direct or via one hub",
    desc: "Sea routes with at most one transshipment port, e.g. Belawan → Singapore or Tanjung Priok → Port Klang.",
    params: [{ key: "from", label: "From port (Indonesia)", type: "text", default: "Belawan" },
      { key: "port", label: "To", type: "select", default: "Singapore", options: Object.keys(SGMY_PORTS) }],
    pattern: ["SeaPort (ID)", "CONNECTS_TO", "SeaPort (hub)", "CONNECTS_TO", "SeaPort (SG / MY)"],
    q: (v) => `MATCH path=(a:SeaPort)-[:CONNECTS_TO*1..2]-(b:SeaPort) WHERE toLower(a.name) CONTAINS ${lowS(v.from)} AND b.kg_key = ${litS(SGMY_PORTS[v.port])} RETURN path LIMIT 60`,
    ask: (v) => `Compare the sea options from ${v.from} to ${v.port}: direct versus via one hub. Give km and cost per ton in ${v.port === "Singapore" ? "SGD" : "MYR"} for each and say which is best.`,
  },
  {
    id: "sgmy-facilities", group: "Singapore & Malaysia", icon: "organization",
    title: "Free trade zones, terminals and cold stores",
    desc: "Logistics facilities in Singapore or Malaysia: ports and their operators, container terminals, free trade zones, cold storage.",
    params: [{ key: "country", label: "Country", type: "select", default: "Singapore", options: ["Singapore", "Malaysia"] },
      { key: "kind", label: "Show", type: "select", default: "All", options: ["All", "Free trade zones", "Terminals", "Cold storage"] }],
    pattern: ["SeaPort", "OPERATED_BY", "Organization", "+ free zones, terminals, cold stores", "SpecialTerminal"],
    q: (v) => {
      const cc = v.country === "Singapore" ? "SG" : "MY";
      const qs = [];
      if (v.kind === "All") qs.push(`MATCH path=(p:SeaPort)-[:OPERATED_BY]->(o:Organization) WHERE p.kg_key STARTS WITH 'SEA:X_${cc}' RETURN path`);
      if (v.kind === "All" || v.kind === "Free trade zones") qs.push(`MATCH (t:SpecialTerminal) WHERE t.kg_key STARTS WITH 'TERSUS:X_${cc}_' AND t.category = 'Free zone' RETURN t`);
      if (v.kind === "All" || v.kind === "Terminals") qs.push(`MATCH (t:SpecialTerminal) WHERE t.kg_key STARTS WITH 'TERSUS:X_${cc}_' AND t.category <> 'Free zone' RETURN t`);
      if (v.kind === "All" || v.kind === "Cold storage") qs.push(`MATCH (c:ColdStorage) WHERE c.kg_key STARTS WITH 'COLD:X_${cc}_' RETURN c`);
      return qs.join(";\n");
    },
    ask: (v) => `List the ${v.kind === "All" ? "free trade zones, terminals and cold stores" : v.kind.toLowerCase()} in ${v.country} from the graph, then show which of them a truck reaches within 1 hour of ${v.country === "Singapore" ? "Tuas Port" : "Port Klang (Westport)"}.`,
  },
  {
    id: "sgmy-rail", group: "Singapore & Malaysia", icon: "train",
    title: "KTMB rail freight and the Johor gateway",
    desc: "Malaysian freight rail links and the port–rail transfers. Singapore has no freight rail, so Singapore cargo reaches rail in Johor.",
    params: [{ key: "area", label: "Area", type: "select", default: "Johor (next to Singapore)", options: ["Johor (next to Singapore)", "Whole KTMB network"] }],
    pattern: ["SeaPort", "TRANSFER_NEAR", "RailStation", "CONNECTS_TO (KTMB rail)", "RailStation"],
    q: (v) => [
      v.area === "Whole KTMB network"
        ? "MATCH path=(a:RailStation)-[l:CONNECTS_TO]-(b:RailStation) WHERE a.kg_key STARTS WITH 'RAIL:X_' RETURN path"
        : "MATCH path=(a:RailStation)-[l:CONNECTS_TO]-(b:RailStation) WHERE a.kg_key IN ['RAIL:X_KMB','RAIL:X_PGU','RAIL:X_TPP'] RETURN path",
      "MATCH path=(p:SeaPort)-[:TRANSFER_NEAR]->(s:RailStation) WHERE p.kg_key STARTS WITH 'SEA:X_MY' RETURN path",
    ].join(";\n"),
    ask: () => "Singapore has no freight rail. Which Johor rail terminals (Pasir Gudang, Kempas Baru, Tanjung Pelepas) can Singapore cargo use to reach Port Klang by KTMB rail, and how do km and cost per ton compare with sea from Singapore to Port Klang? Give costs in SGD.",
  },
  {
    id: "sgmy-resilience", group: "Singapore & Malaysia", icon: "exclamation-mark-triangle",
    title: "If Singapore is congested: switch to a Malaysian port",
    desc: "Indonesian ports linked to Singapore that also have a sea link to a Malaysian port — who can reroute if Singapore is congested.",
    params: [],
    pattern: ["SeaPort (Singapore)", "CONNECTS_TO", "SeaPort", "CONNECTS_TO", "SeaPort (Malaysia)"],
    q: () => "MATCH path=(x:SeaPort)-[:CONNECTS_TO]-(i:SeaPort)-[:CONNECTS_TO]-(m:SeaPort) WHERE x.kg_key = 'SEA:X_SGSIN' AND m.kg_key STARTS WITH 'SEA:X_MY' AND NOT i.kg_key CONTAINS ':X_' RETURN path LIMIT 300",
    ask: () => "If the port of Singapore is congested, which ports that ship to Singapore can switch to Port Klang or Tanjung Pelepas instead? Compare km and cost per ton (in SGD) for Singapore versus the Malaysian alternative.",
  },
  // ── Mode shift & intermodal ─────────────────────────────────────────────
  {
    id: "sea-chain", group: "Mode shift & intermodal", icon: "routes",
    title: "Sea routes between two ports",
    desc: "Direct or via one transshipment port, with km and Rp/ton on every connection.",
    params: [{ key: "from", label: "From port", type: "text", default: "Panjang" }, { key: "to", label: "To port", type: "text", default: "Benoa" }],
    pattern: ["SeaPort", "CONNECTS_TO", "SeaPort", "CONNECTS_TO", "SeaPort"],
    q: (v) => `MATCH path=(a:SeaPort)-[:CONNECTS_TO*1..2]-(b:SeaPort) WHERE toLower(a.name) CONTAINS ${lowS(v.from)} AND toLower(b.name) CONTAINS ${lowS(v.to)} RETURN path LIMIT 60`,
    ask: (v) => `Compare the sea options from ${v.from} to ${v.to}: direct versus one transshipment port. Give km and Rp per ton for each option and say which transshipment hub is best.`,
  },
  {
    id: "rail-ports", group: "Mode shift & intermodal", icon: "train",
    title: "Rail-connected ports and the freight trains behind them",
    desc: "Ports with a rail station ≤ 10 km, the rail freight services using that station, and what they carry.",
    params: [{ key: "commodity", label: "Commodity", type: "select", default: "Any",
      options: ["Any", "Coal", "Fuel", "Cement", "Container", "General logistics", "Fertilizer", "Clinker", "Crude palm oil", "Consumables"] }],
    pattern: ["SeaPort", "TRANSFER_NEAR", "RailStation", "ORIGIN/DESTINATION", "RailFreightService", "CARRIES", "Commodity"],
    q: (v) => `MATCH path=(p:SeaPort)-[:TRANSFER_NEAR]->(s:RailStation)<-[:ORIGIN|DESTINATION]-(f:RailFreightService)-[:CARRIES]->(c:Commodity)${v.commodity !== "Any" ? ` WHERE c.name = ${litS(v.commodity)}` : ""} RETURN path`,
    ask: (v) => `Which ports are best placed for a sea–rail mode shift${v.commodity !== "Any" ? ` for ${v.commodity}` : ""}? Rank them by the rail freight tons per year at the nearby station.`,
  },
  {
    id: "no-rail", group: "Mode shift & intermodal", icon: "exclamation-mark-triangle",
    title: "Main ports with no rail access",
    desc: "Main and collector ports without an active rail station within 10 km — candidates for a rail link.",
    params: [PROVINCE("All", true)],
    pattern: ["SeaPort", "LOCATED_IN", "Regency", "PART_OF", "Province"],
    q: (v) => `MATCH path=(p:SeaPort)-[:LOCATED_IN]->(r:Regency)-[:PART_OF]->(v:Province) WHERE p.hierarchy IN ['Main','Collector'] AND NOT (p)-[:TRANSFER_NEAR]->(:RailStation)${v.province !== "All" ? ` AND v.name = ${litS(v.province)}` : ""} RETURN path`,
    ask: (v) => `Count the main and collector ports without rail access${v.province !== "All" ? ` in ${v.province}` : " per province (top 10)"} and chart it. Which ones have the most sea connections?`,
  },
  {
    id: "sea-air", group: "Mode shift & intermodal", icon: "plane",
    title: "Sea–air gateways",
    desc: "Sea ports within 25 km of an airport — for urgent or high-value cargo.",
    params: [{ key: "air", label: "Airports", type: "select", default: "International", options: ["International", "Any"] }],
    pattern: ["Regency", "LOCATED_IN", "SeaPort", "TRANSFER_NEAR", "Airport"],
    q: (v) => `MATCH path=(r:Regency)<-[:LOCATED_IN]-(p:SeaPort)-[t:TRANSFER_NEAR]->(a:Airport)${v.air === "International" ? " WHERE a.status_int STARTS WITH 'Internasional'" : ""} RETURN path`,
    ask: () => "Which sea–air gateways have the shortest port-to-airport distance, and which of those ports have the most sea connections?",
  },
  // ── Network resilience ───────────────────────────────────────────────────
  {
    id: "hubs", group: "Network resilience", icon: "hub",
    title: "Hub ports — the busiest sea nodes",
    desc: "Ports with the most sea connections and everything they link to. A closure here hurts most.",
    params: [{ key: "top", label: "Number of hubs", type: "select", default: "5", options: ["3", "5", "10"] }],
    pattern: ["SeaPort (hub)", "CONNECTS_TO", "SeaPort"],
    q: (v) => `MATCH (h:SeaPort)-[c:CONNECTS_TO]-(:SeaPort) WITH h, count(c) AS n ORDER BY n DESC LIMIT ${Number(v.top) || 5} MATCH path=(h)-[:CONNECTS_TO]-(b:SeaPort) RETURN path`,
    ask: (v) => `Chart the top ${v.top} hub ports by number of sea connections. For the biggest hub, which ports depend on it the most (only one connection)?`,
  },
  {
    id: "ferry-x", group: "Network resilience", icon: "sea",
    title: "Ferry crossings that leave a province",
    desc: "Every ferry connection from a province to another — the alternatives if one crossing closes.",
    params: [PROVINCE("Lampung")],
    pattern: ["Regency", "LOCATED_IN", "FerryPort", "CONNECTS_TO", "FerryPort", "LOCATED_IN", "Regency"],
    q: (v) => `MATCH path=(r1:Regency)<-[:LOCATED_IN]-(a:FerryPort)-[c:CONNECTS_TO]-(b:FerryPort)-[:LOCATED_IN]->(r2:Regency) WHERE r1.province = ${litS(v.province)} AND r2.province <> r1.province RETURN path`,
    ask: (v) => `If the main ferry crossing from ${v.province} closes, what are the alternative ferry and sea connections? Compare their km and Rp per ton.`,
  },
  {
    id: "port-closed", group: "Network resilience", icon: "x-circle",
    title: "If a port closes: alternatives in the same province",
    desc: "Other ports in the province that reach the same destinations as the closed port.",
    params: [{ key: "port", label: "Closed port", type: "text", default: "Perak" }],
    pattern: ["SeaPort (closed)", "CONNECTS_TO", "SeaPort", "CONNECTS_TO", "SeaPort (alternative)"],
    q: (v) => `MATCH (x:SeaPort)-[:LOCATED_IN]->(rx:Regency) WHERE toLower(x.name) CONTAINS ${lowS(v.port)} WITH x, rx.province AS prov MATCH path=(x)-[:CONNECTS_TO]-(d:SeaPort)-[:CONNECTS_TO]-(alt:SeaPort)-[:LOCATED_IN]->(r:Regency) WHERE alt <> x AND r.province = prov RETURN path LIMIT 300`,
    ask: (v) => `If ${v.port} port closes, which ports in the same province can take over its destinations? Rank them by how many of its destinations they also serve.`,
  },
  // ── Supply chain & industry ──────────────────────────────────────────────
  {
    id: "tersus", group: "Supply chain & industry", icon: "organization",
    title: "Industrial terminals by sector and owner",
    desc: "Private terminals (TERSUS) with their owners — who controls the supply chain.",
    params: [{ key: "sector", label: "Sector", type: "select", default: "Mining", options: ["Mining", "Industry", "Energy", "Shipyard", "Agriculture", "Forestry", "Plantation"] }, PROVINCE("Kalimantan Timur")],
    pattern: ["Organization", "OWNED_BY", "SpecialTerminal", "LOCATED_IN", "Province"],
    q: (v) => `MATCH path=(o:Organization)<-[:OWNED_BY]-(t:SpecialTerminal)-[:LOCATED_IN]->(p:Province) WHERE t.category = ${litS(v.sector)} AND p.name = ${litS(v.province)} RETURN path LIMIT 300`,
    ask: (v) => `Which owners control the most ${v.sector.toLowerCase()} terminals in ${v.province}? Chart the top 10, then find the nearest main port by road for those terminals.`,
  },
  {
    id: "cold", group: "Supply chain & industry", icon: "snow-thermometer",
    title: "Cold chain next to ports",
    desc: "Cold storage in the same regency as a sea port — for fish and perishables.",
    params: [PROVINCE("Jawa Barat")],
    pattern: ["ColdStorage", "LOCATED_IN", "Regency", "LOCATED_IN", "SeaPort"],
    q: (v) => `MATCH path=(c:ColdStorage)-[:LOCATED_IN]->(r:Regency)<-[:LOCATED_IN]-(p:SeaPort) WHERE r.province = ${litS(v.province)} RETURN path`,
    ask: (v) => `Plan deliveries from the main port in ${v.province} to all cold storages in ${v.province} with 2 trucks of 10 tons.`,
  },
  {
    id: "pelni", group: "Supply chain & industry", icon: "group",
    title: "PELNI ships serving a province",
    desc: "Passenger-cargo services and their ports of call — lifelines for remote islands.",
    params: [PROVINCE("Maluku")],
    pattern: ["ShippingService", "CALLS_AT", "SeaPort", "LOCATED_IN", "Regency"],
    q: (v) => `MATCH path=(s:ShippingService)-[:CALLS_AT]->(p:SeaPort)-[:LOCATED_IN]->(r:Regency) WHERE r.province = ${litS(v.province)} RETURN path LIMIT 300`,
    ask: (v) => `Which ports in ${v.province} depend on only one PELNI service? Those are the most vulnerable.`,
  },
  {
    id: "air", group: "Supply chain & industry", icon: "plane",
    title: "Air routes from an airport",
    desc: "Kemenhub air routes from one airport.",
    params: [{ key: "iata", label: "Airport IATA code", type: "text", default: "CGK" }],
    pattern: ["Airport", "AIR_ROUTE", "Airport"],
    q: (v) => `MATCH path=(a:Airport)-[:AIR_ROUTE]->(b:Airport) WHERE a.iata = ${litS(String(v.iata).toUpperCase())} RETURN path`,
    ask: (v) => `Which destinations from ${v.iata} also have a sea port within 25 km (sea–air transfer)?`,
  },
  {
    id: "scenarios", group: "Supply chain & industry", icon: "route-to",
    title: "Hubs used by the Lampung → Denpasar scenarios",
    desc: "Pre-computed scenarios T1–T6 (20 t sugar).",
    params: [],
    pattern: ["RouteScenario", "USES_HUB", "SeaPort / FerryPort / …"],
    q: () => "MATCH path=(r:RouteScenario)-[:USES_HUB]->(h) RETURN path",
    ask: () => "Compare the six Lampung Tengah → Denpasar scenarios by cost per ton and hours, and explain the trade-off.",
  },
];

// ---------------------------------------------------------------------------
// UI helpers
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmtInt = new Intl.NumberFormat("en-US");
// Display currency: every cost is computed in IDR and converted only when shown (CONFIG.currency)
const CURRENCIES = CONFIG.currency?.list ?? [{ code: "IDR", symbol: "Rp", label: "IDR", idrPerUnit: 1 }];
let currency = CURRENCIES.find((c) => c.code === (localStorage.getItem("currency") ?? CONFIG.currency?.default)) ?? CURRENCIES[0];
/** Format an amount given in IDR in the selected currency, e.g. "Rp 583,000", "S$ 44.85", "RM 1.2 M". */
const fmtRp = (idr) => {
  const v = (Number(idr) || 0) / currency.idrPerUnit, a = Math.abs(v), s = currency.symbol;
  if (a >= 1e12) return `${s} ${(v / 1e12).toFixed(2)} T`;
  if (a >= 1e9) return `${s} ${(v / 1e9).toFixed(1)} B`;
  if (a >= 1e6) return `${s} ${(v / 1e6).toFixed(1)} M`;
  const digits = currency.code === "IDR" ? 0 : a < 1 ? 3 : a < 1000 ? 2 : 0;
  return `${s} ${v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
};
let onCurrencyChange = () => {}; // set once the assistant module is loaded (chart labels)
/** Switch the display currency; returns true when it changed. */
function applyCurrency(code) {
  const next = CURRENCIES.find((c) => c.code === code);
  if (!next || next === currency) return false;
  currency = next;
  localStorage.setItem("currency", code);
  const sel = document.getElementById("currency");
  if (sel && sel.value !== code) sel.value = code;
  onCurrencyChange(currency);
  return true;
}
/** Plain number in the selected currency (for the AI assistant). */
const toCurrency = (idr) => (idr == null ? null : Math.round((idr / currency.idrPerUnit) * 100) / 100);
const statusEl = $("status-chip");
const cypherEl = $("cypher");
const listEl = $("questions");
const patternEl = $("pattern");
const emptyEl = $("chart-empty");
const workspace = $("workspace");

function setStatus(text, kind = "neutral") {
  statusEl.querySelector(".status-text").textContent = text;
  statusEl.dataset.kind = kind;
}
function setSvc(id, ok, title) {
  $(id).dataset.ok = ok ? "yes" : "no";
  if (title) $(id).title = title;
}
function renderPattern(pattern) {
  patternEl.innerHTML = pattern
    .map((p, i) => (i % 2 ? `<span class="edge">— ${esc(p)} →</span>`
      : `<span class="node"><span class="dot" style="background:${typeInfo(p).color}"></span>${esc(typeInfo(p).label)}</span>`))
    .join("");
}
function showSplit() {
  if (workspace.dataset.layout !== "split") {
    workspace.dataset.layout = "split";
    $("layout").value = "split";
  }
}
const presetGroups = new Map();
PRESETS.forEach((p, i) => {
  p.values = Object.fromEntries((p.params ?? []).map((x) => [x.key, x.default]));
  let g = presetGroups.get(p.group);
  if (!g) {
    g = document.createElement("calcite-list-item-group");
    g.heading = p.group;
    listEl.appendChild(g);
    presetGroups.set(p.group, g);
  }
  const item = document.createElement("calcite-list-item");
  item.value = String(i);
  item.label = p.title;
  item.description = p.desc;
  item.iconStart = p.icon;
  g.appendChild(item);
});
cypherEl.value = PRESETS[0].q(PRESETS[0].values);
renderPattern(PRESETS[0].pattern);

$("layout").addEventListener("calciteSegmentedControlChange", (e) => (workspace.dataset.layout = e.target.value));
const assistantPanel = $("assistant-panel");
const toggleBtn = $("toggle-assistant");
function setAssistantOpen(open) {
  assistantPanel.collapsed = !open;
  toggleBtn.appearance = open ? "solid" : "outline";
}
toggleBtn.addEventListener("click", () => setAssistantOpen(assistantPanel.collapsed));

// ---------------------------------------------------------------------------
// Auth (before anything that can stop): app tokens for KG (APCOP) + route service (gis), OAuth for AI
// ---------------------------------------------------------------------------
await Promise.all(["calcite-shell", "calcite-tabs", "calcite-autocomplete", "arcgis-map", "arcgis-link-chart", "arcgis-assistant"].map((t) => customElements.whenDefined(t)));
loading.step("Signing in…", 25);
const { initAuth } = await import("./auth.js");
const auth = await initAuth({
  services: [
    { key: KG.tokenKey, url: KG.serviceUrl, auth: KG.auth ?? "proxy" },
    ...(RS.provider === "agol" ? [] : [{ key: RS.tokenKey, url: RS.url, auth: RS.auth ?? "proxy" }]),
  ],
});

const mapEl = document.querySelector("arcgis-map");
const chartEl = document.querySelector("arcgis-link-chart");
loading.step("Loading the map…", 40);
await mapEl.viewOnReady();
const view = mapEl.view;
view.goTo({ center: CONFIG.center, zoom: CONFIG.zoom }).catch(() => {});

// My location button: high accuracy uses GPS where the device has it, otherwise Wi-Fi / network positioning
{
  const locateEl = $("locate");
  locateEl.geolocationOptions = { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 };
  locateEl.addEventListener("arcgisSuccess", (e) => {
    const acc = e.detail?.position?.coords?.accuracy;
    setStatus(`Your location${acc ? ` (± ${fmtInt.format(Math.round(acc))} m)` : ""}`, "brand");
  });
  locateEl.addEventListener("arcgisError", (e) => {
    const code = e.detail?.error?.details?.error?.code ?? e.detail?.error?.code;
    setStatus(code === 1 ? "Location blocked — allow location access for this site in the browser"
      : "Could not find your location (no GPS or network position)", "warning");
  });
}

const routesLayer = new GraphicsLayer({ title: "Compared routes" });
const odLayer = new GraphicsLayer({ title: "Origin & destination", listMode: "hide" });
const focusLayer = new GraphicsLayer({ title: "Selected from link chart", listMode: "hide" });
const barrierLayer = new GraphicsLayer({ title: "Avoided facilities", listMode: "hide" });

// ---------------------------------------------------------------------------
// Knowledge graph
// ---------------------------------------------------------------------------
let knowledgeGraph = null;
try {
  loading.step("Connecting to the knowledge graph…", 55);
  knowledgeGraph = await KGModule.fetchKnowledgeGraph(KG.serviceUrl);
  const n = knowledgeGraph.dataModel?.entityTypes?.length ?? "?";
  setStatus(`Connected · ${n} entity types`, "brand");
  setSvc("svc-kg", true, `Knowledge graph connected (${n} entity types)`);
} catch (err) {
  console.error(err);
  setStatus("Knowledge graph unavailable", "danger");
  setSvc("svc-kg", false, `Knowledge graph: ${err.message}`);
  showDetailMessage(`Knowledge graph unavailable: ${err.message}`);
}

const VISIBLE_ON_MAP = new Set(["SeaPort", "Airport", "FerryPort", "RailStation"]);
const dot = (color, size, outline = { color: [255, 255, 255, 0.8], width: 0.75 }) =>
  ({ type: "simple-marker", style: "circle", size, color, outline });
const fmt0 = { digitSeparator: true, places: 0 };
const ROUTE_ACTIONS = [
  { type: "button", id: "route-from", title: "Route from here", icon: "route-from" },
  { type: "button", id: "route-to", title: "Add as destination", icon: "route-to" },
];
const POPUPS = {
  SeaPort: { title: "{name} ({code})", content: "Hierarchy: {hierarchy}<br>Operator: {operator}<br>In route network: {in_network}" },
  Airport: { title: "{name} ({iata})", content: "{status_int}<br>In route network: {in_network}" },
  RailStation: { title: "{name} ({code})", content: "Class {class} · {function}<br>{status} · {operating_area}" },
  FerryPort: { title: "{name}", content: "Crossing: {crossing}<br>Class {class}" },
  SpecialTerminal: { title: "{name}", content: "{category}<br>Owner: {owner}" },
  ColdStorage: { title: "{name}", content: "Capacity: {capacity} · {storage_type}" },
};
if (knowledgeGraph) {
  const kgLayer = new KnowledgeGraphLayer({ url: KG.serviceUrl, title: "Logistics knowledge graph", visible: false }); // off by default — turn on in the layer list
  loading.step("Loading facilities…", 65);
  await kgLayer.load().catch((e) => console.warn("KG layer", e));
  for (const sub of kgLayer.layers ?? []) {
    sub.labelsVisible = false;
    sub.visible = VISIBLE_ON_MAP.has(sub.title);
    if (sub.geometryType === "point") sub.renderer = { type: "simple", symbol: facilityMarker(sub.title, sub.title === "SeaPort" ? 16 : 14) };
    const tpl = POPUPS[sub.title] ? { ...POPUPS[sub.title] } : sub.createPopupTemplate?.() ?? sub.popupTemplate;
    if (tpl && sub.geometryType === "point") tpl.actions = ROUTE_ACTIONS;
    sub.popupTemplate = tpl;
  }
  mapEl.map.add(kgLayer);
}
mapEl.map.addMany([routesLayer, barrierLayer, odLayer, focusLayer]);

async function queryRows(openCypherQuery, bindParameters = {}) {
  if (!knowledgeGraph) throw new Error("Knowledge graph unavailable");
  const res = await KGModule.executeQueryStreaming(knowledgeGraph, { openCypherQuery, bindParameters });
  const reader = res.resultRowsStream.getReader();
  const rows = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return rows;
    rows.push(...value);
  }
}

// ---- link chart -------------------------------------------------------------
const linkChart = chartEl.map;
let records = new Map(); // "Type:id" → Entity/Relationship from the last query set
let typeCounts = new Map();
const graphRecords = (v) => (v?.path ? v.path : v?.typeName && v?.id ? [v] : []);
const isEntity = (r) => r.declaredClass?.endsWith("Entity");

async function updateLinkChart(rows) {
  const members = new Map();
  for (const row of rows) {
    for (const rec of row.flatMap(graphRecords)) {
      const key = `${rec.typeName}:${rec.id}`;
      if (!records.has(key)) {
        records.set(key, rec);
        typeCounts.set(rec.typeName, (typeCounts.get(rec.typeName) ?? 0) + 1);
      }
      if (!members.has(rec.typeName)) members.set(rec.typeName, { useAllData: false, members: new Map() });
      members.get(rec.typeName).members.set(rec.id, { id: rec.id });
    }
  }
  if (!members.size) return false;
  const layer = new LinkChartLayer({
    url: KG.serviceUrl,
    initializationInclusionModeDefinition: { generateAllSublayers: false, namedTypeDefinitions: members },
  });
  await layer.load();
  for (const sub of layer.layers ?? []) {
    if (sub.graphType === "entity") sub.renderer = { type: "simple", symbol: facilitySymbol(sub.title, typeInfo(sub.title).color, 26, "rgba(0,0,0,0.35)") ?? dot(typeInfo(sub.title).color, 16, { color: [0, 0, 0, 0.35], width: 1 }) };
  }
  const old = linkChart.allLayers.find((l) => l.type === "link-chart");
  if (old) linkChart.remove(old);
  linkChart.add(layer);
  emptyEl.hidden = true;
  chartEl.viewOnReady().then(() => chartEl.view.goTo(linkChart.diagramNodesExtent?.expand(1.5))).catch(() => {});
  return true;
}

// ---- detail panel (summary stats / node detail) ------------------------------
const statsEl = $("kg-stats");
const relSection = $("rel-section");
const relBody = $("rel-body");
const detailTitle = $("detail-title");
const detailBack = $("detail-back");
let detailMode = "summary";

function entityName(r) {
  if (!r) return "–";
  const p = r.properties ?? {};
  return p.name ?? p.kg_key ?? "";
}
function tile(label, value, color) {
  const el = document.createElement("div");
  el.className = "stat-card";
  el.innerHTML = `<span class="k">${color ? `<span class="dot" style="background:${color}"></span>` : ""}${esc(label)}</span><span class="v">${esc(value)}</span>`;
  return el;
}
function renderSummary() {
  if (detailMode !== "summary") return;
  statsEl.replaceChildren();
  const all = [...records.values()];
  [...typeCounts].filter(([t]) => all.some((r) => r.typeName === t && isEntity(r)))
    .sort((a, b) => b[1] - a[1])
    .forEach(([t, n]) => statsEl.appendChild(tile(typeInfo(t).label, fmtInt.format(n), typeInfo(t).color)));
  const legs = all.filter((r) => r.typeName === "CONNECTS_TO");
  if (legs.length) {
    const km = legs.reduce((a, r) => a + (Number(r.properties?.km) || 0), 0);
    statsEl.appendChild(tile("Connections (CONNECTS_TO)", fmtInt.format(legs.length)));
    statsEl.appendChild(tile("Connection length (sum)", `${fmtInt.format(Math.round(km))} km`));
  }
  const rf = all.filter((r) => r.typeName === "RailFreightService");
  if (rf.length) {
    const t = rf.reduce((a, r) => a + (Number(r.properties?.tons_per_year) || 0), 0);
    statsEl.appendChild(tile("Rail freight", `${fmtInt.format(Math.round(t))} t/yr`));
  }
  renderRelations(all.filter((r) => !isEntity(r)));
}
function renderRelations(rels, limit = 40) {
  relSection.hidden = !rels.length;
  if (!rels.length) return;
  const ents = new Map([...records.values()].filter(isEntity).map((r) => [r.id, r]));
  const cell = (id) => {
    const e = ents.get(id);
    return `<td><span class="ent-type"><span class="dot" style="background:${typeInfo(e?.typeName).color}"></span>${esc(typeInfo(e?.typeName).label)}</span> ${esc(entityName(e))}</td>`;
  };
  const extra = (r) => {
    const p = r.properties ?? {};
    if (r.typeName === "CONNECTS_TO") return ` <small>${esc(p.mode)} · ${fmtInt.format(p.km ?? 0)} km · ${fmtRp(p.cost_rp_ton ?? 0)}/t</small>`;
    if (r.typeName === "TRANSFER_NEAR") return ` <small>${p.distance_km} km</small>`;
    return "";
  };
  relBody.innerHTML = rels.slice(0, limit).map((r) =>
    `<tr>${cell(r.originId)}<td class="rel">→ ${esc(r.typeName)} →${extra(r)}</td>${cell(r.destinationId)}</tr>`).join("");
  $("rel-more").textContent = rels.length > limit ? `+ ${fmtInt.format(rels.length - limit)} more` : "";
}
// ---- "Explain with AI": send the current result (or node) to the assistant ------------------
let detailNode = null; // { typeName, id } while a node is shown
const relText = (r, ents) => {
  const p = r.properties ?? {};
  const extra = r.typeName === "CONNECTS_TO" ? ` (${p.mode}, ${fmtInt.format(p.km ?? 0)} km, ${fmtRp(p.cost_rp_ton ?? 0)}/t)`
    : r.typeName === "TRANSFER_NEAR" ? ` (${p.distance_km} km)` : "";
  const n = (id) => { const e = ents.get(id); return e ? `${typeInfo(e.typeName).label} ${entityName(e)}` : "?"; };
  return `${n(r.originId)} -${r.typeName}${extra}-> ${n(r.destinationId)}`;
};
function explainPrompt() {
  const all = [...records.values()];
  const ents = new Map(all.filter(isEntity).map((r) => [r.id, r]));
  const title = patternEl.innerText.replace(/\s+/g, " ").trim() || "Graph query";
  if (detailMode === "node" && detailNode) {
    const e = ents.get(detailNode.id);
    if (!e) return null;
    const props = Object.entries(e.properties ?? {}).filter(([k, v]) => !SKIP_PROPS.has(k) && v != null && v !== "").map(([k, v]) => `${k}: ${v}`).join("; ");
    const rels = all.filter((r) => !isEntity(r) && (r.originId === e.id || r.destinationId === e.id)).slice(0, 20).map((r) => `- ${relText(r, ents)}`);
    return `Explain the role of ${typeInfo(e.typeName).label} "${entityName(e)}" in this knowledge graph result (${title}). What do its relationships mean for logistics planning, and what should I look at next?
Properties: ${props}
Relationships in the result:
${rels.join("\n")}`;
  }
  const counts = [...typeCounts].map(([t, n]) => `${typeInfo(t).label} ${n}`).join(", ");
  const rels = all.filter((r) => !isEntity(r));
  const byType = Object.entries(rels.reduce((a, r) => ((a[r.typeName] = (a[r.typeName] ?? 0) + 1), a), {})).map(([t, n]) => `${t} ${n}`).join(", ");
  const sample = rels.slice(0, 15).map((r) => `- ${relText(r, ents)}`);
  return `Explain this knowledge graph result in plain language: what it shows, what stands out, and what it means for logistics planning. Use compute_data if you need more numbers.
Result: ${title}
Counts: ${counts}
Relationships: ${byType || "none"}
Sample:
${sample.join("\n")}${rels.length > 15 ? `\n(+${rels.length - 15} more)` : ""}
Query: ${cypherEl.value.slice(0, 700)}`;
}
$("detail-ai").addEventListener("click", () => {
  const prompt = explainPrompt();
  if (prompt) askAssistant(prompt);
});

function showDetailMessage(text) {
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = text;
  $("kg-stats").replaceChildren(p);
  $("rel-section").hidden = true;
}
const SKIP_PROPS = new Set(["shape", "globalid", "objectid", "kg_key"]);
function showNodeDetail(typeName, id) {
  const ent = [...records.values()].find((r) => isEntity(r) && r.typeName === typeName && r.id === id);
  if (!ent) return;
  detailMode = "node";
  detailNode = { typeName, id };
  detailBack.hidden = false;
  $("detail-ai").textContent = "Explain this node with AI";
  detailTitle.innerHTML = `<span class="dot" style="background:${typeInfo(typeName).color}"></span>${esc(typeInfo(typeName).label)} · ${esc(entityName(ent))}`;
  statsEl.replaceChildren();
  const p = ent.properties ?? {};
  const pt = asPoint(p.shape) ?? (p.lon != null && p.lat != null ? { x: Number(p.lon), y: Number(p.lat) } : null);
  if (pt) {
    const bar = document.createElement("div");
    bar.className = "node-route-actions";
    const stop = { name: `${entityName(ent)} (${typeInfo(typeName).label})`, x: pt.x, y: pt.y };
    for (const [which, label, icon] of [["origin", "Route from here", "route-from"], ["destination", "Add as destination", "route-to"]]) {
      const b = document.createElement("calcite-button");
      Object.assign(b, { scale: "s", appearance: "outline", iconStart: icon, textContent: label });
      b.addEventListener("click", () => setStopFromGraph(which, stop));
      bar.appendChild(b);
    }
    statsEl.appendChild(bar);
  }
  for (const [k, v] of Object.entries(ent.properties ?? {})) {
    if (SKIP_PROPS.has(k) || v == null || v === "" || k === "name") continue;
    const val = typeof v === "number" ? (/cost|rp/.test(k) ? fmtRp(v) : v.toLocaleString("en-US", { maximumFractionDigits: 2 })) : String(v);
    statsEl.appendChild(tile(k.replace(/_/g, " "), val));
  }
  renderRelations([...records.values()].filter((r) => !isEntity(r) && (r.originId === id || r.destinationId === id)), 60);
}
detailBack.addEventListener("click", () => {
  $("detail-ai").textContent = "Explain with AI";
  detailNode = null;
  detailMode = "summary";
  detailBack.hidden = true;
  detailTitle.textContent = "Result summary";
  renderSummary();
});

// ---- node click → map --------------------------------------------------------
const FOCUS_POINT = { type: "simple-marker", size: 14, color: [255, 170, 0], outline: { color: [255, 255, 255], width: 2 } };
const asPoint = (g) => (g && g.type === "point" ? g : g?.x != null ? { type: "point", x: g.x, y: g.y, spatialReference: { wkid: 4326 } } : null);
async function showOnMap(typeName, id, label) {
  if (!/^\{[0-9A-F-]{36}\}$/i.test(id) || !/^[A-Za-z_]+$/.test(typeName)) return;
  const where = `n.globalid = '${id}'`;
  const rows = await queryRows(`MATCH (n:${typeName}) WHERE ${where} RETURN n.shape, n.name`)
    .then((r) => (r.some(([s]) => s) ? r : queryRows(`MATCH (n:${typeName})-[]-(m) WHERE ${where} AND m.shape IS NOT NULL RETURN DISTINCT m.shape, m.name LIMIT 200`)));
  focusLayer.removeAll();
  for (const [shape, name] of rows) {
    const g = asPoint(shape);
    if (g) focusLayer.add(new Graphic({ geometry: g, symbol: FOCUS_POINT, attributes: { name } }));
  }
  if (!focusLayer.graphics.length) return setStatus(`${label}: no location`, "warning");
  showSplit();
  const one = focusLayer.graphics.length === 1;
  await view.goTo(one ? { target: focusLayer.graphics.at(0).geometry, zoom: 11 } : focusLayer.graphics.toArray()).catch(() => {});
  setStatus(`${label} on the map`, "brand");
}
chartEl.viewOnReady().then(() => {
  chartEl.view.on("click", async (e) => {
    const { results } = await chartEl.view.hitTest(e);
    const hit = results.find((r) => r.graphic?.layer?.graphType === "entity");
    if (!hit) return;
    const a = hit.graphic.attributes;
    showNodeDetail(hit.graphic.layer.title, a.ESRI__ID ?? a.globalid);
    showOnMap(hit.graphic.layer.title, a.ESRI__ID ?? a.globalid, a.name ?? hit.graphic.layer.title).catch(console.error);
  });
});

// ---- graph result → map: located entities as points, relationships between them as lines ----------
const graphMapLayer = new GraphicsLayer({ title: "Graph query result" });
mapEl.map.add(graphMapLayer, mapEl.map.layers.indexOf(routesLayer));
// Graph relationships are links between facilities, not routes: thin, dotted, semi-transparent
const fade = (hex, a = 0.7) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255, a]; };
const REL_STYLE = {
  CONNECTS_TO: (p) => ({ color: fade(MODE_COLOR[p.mode] ?? "#0079c2"), width: 1.5, style: "short-dot" }),
  AIR_ROUTE: () => ({ color: fade(MODE_COLOR.AIR, 0.6), width: 1.2, style: "short-dot" }),
  TRANSFER_NEAR: () => ({ color: document.documentElement.classList.contains("calcite-mode-light") ? [40, 40, 40, 0.75] : [255, 255, 255, 0.7], width: 1.5, style: "dot" }),
};
// Real paths of the network's costed connections (sea lanes, ferry crossings, rail, air) by terminal id pair,
// from tools/build_network_paths.py — so CONNECTS_TO links are drawn along the sea, not across land
let networkPaths = null;
fetch("./data/network_paths.json").then((r) => (r.ok ? r.json() : null)).then((j) => { networkPaths = j; if (j && records.size) drawGraphOnMap({ zoom: false }); }).catch(() => {});
function linkPath(a, b) {
  const ta = a.rec.properties?.net_term_id, tb = b.rec.properties?.net_term_id;
  const p = ta && tb && networkPaths?.[ta < tb ? `${ta}|${tb}` : `${tb}|${ta}`];
  if (!p) return [[a.x, a.y], [b.x, b.y]];
  return ta < tb ? p : [...p].reverse();
}
function drawGraphOnMap({ zoom = true } = {}) {
  graphMapLayer.removeAll();
  const located = new Map();
  for (const r of records.values()) {
    if (!isEntity(r)) continue;
    const p = asPoint(r.properties?.shape);
    if (p) located.set(r.id, { rec: r, x: p.x, y: p.y });
  }
  // Lines first (under the points). Only relationships with both ends on the map.
  for (const r of records.values()) {
    if (isEntity(r)) continue;
    const a = located.get(r.originId), b = located.get(r.destinationId);
    const style = REL_STYLE[r.typeName];
    if (!a || !b || !style) continue;
    const st = style(r.properties ?? {});
    const props = r.properties ?? {};
    graphMapLayer.add(new Graphic({
      geometry: { type: "polyline", paths: [r.typeName === "CONNECTS_TO" ? linkPath(a, b) : [[a.x, a.y], [b.x, b.y]]], spatialReference: { wkid: 4326 } },
      symbol: { type: "simple-line", ...st },
      attributes: { rel: r.typeName, from: entityName(a.rec), to: entityName(b.rec), mode: props.mode ?? "", km: props.km ?? props.distance_km ?? "", cost: props.cost_rp_ton != null ? fmtRp(props.cost_rp_ton) + "/t" : "" },
      popupTemplate: { title: "{from} → {to}", content: "Knowledge graph link (not a route): {rel} {mode} · {km} km {cost}" },
    }));
  }
  // Entities without a location (regency, operator, service…) are shown through the located entities they link to
  for (const { rec, x, y } of located.values()) {
    graphMapLayer.add(new Graphic({
      geometry: { type: "point", x, y, spatialReference: { wkid: 4326 } },
      symbol: facilityMarker(rec.typeName, 22, 12),
      attributes: { name: entityName(rec), type: typeInfo(rec.typeName).label, typeName: rec.typeName, id: rec.id },
      popupTemplate: { title: "{name}", content: "{type} — from the graph query" },
    }));
  }
  if (zoom && located.size) {
    showSplit();
    const pts = [...located.values()];
    view.goTo(pts.length === 1 ? { center: [pts[0].x, pts[0].y], zoom: 10 } : graphMapLayer.graphics.toArray()).catch(() => {});
  }
  return located.size;
}
// Clicking a highlighted point on the map opens its detail, like clicking the node in the link chart
view.on("click", async (e) => {
  const hit = (await view.hitTest(e, { include: [graphMapLayer] })).results.find((r) => r.graphic?.attributes?.id);
  if (hit) showNodeDetail(hit.graphic.attributes.typeName, hit.graphic.attributes.id);
});

// ---- run queries ---------------------------------------------------------------
let running = false;
/**
 * Run one or more openCypher queries → link chart + summary.
 * @returns summary for the agent: counts per type, table rows (non-path results)
 */
async function executeQuery({ queries, zoom = true } = {}) {
  if (running) return { error: "A query is already running" };
  queries ??= cypherEl.value.split(/;\s*\n/).map((q) => q.trim()).filter(Boolean);
  running = true;
  $("run").loading = true;
  setStatus("Running query…", "neutral");
  const t0 = performance.now();
  records = new Map();
  typeCounts = new Map();
  const table = [];
  try {
    const allRows = [];
    for (const q of queries) {
      const rows = await queryRows(q);
      allRows.push(...rows);
      for (const r of rows) if (!r.some((v) => graphRecords(v).length)) table.push(r);
    }
    const drew = await updateLinkChart(allRows);
    if (!drew) {
      emptyEl.hidden = false;
      showDetailMessage(table.length ? "Table result (no paths) — see the assistant answer." : "No results.");
    } else {
      detailMode = "summary";
      detailNode = null;
      detailBack.hidden = true;
      detailTitle.textContent = "Result summary";
      $("detail-ai").textContent = "Explain with AI";
      renderSummary();
    }
    $("detail-ai").disabled = !drew;
    const onMap = drawGraphOnMap({ zoom });
    setStatus(`Done · ${((performance.now() - t0) / 1000).toFixed(2)} s${onMap ? ` · ${onMap} on the map` : ""}`, "brand");
    return { counts_per_type: Object.fromEntries(typeCounts), rows: table.slice(0, 50).map((r) => r.map(plainValue)) };
  } catch (err) {
    console.error(err);
    setStatus("Query failed", "danger");
    showDetailMessage(err.message);
    return { error: err.message };
  } finally {
    running = false;
    $("run").loading = false;
  }
}
function plainValue(v) {
  if (v == null || typeof v !== "object") return v;
  if (v.path) return `[path of ${v.path.length}]`;
  if (v.typeName) return { type: v.typeName, ...Object.fromEntries(Object.entries(v.properties ?? {}).filter(([k]) => !["shape", "globalid"].includes(k))) };
  if (v.type === "point") return { x: v.x, y: v.y };
  return String(v);
}
let provincesP;
const provinces = () => (provincesP ??= queryRows("MATCH (p:Province) RETURN p.name ORDER BY p.name").then((r) => r.map((x) => x[0])).catch(() => []));
const paramsEl = $("preset-params");
function runPreset(p) {
  cypherEl.value = p.q(p.values);
  renderPattern(p.pattern);
  showSplit();
  return executeQuery();
}
async function showPreset(p) {
  paramsEl.replaceChildren();
  for (const prm of p.params ?? []) {
    const lab = document.createElement("calcite-label");
    lab.scale = "s";
    lab.textContent = prm.label;
    let ctl;
    if (prm.type === "province") {
      ctl = document.createElement("calcite-combobox");
      Object.assign(ctl, { selectionMode: "single", scale: "s", clearDisabled: true, label: prm.label, placeholder: "Province" });
      for (const name of [...(prm.allowAll ? ["All"] : []), ...(await provinces())]) {
        const it = document.createElement("calcite-combobox-item");
        Object.assign(it, { value: name, heading: name, selected: name === p.values[prm.key] });
        ctl.appendChild(it);
      }
      ctl.addEventListener("calciteComboboxChange", () => {
        const v = [].concat(ctl.value ?? [])[0];
        if (v) { p.values[prm.key] = v; runPreset(p); }
      });
    } else if (prm.type === "select") {
      ctl = document.createElement("calcite-select");
      Object.assign(ctl, { scale: "s", label: prm.label });
      for (const o of prm.options) {
        const opt = document.createElement("calcite-option");
        Object.assign(opt, { value: o, textContent: o, selected: o === p.values[prm.key] });
        ctl.appendChild(opt);
      }
      ctl.addEventListener("calciteSelectChange", () => { p.values[prm.key] = ctl.value; runPreset(p); });
    } else {
      ctl = document.createElement("calcite-input");
      Object.assign(ctl, { scale: "s", value: p.values[prm.key], label: prm.label });
      ctl.addEventListener("calciteInputChange", () => { p.values[prm.key] = ctl.value; });
      ctl.addEventListener("keydown", (e) => e.key === "Enter" && (p.values[prm.key] = ctl.value, runPreset(p)));
    }
    lab.appendChild(ctl);
    paramsEl.appendChild(lab);
  }
  const bar = document.createElement("div");
  bar.className = "preset-actions";
  const run = Object.assign(document.createElement("calcite-button"), { scale: "s", iconStart: "play", textContent: "Run" });
  run.addEventListener("click", () => runPreset(p));
  const ai = Object.assign(document.createElement("calcite-button"), { scale: "s", appearance: "outline", iconStart: "speech-bubbles", textContent: "Ask AI about this" });
  ai.addEventListener("click", () => askAssistant(p.ask(p.values)));
  bar.append(run, ai);
  paramsEl.appendChild(bar);
}
listEl.addEventListener("calciteListChange", () => {
  const sel = listEl.selectedItems?.[0];
  if (!sel) return;
  const p = PRESETS[Number(sel.value)];
  showPreset(p);
  runPreset(p);
});
function askAssistant(text) {
  setAssistantOpen(true);
  assistant.submitMessage(text).catch((err) => console.warn("[assistant]", err));
}
$("run").addEventListener("click", () => {
  patternEl.innerHTML = `<span class="edge">Custom query</span>`;
  executeQuery();
});
$("chart-layout").addEventListener("calciteSelectChange", async (e) => {
  await linkChart.applyLayout?.(e.target.value).catch?.(() => {});
  chartEl.view?.goTo(linkChart.diagramNodesExtent?.expand(1.5)).catch(() => {});
});

// ===========================================================================
// Route planner
// ===========================================================================
const modesEl = $("modes");
for (const m of RS.travelModes) {
  const lab = document.createElement("calcite-label");
  lab.layout = "inline";
  lab.scale = "s";
  lab.innerHTML = `<calcite-checkbox value="${esc(m.id)}" ${RS.defaultModes.includes(m.id) ? "checked" : ""}></calcite-checkbox>
    <span class="dot" style="background:${m.color}"></span>${esc(m.label)}`;
  modesEl.appendChild(lab);
}
const modeInfo = (id) => RS.travelModes.find((m) => m.id === id) ?? { id, label: id, color: "#ffffff" };
const od = { origin: null, destinations: [] }; // destinations: one entry per row (stop or null)
const PIN = (color) => ({ type: "simple-marker", style: "circle", size: 13, color, outline: { color: "#fff", width: 2 } });

function drawOD() {
  odLayer.removeAll();
  const add = (s, color, label, title) => {
    const geometry = { type: "point", x: s.x, y: s.y, spatialReference: { wkid: 4326 } };
    odLayer.add(new Graphic({ geometry, symbol: PIN(color), attributes: { name: s.name }, popupTemplate: { title } }));
    if (label) odLayer.add(new Graphic({ geometry, symbol: { type: "text", text: label, color: "#fff", font: { size: 8, weight: "bold" }, yoffset: -3 } }));
  };
  if (od.origin) add(od.origin, "#34ac46", "", `Origin: ${od.origin.name}`);
  od.destinations.forEach((s, i) => s && add(s, "#da4d1e", String(i + 1), `Destination ${i + 1}: ${s.name}`));
}
/** which = "origin" | "destination" (first row) | row index */
function setStop(which, stop) {
  if (which === "origin") {
    od.origin = stop;
    $("origin").inputValue = stop?.name ?? "";
  } else {
    const i = which === "destination" ? 0 : which;
    while (od.destinations.length <= i) addDestRow();
    od.destinations[i] = stop;
    destInput(i).inputValue = stop?.name ?? "";
  }
  drawOD();
}

/** Knowledge graph → route planner: put a graph entity in as origin/destination. */
function setStopFromGraph(which, stop) {
  let label = "Origin";
  if (which === "origin") setStop("origin", stop);
  else {
    const free = od.destinations.findIndex((d) => !d);
    const i = free >= 0 ? free : od.destinations.length;
    if (i >= MAX_DEST) return void ($("route-msg").textContent = `Up to ${MAX_DEST} destinations.`);
    setStop(i, stop);
    label = `Destination ${i + 1}`;
  }
  const tab = $("tab-route");
  if (tab) tab.selected = true;
  const ready = od.origin && od.destinations.some(Boolean);
  $("route-msg").textContent = `${label} set from the knowledge graph — ${ready ? "add more destinations or click Compare routes." : `now set the ${which === "origin" ? "destination" : "origin"}.`}`;
  setStatus(`${stop.name} → ${label.toLowerCase()}`, "brand");
}
reactiveUtils.on(() => view.popup, "trigger-action", (e) => {
  if (!/^route-(from|to)$/.test(e.action.id)) return;
  const f = view.popup.selectedFeature;
  let g = f?.geometry;
  if (!g) return;
  if (g.spatialReference?.isWebMercator) g = webMercatorUtils.webMercatorToGeographic(g);
  const name = f.attributes?.name ?? "Selected facility";
  setStopFromGraph(e.action.id === "route-from" ? "origin" : "destination", { name: `${name} (${f.attributes?.type ?? typeInfo(f.layer?.title).label})`, x: g.x, y: g.y });
  view.closePopup?.();
});

/** Facility name → {name, x, y, id, type} from the knowledge graph (ferry ports and ports first). */
async function findFacility(name) {
  const t = String(name).toLowerCase().replace(/\b(pelabuhan|port|ferry|terminal)\b/g, "").trim();
  for (const type of ["FerryPort", "SeaPort", "Airport", "RailStation", "SpecialTerminal"]) {
    const hit = (await facilityPoints(type).catch(() => [])).find((f) => String(f.name).toLowerCase().includes(t));
    if (hit) return { name: `${hit.name} (${typeInfo(type).label})`, x: hit.x, y: hit.y, id: hit.id, type };
  }
  throw new Error(`Facility not found in the knowledge graph: ${name}`);
}

/** Place name → {name, x, y}. World geocoder first, then knowledge graph facilities by name. */
async function geocode(text) {
  try {
    const res = await locator.addressToLocations(CONFIG.geocodeUrl, {
      address: { SingleLine: text }, countryCode: CONFIG.geocodeCountries ?? "IDN", maxLocations: 1, outFields: ["PlaceName", "Region", "Type"],
    });
    const c = res?.[0];
    if (c) return { name: c.address, x: c.location.longitude ?? c.location.x, y: c.location.latitude ?? c.location.y };
  } catch (e) {
    console.warn("[geocode] world geocoder failed, trying the knowledge graph", e.message);
  }
  const t = text.replace(/'/g, "\\'").toLowerCase();
  for (const type of ["SeaPort", "Airport", "FerryPort", "RailStation", "SpecialTerminal"]) {
    const rows = await queryRows(`MATCH (n:${type}) WHERE toLower(n.name) CONTAINS '${t}' AND n.shape IS NOT NULL RETURN n.name, n.shape LIMIT 1`).catch(() => []);
    const p = asPoint(rows[0]?.[1]);
    if (p) return { name: `${rows[0][0]} (${typeInfo(type).label})`, x: p.x, y: p.y };
  }
  throw new Error(`Place not found: ${text}`);
}
// ---- place search with suggestions: knowledge graph facilities + World geocoder ----------------
const SUGGEST_TYPES = ["SeaPort", "FerryPort", "Airport", "RailStation", "ColdStorage", "SpecialTerminal"];
const TYPE_ICON = { SeaPort: "anchor", FerryPort: "sea", Airport: "plane", RailStation: "train", ColdStorage: "snow-thermometer", SpecialTerminal: "organization" };
const POPULAR = ["Tg. Priok", "Tanjung Perak", "Makasar/Makasar New Port", "Belawan", "Panjang", "Balikpapan", "Bakauheni", "Merak", "Ketapang", "Gilimanuk", "Soekarno Hatta", "Juanda"];
async function placeSuggestions(text, scope) {
  const t = text.trim().toLowerCase();
  const kgTypes = scope === "all" ? SUGGEST_TYPES : scope === "place" ? [] : [scope];
  const kg = [];
  for (const type of kgTypes) {
    for (const f of await facilityPoints(type).catch(() => [])) {
      const n = String(f.name ?? "").toLowerCase();
      if (!t ? POPULAR.some((x) => x.toLowerCase() === n) : n.includes(t)) kg.push({ ...f, score: n.startsWith(t) ? 0 : 1 });
    }
  }
  kg.sort((a, b) => a.score - b.score || String(a.name).length - String(b.name).length);
  let places = [];
  if (t.length >= 2 && (scope === "all" || scope === "place")) {
    places = await esriRequest(`${CONFIG.geocodeUrl}/suggest`, { query: { text: t, countryCode: CONFIG.geocodeCountries ?? "IDN", maxSuggestions: 6, f: "json" } })
      .then(({ data }) => data.suggestions ?? []).catch(() => []);
  }
  return { kg: kg.slice(0, scope === "all" ? 7 : 12), places, coords: parseCoords(text) };
}
/** "1.2644, 103.8222" or "-6.1, 106.88" (lat, long; long, lat is also offered when it fits) → [{name, x, y}] */
function parseCoords(text) {
  const m = String(text).trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!m) return [];
  const a = Number(m[1]), b = Number(m[2]);
  const out = [];
  if (Math.abs(a) <= 90 && Math.abs(b) <= 180) out.push({ name: `${a.toFixed(5)}, ${b.toFixed(5)}`, x: b, y: a, hint: "Latitude, longitude" });
  if (Math.abs(b) <= 90 && Math.abs(a) <= 180 && a !== b) out.push({ name: `${b.toFixed(5)}, ${a.toFixed(5)}`, x: a, y: b, hint: "Read as longitude, latitude" });
  return out;
}
/** Turn a calcite-autocomplete into a place picker. onPick({name, x, y, id?, type?}). */
function attachPlaceSuggest(el, onPick, { scopeEl, defaultScope = "all", onError } = {}) {
  const store = new Map();
  let seq = 0, pickedAt = 0, timer;
  const fill = ({ kg, places, coords = [] }) => {
    el.replaceChildren();
    store.clear();
    if (coords.length) {
      const g = document.createElement("calcite-autocomplete-item-group");
      g.heading = "Coordinates";
      coords.forEach((c, i) => {
        const it = document.createElement("calcite-autocomplete-item");
        Object.assign(it, { value: `xy|${i}`, heading: c.name, description: c.hint, iconStart: "pin-tear" });
        store.set(`xy|${i}`, c);
        g.appendChild(it);
      });
      el.appendChild(g);
    }
    const group = (heading, items) => {
      if (!items.length) return;
      const g = document.createElement("calcite-autocomplete-item-group");
      g.heading = heading;
      for (const [value, heading2, desc, icon, data] of items) {
        const it = document.createElement("calcite-autocomplete-item");
        Object.assign(it, { value, heading: heading2, description: desc, iconStart: icon });
        store.set(value, data);
        g.appendChild(it);
      }
      el.appendChild(g);
    };
    group("Knowledge graph facilities", kg.map((f) => [`kg|${f.type}|${f.id}`, f.name, typeInfo(f.type).label, TYPE_ICON[f.type] ?? "point", f]));
    group("Places, roads & addresses (World geocoder)", places.map((s, i) => [`geo|${i}|${s.magicKey}`, s.text, "Place", "pin", s]));
    el.open = coords.length + kg.length + places.length > 0;
  };
  const refresh = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++seq;
      const res = await placeSuggestions(el.inputValue ?? "", scopeEl?.value || defaultScope);
      if (mine === seq) fill(res);
    }, 220);
  };
  el.addEventListener("calciteAutocompleteTextInput", refresh);
  el.addEventListener("focusin", () => { if (!el.inputValue) refresh(); });
  scopeEl?.addEventListener("calciteSelectChange", refresh);
  el.addEventListener("calciteAutocompleteChange", async () => {
    const v = el.value;
    const data = store.get(v);
    if (!data) return;
    pickedAt = Date.now();
    try {
      let stop;
      if (v.startsWith("xy|")) {
        stop = { name: data.name, x: data.x, y: data.y };
      } else if (v.startsWith("kg|")) {
        stop = { name: `${data.name} (${typeInfo(data.type).label})`, x: data.x, y: data.y, id: data.id, type: data.type };
      } else {
        const c = (await locator.addressToLocations(CONFIG.geocodeUrl, { address: { SingleLine: data.text }, magicKey: data.magicKey, maxLocations: 1, outFields: ["PlaceName"] }))?.[0];
        if (!c) throw new Error(`Place not found: ${data.text}`);
        stop = { name: c.address, x: c.location.longitude ?? c.location.x, y: c.location.latitude ?? c.location.y };
      }
      el.inputValue = stop.name;
      el.open = false;
      onPick(stop);
    } catch (err) {
      onError?.(err.message);
    }
  });
  // Enter without picking a suggestion → geocode the typed text
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const typed = el.inputValue;
    setTimeout(async () => {
      if (Date.now() - pickedAt < 600 || !typed) return;
      try {
        const stop = parseCoords(typed)[0] ?? (await geocode(typed));
        el.inputValue = stop.name;
        el.open = false;
        onPick(stop);
      } catch (err) {
        onError?.(err.message);
      }
    }, 300);
  });
}
attachPlaceSuggest($("origin"), (stop) => { setStop("origin", stop); $("route-msg").textContent = ""; },
  { scopeEl: $("origin-scope"), onError: (m) => ($("route-msg").textContent = m) });

// ---- map search: go to a place, road, terminal, rail station, coordinates or my location ----------------
const searchLayer = new GraphicsLayer({ title: "Search result", listMode: "hide" });
mapEl.map.add(searchLayer);
const SEARCH_PIN = { type: "simple-marker", style: "circle", size: 16, color: [0, 160, 255, 0.9], outline: { color: [255, 255, 255], width: 2.5 } };
function goToSearchResult(stop) {
  searchLayer.removeAll();
  const geometry = { type: "point", x: stop.x, y: stop.y, spatialReference: { wkid: 4326 } };
  const kind = stop.type ? typeInfo(stop.type).label : "Place";
  const name = stop.type ? stop.name.replace(/\s*\([^)]*\)$/, "") : stop.name; // route actions add the type again
  const g = new Graphic({
    geometry, symbol: SEARCH_PIN, attributes: { name, type: kind },
    popupTemplate: { title: "{name}", content: `${esc(kind)} · ${stop.y.toFixed(5)}, ${stop.x.toFixed(5)}`, actions: ROUTE_ACTIONS },
  });
  searchLayer.add(g);
  showSplit();
  view.goTo({ target: geometry, zoom: stop.type ? 14 : 15 }).then(() => view.openPopup({ features: [g], location: geometry })).catch(() => {});
  setStatus(`${stop.name} on the map`, "brand");
  if (stop.type && stop.id) showNodeDetail(stop.type, stop.id); // shows details if the facility is in the current graph result
}
attachPlaceSuggest($("map-search"), goToSearchResult, { scopeEl: $("map-search-scope"), onError: (m) => setStatus(m, "warning") });
$("map-search-locate").addEventListener("click", () => {
  setStatus("Finding your location…", "neutral");
  $("locate").locate().catch(() => {}); // result and errors are reported by the locate button's events
});
$("map-search-clear").addEventListener("click", () => {
  searchLayer.removeAll();
  $("map-search").inputValue = "";
  view.closePopup?.();
});

// ---- destinations: add / remove rows ------------------------------------------------------
const MAX_DEST = 10;
const destListEl = $("dest-list");
const destRows = () => [...destListEl.children];
const destInput = (i) => destRows()[i]?.querySelector("calcite-autocomplete");
function addDestRow(stop = null) {
  if (od.destinations.length >= MAX_DEST) return null;
  od.destinations.push(stop);
  const row = document.createElement("div");
  row.className = "od-row dest-row";
  row.innerHTML = `<span class="dest-n"></span>
    <calcite-select class="scope" scale="s" label="Search destination in">${$("origin-scope").innerHTML}</calcite-select>
    <calcite-autocomplete scale="s" icon="search"></calcite-autocomplete>
    <calcite-action icon="cursor-click" text="Pick on map" scale="s" class="pick"></calcite-action>
    <calcite-action icon="x" text="Remove destination" scale="s" class="remove"></calcite-action>`;
  destListEl.appendChild(row);
  const ac = row.querySelector("calcite-autocomplete");
  const idx = () => destRows().indexOf(row);
  attachPlaceSuggest(ac, (s) => { od.destinations[idx()] = s; drawOD(); $("route-msg").textContent = ""; },
    { scopeEl: row.querySelector("calcite-select"), onError: (m) => ($("route-msg").textContent = m) });
  ac.addEventListener("calciteAutocompleteTextInput", () => { if (!ac.inputValue) { od.destinations[idx()] = null; drawOD(); } });
  row.querySelector(".pick").addEventListener("click", () => pick(idx()));
  row.querySelector(".remove").addEventListener("click", () => removeDestRow(row));
  if (stop) ac.inputValue = stop.name;
  refreshDestRows();
  return row;
}
function removeDestRow(row) {
  const i = destRows().indexOf(row);
  if (od.destinations.length === 1) {
    od.destinations[0] = null;
    row.querySelector("calcite-autocomplete").inputValue = "";
  } else {
    od.destinations.splice(i, 1);
    row.remove();
  }
  refreshDestRows();
  drawOD();
}
function refreshDestRows() {
  const n = od.destinations.length;
  destRows().forEach((r, i) => {
    r.querySelector(".dest-n").textContent = String(i + 1);
    const ac = r.querySelector("calcite-autocomplete");
    ac.placeholder = n > 1 ? `Destination ${i + 1} — place or facility` : "Destination — type a place or facility";
    ac.label = `Destination ${i + 1}`;
  });
  $("trip-type").hidden = n < 2;
  $("add-dest").disabled = n >= MAX_DEST;
}
/** Replace all destinations (used by the AI assistant). */
function setDestinations(list) {
  destListEl.replaceChildren();
  od.destinations = [];
  for (const s of list.slice(0, MAX_DEST)) addDestRow(s);
  if (!od.destinations.length) addDestRow();
  drawOD();
}
$("add-dest").addEventListener("click", () => {
  addDestRow();
  destInput(od.destinations.length - 1)?.setFocus?.();
});
addDestRow();
// Optional disruption: a facility to avoid (e.g. a closed ferry port) → point barrier on the road network
od.avoid = null;
attachPlaceSuggest($("avoid"), (stop) => {
  od.avoid = stop;
  $("route-msg").textContent = `Routes will avoid ${stop.name}.`;
}, { defaultScope: "FerryPort", scopeEl: $("avoid-scope"), onError: (m) => ($("route-msg").textContent = m) });
$("avoid").addEventListener("calciteAutocompleteTextInput", () => { if (!$("avoid").inputValue) od.avoid = null; });
$("avoid-clear").addEventListener("click", () => { od.avoid = null; $("avoid").inputValue = ""; $("route-msg").textContent = ""; });
let picking = null;
function pick(which) {
  picking = which;
  $("route-msg").textContent = `Click the map to set the ${which === "origin" ? "origin" : `destination ${which + 1}`}.`;
  view.container.style.cursor = "crosshair";
}
$("pick-origin").addEventListener("click", () => pick("origin"));
view.on("click", (e) => {
  if (!picking) return;
  e.stopPropagation();
  const { longitude: x, latitude: y } = e.mapPoint;
  setStop(picking, { name: `${y.toFixed(4)}, ${x.toFixed(4)}`, x, y });
  picking = null;
  view.container.style.cursor = "";
  $("route-msg").textContent = "";
});

// ---- call the route service ---------------------------------------------------------
// ArcGIS Online World Route (road + ferry): same result shape as the multimodal GP tool (one ROAD leg)
let agolModesP;
let agolAuthP;
async function ensureAgolAuth() {
  agolAuthP ??= (async () => {
    const [IM] = await $arcgis.import(["@arcgis/core/identity/IdentityManager.js"]);
    // Signs in to the tiger org (OAuth redirect on first use), then sends its token with World Route requests
    const cred = await IM.getCredential(`${CONFIG.aiPortalUrl}/sharing`);
    esriConfig.request.interceptors.push({
      urls: [new URL(RS.url).origin, "https://route-api.arcgis.com", "https://logistics.arcgis.com"],
      before: (p) => {
        p.requestOptions.query = { ...(p.requestOptions.query ?? {}), token: cred.token };
      },
    });
  })().catch((e) => {
    agolAuthP = null;
    throw e;
  });
  return agolAuthP;
}
function circle(c, km, n = 48) {
  const k = 111.32 * Math.cos((c.y * Math.PI) / 180);
  const ring = Array.from({ length: n + 1 }, (_, i) => {
    const a = (i / n) * 2 * Math.PI;
    return [c.x + (km * Math.cos(a)) / k, c.y + (km * Math.sin(a)) / 110.57];
  });
  return { type: "polygon", rings: [ring], spatialReference: { wkid: 4326 } };
}
async function agolTravelMode(name) {
  await ensureAgolAuth();
  agolModesP ??= networkService.fetchServiceDescription(RS.url).then((d) => d.supportedTravelModes ?? []);
  const tm = (await agolModesP).find((t) => t.name === name);
  if (!tm) throw new Error(`Travel mode not available: ${name}`);
  return tm;
}
async function solveAgol(mode, stopList, tons, barriers = [], optimize = false) {
  await ensureAgolAuth();
  agolModesP ??= networkService.fetchServiceDescription(RS.url).then((d) => d.supportedTravelModes ?? []);
  const travelMode = (await agolModesP).find((t) => t.name === mode);
  if (!travelMode) throw new Error(`Travel mode not available: ${mode}`);
  const stops = new FeatureSet({
    features: stopList.map((s, i) => new Graphic({
      geometry: { type: "point", x: s.x, y: s.y, spatialReference: { wkid: 4326 } },
      attributes: { Name: String(s.name).slice(0, 100), RouteName: "Trip", Sequence: i + 1 },
    })),
  });
  const params = new RouteParameters({
    stops, travelMode, returnDirections: false, returnRoutes: true, returnStops: true,
    findBestSequence: optimize && stopList.length > 2, preserveFirstStop: true, preserveLastStop: false,
    outSpatialReference: { wkid: 4326 }, accumulateAttributes: ["Kilometers", "TravelTime", "TruckTravelTime"],
  });
  if (barriers.length) {
    // A 3 km closed area around each facility blocks its access roads and ferry line
    params.polygonBarriers = new FeatureSet({
      features: barriers.map((b) => new Graphic({ geometry: circle(b, 3), attributes: { Name: String(b.name).slice(0, 100), BarrierType: 0 } })),
    });
  }
  const res = await routeRest.solve(RS.url, params);
  const rr = res.routeResults?.[0]?.route;
  if (!rr) throw new Error("No route returned");
  const a = rr.attributes;
  const km = a.Total_Kilometers ?? (a.Total_Miles != null ? a.Total_Miles * 1.609344 : 0);
  const minutes = (/^Trucking/.test(mode) ? a.Total_TruckTravelTime : a.Total_TravelTime) ?? a.Total_TravelTime ?? a.Total_Minutes ?? 0;
  const costTon = km * (RS.roadCostRpPerTonKm ?? 500);
  return {
    mode,
    attributes: { travel_mode: mode, mode_chain: "ROAD (incl. ferries in the road network)", total_km: Math.round(km * 10) / 10,
      total_minutes: Math.round(minutes), hours: Math.round(minutes / 6) / 10, cost_rp_ton: Math.round(costTon), cost_rp_total: Math.round(costTon * tons), tons },
    geometry: rr.geometry,
    legs: agolSegments(res.routeResults[0].stops, stopList, mode, km, minutes, tons),
  };
}
/** One ROAD segment per pair of consecutive stops, from the cumulative km/time on the solved stops. */
function agolSegments(stopGraphics, stopList, mode, km, minutes, tons) {
  const rate = RS.roadCostRpPerTonKm ?? 500;
  const seg = (i, a, b, k, m) => ({ seq: i + 1, mode: "ROAD", km: Math.round(k * 10) / 10, minutes: Math.round(m), cost_rp_ton: Math.round(k * rate),
    cost_rp_total: Math.round(k * rate * tons), from_name: a, to_name: b });
  const st = (stopGraphics ?? []).map((g) => g.attributes).sort((a, b) => a.Sequence - b.Sequence);
  const cumT = (a) => (/^Trucking/.test(mode) ? a.Cumul_TruckTravelTime : a.Cumul_TravelTime) ?? a.Cumul_TravelTime ?? 0;
  if (st.length < 2 || st[0].Cumul_Kilometers == null) return [seg(0, stopList[0].name, stopList.at(-1).name, km, minutes)];
  return st.slice(1).map((b, i) => seg(i, st[i].Name, b.Name, b.Cumul_Kilometers - st[i].Cumul_Kilometers, cumT(b) - cumT(st[i])));
}

// ---- Truck + rail (KAI Logistik): truck first mile → rail → truck last mile -------------------------
const COSTS = CONFIG.costs ?? {};
const straightKm = (a, b) => {
  const k = 111.32 * Math.cos((((a.y + b.y) / 2) * Math.PI) / 180);
  return Math.hypot((a.x - b.x) * k, (a.y - b.y) * 110.57);
};
const titleCase = (s) => String(s ?? "").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
let railLinksP;
function railLinks() {
  railLinksP ??= (async () => {
    const links = (CONFIG.rail?.links ?? []).map((l) => ({ ...l, source: "KAI Logistik service" }));
    if (knowledgeGraph) {
      const rows = await queryRows("MATCH (a:RailStation)-[c:CONNECTS_TO]->(b:RailStation) RETURN a.name, a.shape, b.name, b.shape, c.km").catch(() => []);
      for (const [an, as, bn, bs, km] of rows) {
        const pa = asPoint(as), pb = asPoint(bs);
        if (pa && pb) links.push({ name: `${titleCase(an)} – ${titleCase(bn)}`, a: { name: titleCase(an), x: pa.x, y: pa.y }, b: { name: titleCase(bn), x: pb.x, y: pb.y }, km, source: "rail freight relation (graph)" });
      }
    }
    return links;
  })();
  return railLinksP;
}
// ---- rail track routing: shortest path on the Kemenhub track network (app/data/rail_graph.json,
//      built by tools/build_rail_graph.py from RELKA_LN + the multimodal network's rail relations)
let railGraphP;
function railGraph() {
  railGraphP ??= fetch("./data/rail_graph.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((g) => {
      if (!g) return null;
      const adj = Array.from({ length: g.nodes.length }, () => []);
      for (const [a, b, d] of g.edges) { adj[a].push(b, d); adj[b].push(a, d); }
      return { nodes: g.nodes, adj };
    })
    .catch(() => null);
  return railGraphP;
}
function nearestTrackNode(G, p, maxKm = 3) {
  let best = -1, bd = maxKm;
  for (let i = 0; i < G.nodes.length; i++) {
    const n = G.nodes[i];
    if (Math.abs(n[0] - p.x) > 0.05 || Math.abs(n[1] - p.y) > 0.05) continue;
    const d = straightKm(p, { x: n[0], y: n[1] });
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}
/** Shortest track path between two terminals → {km, paths} or null (no track within 3 km / not connected). */
async function trackPath(a, b) {
  const G = await railGraph();
  if (!G) return null;
  const s = nearestTrackNode(G, a), t = nearestTrackNode(G, b);
  if (s < 0 || t < 0) return null;
  const dist = new Float64Array(G.nodes.length).fill(Infinity);
  const prev = new Int32Array(G.nodes.length).fill(-1);
  const heap = [[0, s]];
  const push = (item) => { heap.push(item); let i = heap.length - 1; while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  dist[s] = 0;
  while (heap.length) {
    const [d, u] = pop();
    if (u === t) break;
    if (d > dist[u]) continue;
    const e = G.adj[u];
    for (let k = 0; k < e.length; k += 2) {
      const v = e[k], nd = d + e[k + 1];
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; push([nd, v]); }
    }
  }
  if (!Number.isFinite(dist[t])) return null;
  const coords = [];
  for (let u = t; u !== -1; u = prev[u]) coords.push(G.nodes[u]);
  coords.reverse();
  return { km: Math.round(dist[t] * 10) / 10, paths: [[[a.x, a.y], ...coords, [b.x, b.y]]] };
}

async function solveTruckRail(mode, stopList, tons, barriers = [], roadBarriers = barriers) {
  if (stopList.length !== 2) throw new Error("Truck + rail compares one origin with one destination — choose \"Separate trip to each\".");
  const [o, d] = stopList;
  const max = CONFIG.rail?.maxAccessKm ?? 120;
  const cands = (await railLinks())
    .flatMap((l) => [[l.a, l.b, l], [l.b, l.a, l]])
    .map(([a, b, l]) => ({ a, b, l, fm: straightKm(o, a), lm: straightKm(b, d) }))
    .filter((c) => c.fm <= max && c.lm <= max && straightKm(c.a, c.b) > straightKm(o, d) * 0.4)
    // a closed facility (avoid) also closes rail terminals within 3 km of it (e.g. Priok flooding → Sungai Lagoa)
    .filter((c) => !barriers.some((b) => straightKm(b, c.a) < 3 || straightKm(b, c.b) < 3))
    .sort((x, y) => (x.fm + x.lm) - (y.fm + y.lm));
  if (!cands.length) throw new Error(`No rail link with terminals within ${max} km of both the origin and the destination.`);
  const c = cands[0];
  const truck = (from, to) => (straightKm(from, to) < 1 ? null : solveAgol("Trucking Time", [from, to], tons, roadBarriers));
  const [fm, lm, track] = await Promise.all([truck(o, c.a), truck(c.b, d), trackPath(c.a, c.b)]);
  // Track distance when the rail network connects the terminals; else the relation's km; else an estimate
  const railKm = Math.round((track?.km ?? c.l.km ?? straightKm(c.a, c.b) * (CONFIG.rail?.circuity ?? 1.12)) * 10) / 10;
  const railMin = (railKm / (COSTS.railSpeedKmh ?? 45)) * 60;
  const tr = COSTS.railTransferMin ?? 360;
  const legs = [];
  const roadLeg = (r, from, to) => r && legs.push({ mode: "ROAD", km: r.attributes.total_km, minutes: r.attributes.total_minutes, from_name: from, to_name: to });
  roadLeg(fm, o.name, `${c.a.name} rail terminal`);
  legs.push({ mode: "transfer@RAIL", minutes: tr, km: 0, from_name: `RAIL access ${c.a.name}`, to_name: c.a.name });
  legs.push({ mode: "RAIL", km: railKm, minutes: Math.round(railMin), from_name: c.a.name, to_name: c.b.name, service: c.l.name, estimated: !track && c.l.km == null });
  legs.push({ mode: "transfer@RAIL", minutes: tr, km: 0, from_name: `RAIL access ${c.b.name}`, to_name: c.b.name });
  roadLeg(lm, `${c.b.name} rail terminal`, d.name);
  legs.forEach((l, i) => (l.seq = i + 1));
  const km = legs.reduce((s, l) => s + (l.km || 0), 0);
  const minutes = legs.reduce((s, l) => s + (l.minutes || 0), 0);
  const paths = [...(fm?.geometry?.paths ?? []), ...(lm?.geometry?.paths ?? [])];
  return {
    mode,
    attributes: { travel_mode: mode, mode_chain: `ROAD > RAIL (${c.l.name}) > ROAD`, rail_service: c.l.name, rail_source: c.l.source,
      total_km: Math.round(km * 10) / 10, total_minutes: Math.round(minutes), hours: Math.round(minutes / 6) / 10, tons },
    geometry: paths.length ? { type: "polyline", paths, spatialReference: { wkid: 4326 } } : null,
    legLine: { mode: "RAIL", geometry: { type: "polyline", paths: track?.paths ?? [[[c.a.x, c.a.y], [c.b.x, c.b.y]]], spatialReference: { wkid: 4326 } },
      title: `Rail: ${c.l.name}`, onPath: Boolean(track) },
    legs,
  };
}

// ---- Truck + sea (short sea shipping): truck → port → sea lane → port → truck --------------------------
let seaLinksP;
function seaLinks() {
  seaLinksP ??= queryRows(`MATCH (a:SeaPort)-[c:CONNECTS_TO]->(b:SeaPort) WHERE c.mode = 'SEA' AND ${COSTS.seaPorts?.replaceAll("n.", "a.") ?? "true"} AND ${COSTS.seaPorts?.replaceAll("n.", "b.") ?? "true"} RETURN a.name, a.net_term_id, a.shape, b.name, b.net_term_id, b.shape, c.km`)
    .then((rows) => rows.map(([an, at, as, bn, bt, bs, km]) => {
      const pa = asPoint(as), pb = asPoint(bs);
      return pa && pb ? { a: { name: an, term: at, x: pa.x, y: pa.y }, b: { name: bn, term: bt, x: pb.x, y: pb.y }, km: Number(km) } : null;
    }).filter(Boolean))
    .catch((e) => { seaLinksP = null; throw e; });
  return seaLinksP;
}
async function solveTruckSea(mode, stopList, tons, roadBarriers = [], closed = []) {
  if (stopList.length !== 2) throw new Error("Truck + sea compares one origin with one destination — choose \"Separate trip to each\".");
  const [o, d] = stopList;
  const max = COSTS.seaMaxAccessKm ?? 150;
  const rateT = truckRate(), rateS = seaRate(), hand = COSTS.seaHandlingRpPerTon ?? 75000;
  // Rough cost per ton to rank port pairs: straight-line truck access + sea km + port handling
  const cands = (await seaLinks())
    .flatMap((l) => [[l.a, l.b, l], [l.b, l.a, l]])
    .map(([a, b, l]) => ({ a, b, l, fm: straightKm(o, a), lm: straightKm(b, d) }))
    .filter((c) => c.fm <= max && c.lm <= max && !closed.some((x) => straightKm(x, c.a) < 3 || straightKm(x, c.b) < 3))
    .map((c) => ({ ...c, est: (c.fm + c.lm) * 1.3 * rateT + c.l.km * rateS + 2 * hand }))
    .sort((x, y) => x.est - y.est);
  if (!cands.length) throw new Error(`No sea connection between main/collector ports within ${max} km of both the origin and the destination.`);
  const c = cands[0];
  const truck = (from, to) => (straightKm(from, to) < 1 ? null : solveAgol("Trucking Time", [from, to], tons, roadBarriers));
  const [fm, lm] = await Promise.all([truck(o, c.a), truck(c.b, d)]);
  const seaMin = (c.l.km / (COSTS.seaSpeedKmh ?? 22)) * 60;
  const dwell = COSTS.seaTransferMin ?? 1440;
  const legs = [];
  const roadLeg = (r, from, to) => r && legs.push({ mode: "ROAD", km: r.attributes.total_km, minutes: r.attributes.total_minutes, from_name: from, to_name: to });
  roadLeg(fm, o.name, `${c.a.name} port`);
  legs.push({ mode: "transfer@SEA", minutes: dwell, km: 0, from_name: `SEA access ${c.a.name}`, to_name: c.a.name });
  legs.push({ mode: "SEA", km: Math.round(c.l.km * 10) / 10, minutes: Math.round(seaMin), from_name: c.a.name, to_name: c.b.name });
  legs.push({ mode: "transfer@SEA", minutes: dwell, km: 0, from_name: `SEA access ${c.b.name}`, to_name: c.b.name });
  roadLeg(lm, `${c.b.name} port`, d.name);
  legs.forEach((l, i) => (l.seq = i + 1));
  const km = legs.reduce((s, l) => s + (l.km || 0), 0);
  const minutes = legs.reduce((s, l) => s + (l.minutes || 0), 0);
  const paths = [...(fm?.geometry?.paths ?? []), ...(lm?.geometry?.paths ?? [])];
  const lane = linkPath({ rec: { properties: { net_term_id: c.a.term } }, x: c.a.x, y: c.a.y }, { rec: { properties: { net_term_id: c.b.term } }, x: c.b.x, y: c.b.y });
  return {
    mode,
    attributes: { travel_mode: mode, mode_chain: `ROAD > SEA (${c.a.name} – ${c.b.name}) > ROAD`, sea_link: `${c.a.name} – ${c.b.name}`,
      total_km: Math.round(km * 10) / 10, total_minutes: Math.round(minutes), hours: Math.round(minutes / 6) / 10, tons },
    geometry: paths.length ? { type: "polyline", paths, spatialReference: { wkid: 4326 } } : null,
    legLine: { mode: "SEA", geometry: { type: "polyline", paths: [lane], spatialReference: { wkid: 4326 } }, title: `Sea: ${c.a.name} – ${c.b.name}`, onPath: lane.length > 2 },
    legs,
  };
}

const truckRate = () => Number($("pol-truck")?.value) || COSTS.truckRpPerTonKm || RS.roadCostRpPerTonKm || 500;
const railRate = () => Number($("pol-rail")?.value) || COSTS.railRpPerTonKm || 300;
const seaRate = () => Number($("pol-sea")?.value) || COSTS.seaRpPerTonKm || 300;
/** Cost per ton with the policy settings (VAT, ODOL uplift on trucking) and CO2 per ton, from the segments. */
function priceResult(r, tons) {
  if (r.error || !r.legs) return r;
  const vatOn = $("pol-vat")?.checked ?? true;
  const odol = (Number($("pol-odol")?.value) || 0) / 100;
  const vat = { rail: 0.12, truck: 0.012, sea: 0, ...(COSTS.vat ?? {}) };
  const co2f = COSTS.co2KgPerTonKm ?? {};
  const agol = RS.provider === "agol";
  // cost before VAT: truck (ROAD legs, incl. ODOL) and the main-haul mode (RAIL or SEA, incl. terminal handling)
  let truck = 0, alt = 0, altVat = 0, co2 = 0;
  const altCost = { RAIL: [railRate, COSTS.railHandlingRpPerTon ?? 50000, vat.rail], SEA: [seaRate, COSTS.seaHandlingRpPerTon ?? 75000, vat.sea] };
  for (const l of r.legs) {
    const m = String(l.mode);
    if (m.startsWith("transfer")) {
      const ac = altCost[m.split("@")[1]];
      if (agol && ac) {
        alt += ac[1]; altVat = ac[2];
        l.cost_rp_ton = Math.round(ac[1] * (vatOn ? 1 + ac[2] : 1));
      }
    } else {
      co2 += (l.km || 0) * (co2f[m] ?? 0);
      if (agol && m === "ROAD") {
        const v = l.km * truckRate() * (1 + odol);
        truck += v;
        l.cost_rp_ton = Math.round(v * (vatOn ? 1 + vat.truck : 1));
      } else if (agol && altCost[m]) {
        const v = l.km * altCost[m][0]();
        alt += v; altVat = altCost[m][2];
        l.cost_rp_ton = Math.round(v * (vatOn ? 1 + altCost[m][2] : 1));
      }
    }
    if (l.cost_rp_ton != null) l.cost_rp_total = l.cost_rp_ton * tons;
  }
  const a = r.attributes;
  a.co2_kg_ton = Math.round(co2 * 10) / 10;
  if (agol) {
    const total = truck * (vatOn ? 1 + vat.truck : 1) + alt * (vatOn ? 1 + altVat : 1);
    Object.assign(a, { cost_rp_ton: Math.round(total), cost_rp_total: Math.round(total * tons),
      vat_rp_ton: Math.round(vatOn ? truck * vat.truck + alt * altVat : 0), _truckBase: truck / (1 + odol), _altBase: alt, _altVat: altVat });
  }
  return r;
}
/** Truck only vs each truck + rail / truck + sea option: saving, CO2 and the truck cost increase at which it breaks even. */
function modeVerdicts(results) {
  const ok = results.filter((r) => !r.error && r.destIndex == null);
  const truckR = ok.find((r) => r.mode === "Trucking Time") ?? ok.find((r) => !modeInfo(r.mode).kind);
  if (!truckR) return [];
  const vatOn = $("pol-vat")?.checked ?? true;
  const vt = vatOn ? (COSTS.vat?.truck ?? 0.012) : 0;
  const T = truckR.attributes;
  return ok.filter((r) => modeInfo(r.mode).kind).map((altR) => {
    const R = altR.attributes;
    const diff = T.cost_rp_ton - R.cost_rp_ton; // > 0 → alternative cheaper
    const co2Saved = T.co2_kg_ton - R.co2_kg_ton;
    const va = vatOn ? (R._altVat ?? 0) : 0;
    // (1+u)(1+vt)(Tb - Ab) = Alt(1+va)  →  u, relative to truck costs without ODOL
    const gap = (T._truckBase ?? 0) - (R._truckBase ?? 0);
    const breakEven = gap > 0 ? Math.round(((R._altBase * (1 + va)) / ((1 + vt) * gap) - 1) * 100) : null;
    return { mode: altR.mode, label: modeInfo(altR.mode).kind === "rail" ? "Rail" : "Sea", cheaper: diff > 0,
      saving_rp_ton: Math.round(diff), saving_pct: Math.round((diff / T.cost_rp_ton) * 100),
      co2_saved_kg_ton: Math.round(co2Saved * 10) / 10, co2_saved_t_shipment: Math.round((co2Saved * (T.tons ?? 20)) / 100) / 10,
      extra_hours: Math.round((R.hours - T.hours) * 10) / 10, break_even_truck_cost_increase_pct: breakEven };
  });
}

async function solveOne(mode, stopList, tons, barriers = [], optimize = false) {
  if (RS.provider === "agol") {
    // A closed rail station closes the terminal only; ports and ferry ports also close the roads around them
    const road = barriers.filter((b) => b.type !== "RailStation");
    if (modeInfo(mode).kind === "rail") return solveTruckRail(mode, stopList, tons, barriers, road);
    if (modeInfo(mode).kind === "sea") return solveTruckSea(mode, stopList, tons, road, barriers);
    return solveAgol(mode, stopList, tons, road, optimize);
  }
  const stops = {
    geometryType: "esriGeometryPoint",
    spatialReference: { wkid: 4326 },
    fields: [{ name: "Name", type: "esriFieldTypeString", alias: "Name", length: 100 }],
    features: stopList.map((s) => ({ geometry: { x: s.x, y: s.y }, attributes: { Name: String(s.name).slice(0, 100) } })),
  };
  const { data } = await esriRequest(`${RS.url}/execute`, {
    method: "post",
    query: { stops: JSON.stringify(stops), travel_mode: mode, tons, f: "json" },
    timeout: 180_000,
  });
  if (data.error) throw new Error(data.error.message);
  const out = Object.fromEntries((data.results ?? []).map((p) => [p.paramName, p.value]));
  const route = out.routes?.features?.[0];
  if (!route) throw new Error("No route returned");
  return {
    mode,
    attributes: route.attributes,
    geometry: route.geometry ? { type: "polyline", ...route.geometry, spatialReference: out.routes.spatialReference ?? { wkid: 4326 } } : null,
    legs: (out.legs?.features ?? []).map((f) => f.attributes).sort((a, b) => a.seq - b.seq),
  };
}

let lastResults = [];
let lastTrip = { trip: "order", stops: 1 };
let lastTons = 20;
let selectedMode = null;
async function compareRoutes({ origin = od.origin, destinations, modes, tons, avoid = od.avoid ? [od.avoid] : [], trip } = {}) {
  modes ??= [...modesEl.querySelectorAll("calcite-checkbox")].filter((c) => c.checked).map((c) => c.value);
  tons ??= Number($("tons").value) || 20;
  destinations ??= od.destinations.filter(Boolean);
  trip ??= $("trip-type").value || "order";
  if (!origin || !destinations.length) throw new Error("Set an origin and at least one destination first.");
  if (!modes.length) throw new Error("Select at least one travel mode.");
  // One trip through all destinations (in order or best order), or a separate trip from the origin to each
  const jobs = trip === "separate" && destinations.length > 1
    ? destinations.flatMap((d, i) => modes.map((m) => ({ key: `${m}@${i}`, mode: m, stops: [origin, d], dest: d.name, destIndex: i })))
    : modes.map((m) => ({ key: m, mode: m, stops: [origin, ...destinations], optimize: trip === "best" }));
  $("solve").loading = true;
  $("route-msg").textContent = `Solving ${jobs.length} route(s)…`;
  routesLayer.removeAll();
  const settled = await Promise.allSettled(jobs.map((j) => solveOne(j.mode, j.stops, tons, avoid, j.optimize)));
  barrierLayer.removeAll();
  for (const b of avoid) barrierLayer.add(new Graphic({
    geometry: b.type === "RailStation" ? { type: "point", x: b.x, y: b.y, spatialReference: { wkid: 4326 } } : circle(b, 3),
    symbol: b.type === "RailStation" ? { type: "simple-marker", style: "x", size: 16, color: "#ff3b30", outline: { color: "#ff3b30", width: 3 } }
      : { type: "simple-fill", color: [255, 59, 48, 0.25], outline: { color: "#ff3b30", width: 2 } },
    popupTemplate: { title: `Avoided: ${b.name}` },
  }));
  $("solve").loading = false;
  lastResults = settled.map((s, i) => ({
    ...(s.status === "fulfilled" ? s.value : { error: s.reason?.message ?? String(s.reason) }),
    mode: jobs[i].mode, key: jobs[i].key, dest: jobs[i].dest, destIndex: jobs[i].destIndex,
  }));
  lastTrip = { trip: jobs[0]?.destIndex != null ? "separate" : trip, stops: destinations.length };
  lastTons = tons;
  lastResults.forEach((r) => priceResult(r, tons));
  const ok = lastResults.filter((r) => !r.error);
  setSvc("svc-route", ok.length > 0, ok.length ? "Route service OK" : `Route service: ${lastResults[0]?.error}`);
  $("route-msg").textContent = ok.length ? "" : `Route service error: ${lastResults[0]?.error}`;
  for (const r of ok) {
    if (r.geometry) routesLayer.add(new Graphic({
      geometry: r.geometry,
      symbol: { type: "simple-line", color: modeInfo(r.mode).color, width: 3.5 },
      attributes: { ...r.attributes, mode: r.mode, key: r.key },
      popupTemplate: { title: `${modeInfo(r.mode).label}${r.dest ? ` → ${r.dest}` : ""}`, content: "{mode_chain}<br>{total_km} km · {hours} h" },
    }));
    if (r.legLine) routesLayer.add(new Graphic({
      geometry: r.legLine.geometry,
      symbol: { type: "simple-line", color: MODE_COLOR[r.legLine.mode], width: 4, style: "dash" },
      attributes: { mode: r.mode, key: r.key, part: r.legLine.mode },
      popupTemplate: { title: r.legLine.title, content: `${r.legs.find((l) => l.mode === r.legLine.mode)?.km} km — ${r.legLine.onPath ? (r.legLine.mode === "RAIL" ? "along the track (Kemenhub railway lines)" : "along the sea lane (multimodal network)") : "drawn as a straight line between the terminals"}` },
    }));
  }
  renderResults(tons);
  if (!ok.length && avoid.some((b) => b.type !== "RailStation")) {
    // No road/ferry route around the closed facility → show the sea and ferry alternatives from the graph
    $("route-msg").textContent = `No road or ferry route avoids ${avoid.map((b) => b.name).join(", ")} — the road network has no other crossing. The link chart shows the sea and ferry alternatives from the knowledge graph.`;
    const alt = await alternativesAround(avoid[0]).catch(() => null);
    return [{ error: "no_road_route_without_avoided_facility", avoided: avoid.map((b) => b.name), alternatives_in_graph: alt }];
  }
  if (routesLayer.graphics.length) view.goTo(routesLayer.graphics.toArray()).catch(() => {});
  if (ok.length) await selectRoute(ok.reduce((a, b) => (a.attributes.cost_rp_ton <= b.attributes.cost_rp_ton ? a : b)).key);
  const verdict = modeVerdicts(lastResults);
  const out = lastResults.map((r) => (r.error ? { mode: r.mode, ...(r.dest ? { destination: r.dest } : {}), error: r.error } : {
    mode: r.mode, ...(r.dest ? { destination: r.dest } : {}), chain: r.attributes.mode_chain, km: r.attributes.total_km, hours: r.attributes.hours,
    cost_rp_per_ton: r.attributes.cost_rp_ton, cost_rp_total: r.attributes.cost_rp_total, tons,
    co2_kg_per_ton: r.attributes.co2_kg_ton, vat_rp_per_ton: r.attributes.vat_rp_ton,
    ...(currency.code !== "IDR" ? { [`cost_${currency.code.toLowerCase()}_per_ton`]: toCurrency(r.attributes.cost_rp_ton), [`cost_${currency.code.toLowerCase()}_total`]: toCurrency(r.attributes.cost_rp_total) } : {}),
    ...(avoid.length ? { avoided: avoid.map((b) => b.name) } : {}),
    segments: r.legs.filter((l) => !String(l.mode).startsWith("transfer")).map((l) => `${l.mode} ${l.km} km (${l.from_name} → ${l.to_name})`),
    ...(r.corridor ? { facilities_along: r.corridor.map((f) => `${typeInfo(f.type).label} ${f.name} @ km ${Math.round(f.along)}`) } : {}),
  }));
  const display_currency = { code: currency.code, idr_per_unit: currency.idrPerUnit };
  return verdict.length ? { routes: out, truck_vs_alternatives: verdict, policy: { vat: $("pol-vat").checked, truck_cost_increase_pct: Number($("pol-odol").value) || 0 }, display_currency }
    : currency.code !== "IDR" ? { routes: out, display_currency } : out;
}
/** Ferry and sea connections leaving the province of a closed facility (link chart + summary). */
async function alternativesAround(b) {
  if (!b?.id || !knowledgeGraph) return null;
  const prov = (await queryRows(`MATCH (n)-[:LOCATED_IN]->(r:Regency) WHERE n.globalid = ${litS(b.id)} RETURN r.province LIMIT 1`))[0]?.[0];
  if (!prov) return null;
  const queries = [
    `MATCH path=(r1:Regency)<-[:LOCATED_IN]-(a:FerryPort)-[c:CONNECTS_TO]-(z:FerryPort)-[:LOCATED_IN]->(r2:Regency) WHERE r1.province = ${litS(prov)} AND r2.province <> r1.province AND a.globalid <> ${litS(b.id)} RETURN path`,
    `MATCH path=(r1:Regency)<-[:LOCATED_IN]-(a:SeaPort)-[c:CONNECTS_TO]-(z:SeaPort)-[:LOCATED_IN]->(r2:Regency) WHERE r1.province = ${litS(prov)} AND r2.province <> r1.province AND a.hierarchy IN ['Main','Collector'] RETURN path LIMIT 60`,
  ];
  cypherEl.value = queries.join(";\n");
  patternEl.innerHTML = `<span class="edge">Alternatives to ${esc(b.name)} — ferry and sea connections leaving ${esc(prov)}</span>`;
  showSplit();
  const res = await executeQuery({ queries });
  return { province: prov, counts: res.counts_per_type };
}
function repricePolicy() {
  if (!lastResults.length) return;
  lastResults.forEach((r) => priceResult(r, lastTons));
  renderResults(lastTons);
  if (selectedMode) selectRoute(selectedMode);
}
$("pol-vat").addEventListener("calciteCheckboxChange", repricePolicy);
// Currency selector: re-renders the results, legs and link-chart labels in the new currency
{
  const sel = $("currency");
  for (const c of CURRENCIES) {
    const opt = document.createElement("calcite-option");
    opt.value = c.code;
    opt.textContent = c.code;
    opt.title = c.label;
    if (c.code === currency.code) opt.selected = true;
    sel.appendChild(opt);
  }
  sel.addEventListener("calciteSelectChange", () => {
    if (applyCurrency(sel.value) && lastResults.length) {
      renderResults(lastTons);
      if (selectedMode) selectRoute(selectedMode);
    }
  });
}
for (const id of ["pol-odol", "pol-truck", "pol-rail", "pol-sea"]) $(id).addEventListener("calciteInputNumberChange", repricePolicy);
$("solve").addEventListener("click", () => compareRoutes().catch((e) => ($("route-msg").textContent = e.message)));

function renderResults(tons) {
  $("results-block").hidden = false;
  // Group by destination for separate trips; one group otherwise
  const groups = new Map();
  for (const r of lastResults) {
    const g = r.destIndex ?? -1;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const rowHtml = (r, cheapest, fastest) => {
    const m = modeInfo(r.mode);
    if (r.error) return `<tr class="err"><td><span class="dot" style="background:${m.color}"></span>${esc(m.label)}</td><td colspan="5">${esc(r.error)}</td></tr>`;
    const a = r.attributes;
    return `<tr data-key="${esc(r.key)}" tabindex="0">
      <td><span class="dot" style="background:${m.color}"></span>${esc(m.label)}<br><small>${esc(a.mode_chain)}</small></td>
      <td>${fmtInt.format(Math.round(a.total_km))}</td>
      <td class="${a.hours === fastest ? "best" : ""}">${a.hours}</td>
      <td class="${a.cost_rp_ton === cheapest ? "best" : ""}">${fmtRp(a.cost_rp_ton)}</td>
      <td>${fmtRp(a.cost_rp_total)}</td>
      <td>${a.co2_kg_ton ?? "–"}</td></tr>`;
  };
  const body = [...groups].map(([g, rows]) => {
    const ok = rows.filter((r) => !r.error);
    const cheapest = Math.min(...ok.map((r) => r.attributes.cost_rp_ton));
    const fastest = Math.min(...ok.map((r) => r.attributes.hours));
    const head = g >= 0 ? `<tr class="grp"><td colspan="6"><span class="dest-n">${g + 1}</span> To ${esc(rows[0].dest)}</td></tr>` : "";
    return head + rows.map((r) => rowHtml(r, cheapest, fastest)).join("");
  }).join("");
  const tripNote = lastTrip.trip === "separate" ? `Separate trip from the origin to each of the ${lastTrip.stops} destinations.`
    : lastTrip.stops > 1 ? `One trip through ${lastTrip.stops} destinations${lastTrip.trip === "best" ? " in the best order" : " in the order listed"}; cost assumes the full load travels the whole trip.` : "";
  const vatOn = $("pol-vat").checked, odol = Number($("pol-odol").value) || 0;
  const verdict = modeVerdicts(lastResults).map((v) => `<div class="verdict ${v.cheaper ? "good" : "bad"}">
      <strong>${v.cheaper ? `${v.label} is ${fmtRp(v.saving_rp_ton)}/t cheaper (${v.saving_pct}%)` : `${v.label} costs ${fmtRp(-v.saving_rp_ton)}/t more (${-v.saving_pct}%)`}</strong>
      than truck only, saves ${v.co2_saved_kg_ton} kg CO₂ per ton (${v.co2_saved_t_shipment} t for this shipment) and takes ${v.extra_hours >= 0 ? `${v.extra_hours} h longer` : `${-v.extra_hours} h less`}.
      ${v.break_even_truck_cost_increase_pct == null ? `${v.label} cannot break even by raising truck costs (the truck legs to and from the terminals are as long as the trucking route).`
        : v.cheaper ? (v.break_even_truck_cost_increase_pct < 0 ? `${v.label} stays cheaper unless truck costs fall by more than ${-v.break_even_truck_cost_increase_pct}%.` : `Break-even is a ${v.break_even_truck_cost_increase_pct}% truck cost increase; the ODOL setting is above that.`)
        : `${v.label} breaks even if truck costs rise by ${v.break_even_truck_cost_increase_pct}% (e.g. ODOL enforcement).`}</div>`).join("");
  $("results").innerHTML = `${verdict}<table class="res-table"><thead><tr><th>Mode</th><th>km</th><th>Hours</th><th>${esc(currency.symbol)}/ton</th><th>Total (${fmtInt.format(tons)} t)</th><th>CO₂ kg/t</th></tr></thead><tbody>${body}</tbody></table>
    <span class="muted small">${tripNote} ${RS.provider === "agol" ? `Truck ${fmtRp(truckRate())}/ton-km${odol ? ` +${odol}% (ODOL)` : ""}; rail ${fmtRp(railRate())}/ton-km + ${fmtRp(COSTS.railHandlingRpPerTon ?? 50000)}/t per terminal; sea ${fmtRp(seaRate())}/ton-km + ${fmtRp(COSTS.seaHandlingRpPerTon ?? 75000)}/t per port, 24 h port dwell; ${vatOn ? "VAT rail 12%, truck 1.2%, sea 0%" : "no VAT"}. Rail follows the Kemenhub track; sea follows the network's sea lanes.${currency.code !== "IDR" ? ` Converted at Rp ${fmtInt.format(currency.idrPerUnit)} per ${currency.code} (indicative).` : ""} Assumptions, not quotes.` : "Costs use the assumed tariffs in config/cost_parameters.csv (not calibrated)."}</span>`;
  $("results").querySelectorAll("tr[data-key]").forEach((tr) => {
    tr.addEventListener("click", () => selectRoute(tr.dataset.key));
    tr.addEventListener("keydown", (e) => e.key === "Enter" && selectRoute(tr.dataset.key));
  });
}

/** Highlight one compared route, list its segments, and show its terminals + connections in the knowledge graph. */
async function selectRoute(key) {
  const r = lastResults.find((x) => x.key === key && !x.error);
  if (!r) return;
  const mode = r.mode;
  selectedMode = key;
  $("results").querySelectorAll("tr[data-key]").forEach((tr) => tr.classList.toggle("sel", tr.dataset.key === key));
  for (const g of routesLayer.graphics) {
    const sel = g.attributes.key === key;
    if (g.attributes.part) {
      g.symbol = { type: "simple-line", color: MODE_COLOR[g.attributes.part], width: sel ? 5 : 2, style: "dash" };
      continue;
    }
    g.symbol = { type: "simple-line", color: modeInfo(g.attributes.mode).color, width: sel ? 5 : 2, style: sel ? "solid" : "short-dash" };
  }
  $("legs").innerHTML = `<span class="section-label">Route segments — ${esc(modeInfo(mode).label)}${r.dest ? ` → ${esc(r.dest)}` : ""}</span>` + r.legs.map((l) => {
    const transfer = String(l.mode).startsWith("transfer");
    const base = transfer ? l.mode.split("@")[1] : l.mode;
    return `<div class="leg ${transfer ? "transfer" : ""}">
      <span class="leg-mode" style="background:${MODE_COLOR[base] ?? "#888"}">${transfer ? "⇄" : esc(l.mode)}</span>
      <span class="leg-text">${transfer ? `Transfer at ${esc(hubName(l.from_name))}` : `${esc(l.from_name)} → ${esc(l.to_name)}`}</span>
      <span class="leg-num">${transfer ? `${Math.round(l.minutes / 60)} h` : `${fmtInt.format(Math.round(l.km))} km · ${(l.minutes / 60).toFixed(1)} h`}<br>${fmtRp(l.cost_rp_ton)}/t</span>
    </div>`;
  }).join("");
  if (knowledgeGraph) {
    const routeGraphic = routesLayer.graphics.find((g) => g.attributes.key === key && !g.attributes.part);
    r.corridor ??= await corridorFacilities(routeGraphic?.geometry).catch((e) => (console.warn("[corridor]", e), []));
    renderCorridor(r.corridor);
    const queries = [...chainQueries(r.legs), ...corridorQueries(r.corridor)];
    if (queries.length) {
      cypherEl.value = queries.join(";\n");
      patternEl.innerHTML = `<span class="edge">Route: ${esc(modeInfo(mode).label)} · ${r.corridor.length} facilities along it</span>`;
      listEl.selectedItems?.forEach((it) => (it.selected = false));
      showSplit();
      await executeQuery({ queries, zoom: false });
    }
  }
}

// ---- route → knowledge graph: facilities along the solved route ----------------------
// Search buffer (km) and max count per type; only ports/stations a shipment could actually use.
const CORRIDOR = [
  { type: "FerryPort", km: 4, max: 12 },
  { type: "SeaPort", km: 6, max: 10 },
  { type: "Airport", km: 10, max: 6 },
  { type: "RailStation", km: 2, max: 8 },
];
const corridorLayer = new GraphicsLayer({ title: "Facilities along the route", listMode: "hide" });
mapEl.map.add(corridorLayer);

// All located facilities of a type (lon/lat come from the entity shape), cached per session
const facilityCache = new Map();
function facilityPoints(type) {
  if (!facilityCache.has(type)) {
    facilityCache.set(type, queryRows(`MATCH (n:${type}) WHERE n.shape IS NOT NULL RETURN n.globalid, n.name, n.shape`)
      .then((rows) => rows.map(([id, name, shape]) => {
        const pt = asPoint(shape);
        return { id: String(id), name, type, x: pt?.x, y: pt?.y };
      })
        .filter((h) => /^\{[0-9A-F-]{36}\}$/i.test(h.id) && Number.isFinite(h.x) && Number.isFinite(h.y)))
      .catch((e) => (facilityCache.delete(type), Promise.reject(e))));
  }
  return facilityCache.get(type);
}

async function corridorFacilities(geometry) {
  if (!geometry) return [];
  const geo = geometry.spatialReference?.isWebMercator ? webMercatorUtils.webMercatorToGeographic(geometry) : geometry;
  const paths = geo.paths ?? [];
  const xs = paths.flat().map((c) => c[0]), ys = paths.flat().map((c) => c[1]);
  if (!xs.length) return [];
  const pad = 0.15;
  const [x0, x1, y0, y1] = [Math.min(...xs) - pad, Math.max(...xs) + pad, Math.min(...ys) - pad, Math.max(...ys) + pad];
  // Route as local-km segments (equirectangular per segment), with distance along the route
  const segs = [];
  let cum = 0;
  for (const p of paths) for (let i = 1; i < p.length; i++) {
    const [ax, ay] = p[i - 1], [bx, by] = p[i];
    const k = 111.32 * Math.cos((ay * Math.PI) / 180);
    const dx = (bx - ax) * k, dy = (by - ay) * 110.57, len = Math.hypot(dx, dy);
    segs.push({ ax, ay, k, dx, dy, len, cum });
    cum += len;
  }
  const measure = (x, y) => {
    let best = Infinity, along = 0;
    for (const s of segs) {
      const px = (x - s.ax) * s.k, py = (y - s.ay) * 110.57;
      if (Math.abs(px) - s.len > best || Math.abs(py) - s.len > best) continue;
      const t = s.len ? Math.max(0, Math.min(1, (px * s.dx + py * s.dy) / (s.len * s.len))) : 0;
      const d = Math.hypot(px - t * s.dx, py - t * s.dy);
      if (d < best) { best = d; along = s.cum + t * s.len; }
    }
    return { dist: best, along };
  };
  const found = [];
  await Promise.all(CORRIDOR.map(async ({ type, km, max }) => {
    const hits = (await facilityPoints(type))
      .filter((h) => h.x >= x0 && h.x <= x1 && h.y >= y0 && h.y <= y1)
      .map((h) => ({ ...h, ...measure(h.x, h.y) }))
      .filter((h) => h.dist <= km)
      .sort((a, b) => a.dist - b.dist)
      .slice(0, max);
    found.push(...hits);
  }));
  found.sort((a, b) => a.along - b.along);
  return found;
}

function drawCorridor(items) {
  corridorLayer.removeAll();
  for (const f of items) {
    corridorLayer.add(new Graphic({
      geometry: { type: "point", x: f.x, y: f.y, spatialReference: { wkid: 4326 } },
      symbol: facilityMarker(f.type, 20, 11),
      attributes: { name: f.name, type: typeInfo(f.type).label, along: Math.round(f.along), dist: f.dist.toFixed(1) },
      popupTemplate: { title: "{name}", content: "{type} · {along} km along the route ({dist} km off it)", actions: ROUTE_ACTIONS },
    }));
  }
}

function renderCorridor(items) {
  drawCorridor(items);
  const el = document.createElement("div");
  el.className = "corridor";
  el.innerHTML = `<span class="section-label">Along this route (knowledge graph) — ${items.length}</span>` + (items.length
    ? items.map((f, i) => `<div class="leg corridor-item" tabindex="0" data-i="${i}">
        <span class="leg-mode" style="background:${typeInfo(f.type).color}">${esc(TYPES[f.type]?.mode ?? "")}</span>
        <span class="leg-text">${esc(f.name)}<br><small>${esc(typeInfo(f.type).label)}</small></span>
        <span class="leg-num">km ${fmtInt.format(Math.round(f.along))}<br><small>${f.dist.toFixed(1)} km off</small></span>
      </div>`).join("")
    : `<span class="muted small">No ports, ferry ports, airports or stations in the graph near this route.</span>`);
  el.querySelectorAll(".corridor-item").forEach((row) => {
    const f = items[Number(row.dataset.i)];
    const go = () => {
      showNodeDetail(f.type, f.id);
      showOnMap(f.type, f.id, f.name).catch(console.error);
    };
    row.addEventListener("click", go);
    row.addEventListener("keydown", (e) => e.key === "Enter" && go());
  });
  $("legs").appendChild(el);
}

/** openCypher: corridor facilities with their region, operator, the connections between them and nearby transfer options. */
function corridorQueries(items) {
  if (!items?.length) return [];
  const L = `[${items.map((f) => `'${f.id}'`).join(", ")}]`;
  return [
    `MATCH path=(h)-[:LOCATED_IN]->(r:Regency)-[:PART_OF]->(p:Province) WHERE h.globalid IN ${L} RETURN path`,
    `MATCH path=(a)-[:CONNECTS_TO]->(b) WHERE a.globalid IN ${L} AND b.globalid IN ${L} RETURN path`,
    `MATCH path=(h)-[:OPERATED_BY]->(o:Organization) WHERE h.globalid IN ${L} RETURN path`,
    `MATCH path=(h)-[:TRANSFER_NEAR]-(m) WHERE h.globalid IN ${L} RETURN path LIMIT 80`,
  ];
}

// "SEA access Panjang" → "Panjang"
const hubName = (s) => String(s ?? "").replace(/^[A-Z]+ access\s+/i, "").trim();
const lit = (s) => `'${String(s).toLowerCase().replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

/** openCypher for the terminals of a solved route: the costed CONNECTS_TO link between them + operator + region. */
function chainQueries(legs) {
  const qs = [];
  legs.forEach((l, i) => {
    const type = MODE_TYPE[l.mode];
    if (!type) return;
    const before = legs.slice(0, i).reverse().find((x) => String(x.mode).startsWith("transfer"));
    const after = legs.slice(i + 1).find((x) => String(x.mode).startsWith("transfer"));
    if (!before || !after) return;
    const a = hubName(before.to_name || before.from_name);
    const b = hubName(after.from_name || after.to_name);
    const hubWhere = (v, n) => `${v}.net_term_id IS NOT NULL AND toLower(${v}.name) CONTAINS ${lit(n)}`;
    qs.push(`MATCH path=(a:${type})-[l:CONNECTS_TO]-(b:${type}) WHERE ${hubWhere("a", a)} AND ${hubWhere("b", b)} RETURN path LIMIT 4`);
    for (const n of [a, b]) {
      qs.push(`MATCH path=(h:${type})-[:LOCATED_IN]->(r:Regency)-[:PART_OF]->(p:Province) WHERE ${hubWhere("h", n)} RETURN path LIMIT 2`);
      qs.push(`MATCH path=(h:${type})-[:OPERATED_BY]->(o:Organization) WHERE ${hubWhere("h", n)} RETURN path LIMIT 2`);
    }
  });
  return [...new Set(qs)];
}

// Example trip on first load (no solve until the user clicks — the route service may be asleep)
if (CONFIG.exampleTrip) {
  setStop("origin", CONFIG.exampleTrip.origin);
  setStop("destination", CONFIG.exampleTrip.destination);
  $("tons").value = String(CONFIG.exampleTrip.tons);
}
// Probe the route service (shows the header badge state)
if (RS.provider === "agol") {
  setSvc("svc-route", true, "ArcGIS Online World Route (sign in to ArcGIS Online on first use; uses credits)");
  $("svc-route").textContent = "Route: ArcGIS Online";
} else {
  esriRequest(RS.url, { query: { f: "json" } })
    .then(({ data }) => setSvc("svc-route", !data.error, data.error ? `Route service: ${data.error.message}` : "Route service reachable"))
    .catch((e) => setSvc("svc-route", false, `Route service: ${e.message}`));
}
if (knowledgeGraph) {
  const first = PRESETS.find((p) => p.id === "scenarios");
  executeQuery({ queries: [first.q(first.values)] }).then(() => renderPattern(first.pattern));
}

// ===========================================================================
// AI assistant
// ===========================================================================
// ===========================================================================
// Multi-stop analysis (VRP, optimized tour, nearest facility, drive-time hinterland)
// ===========================================================================
loading.step("Preparing the analysis tools…", 80);
const { initMultiStop, FACILITY_CHOICES } = await import("./multistop.js");
const multiStop = initMultiStop({
  view, map: mapEl.map, $, esc, fmtInt, typeInfo, facilityMarker, queryRows, asPoint, facilityPoints, provinces, litS,
  ensureAgolAuth, travelMode: agolTravelMode, attachPlaceSuggest, geocode, setStatus,
  showEntities: async (items, title) => {
    const queries = corridorQueries(items);
    if (!queries.length) return { error: "None of these places are knowledge graph facilities." };
    cypherEl.value = queries.join(";\n");
    patternEl.innerHTML = `<span class="edge">${esc(title)}</span>`;
    listEl.selectedItems?.forEach((it) => (it.selected = false));
    showSplit();
    return executeQuery({ queries });
  },
});

loading.step("Preparing the AI assistant…", 90);
const { buildAgent, renderChart, renderFollowups, AGENT_ID, setMoneyCurrency } = await import("./agent.js");
onCurrencyChange = setMoneyCurrency;
setMoneyCurrency(currency);
const currencyNote = () => (currency.code === "IDR" ? {} : { display_currency: { code: currency.code, idr_per_unit: currency.idrPerUnit } });
let assistant = document.querySelector("arcgis-assistant");
const agent = await buildAgent({
  runGraphQuery: async (cypher, title = "Assistant result") => {
    cypherEl.value = cypher;
    patternEl.innerHTML = `<span class="edge">From assistant: ${esc(title)}</span>`;
    listEl.selectedItems?.forEach((it) => (it.selected = false));
    showSplit();
    return executeQuery({ queries: [cypher] });
  },
  runTableQuery: async (cypher) => {
    try {
      const rows = await queryRows(cypher);
      return { row_count: rows.length, rows: rows.slice(0, 50).map((r) => r.map(plainValue)), ...currencyNote() };
    } catch (err) {
      return { error: err.message };
    }
  },
  planRoute: async ({ origin, destination, destinations, trip, modes, tons, avoid, vat, truck_cost_increase_pct, truck_rate, rail_rate, sea_rate, currency: cur }) => {
    if (cur) applyCurrency(String(cur).toUpperCase());
    if (sea_rate) $("pol-sea").value = String(sea_rate);
    if (truck_rate) $("pol-truck").value = String(truck_rate);
    if (rail_rate) $("pol-rail").value = String(rail_rate);
    if (vat != null) $("pol-vat").checked = !!vat;
    if (truck_cost_increase_pct != null) $("pol-odol").value = String(truck_cost_increase_pct);
    const names = destinations?.length ? destinations : [destination].filter(Boolean);
    const [o, ...ds] = await Promise.all([geocode(origin), ...names.map((n) => geocode(n))]);
    setStop("origin", o);
    setDestinations(ds);
    const tripType = { in_order: "order", best_order: "best", separate: "separate" }[trip] ?? "order";
    $("trip-type").value = tripType;
    if (tons) $("tons").value = String(tons);
    const valid = (modes ?? []).filter((m) => RS.travelModes.some((t) => t.id === m));
    const barriers = await Promise.all((avoid ?? []).map((n) => findFacility(n)));
    od.avoid = barriers[0] ?? null;
    $("avoid").inputValue = od.avoid?.name ?? "";
    $("tab-route").selected = true;
    return { origin: o, destinations: ds, trip: tripType, results: await compareRoutes({ origin: o, destinations: ds, trip: tripType, modes: valid.length ? valid : RS.defaultModes, tons, avoid: barriers }) };
  },
  multiStop: (args) => multiStop.runFromAgent(args),
  makeReport: (args) => generateReport(args),
  facilityChoices: Object.keys(FACILITY_CHOICES),
  currencies: CURRENCIES.map((c) => c.code),
  travelModeLabels: RS.travelModes.map((m) => `${m.id} = ${m.label}`),
  applyLayout: async (layout) => {
    $("chart-layout").value = layout;
    await linkChart.applyLayout?.(layout);
    return { layout };
  },
  travelModes: RS.travelModes.map((m) => m.id),
  showFallbackChart: (chart) => fallbackBox("chart-fallback").replaceChildren(renderChart(chart)),
  showFallbackFollowups: (qs) => fallbackBox("followups-fallback").replaceChildren(renderFollowups({ questions: qs }, askFollowup)),
});
function fallbackBox(id) {
  let box = $(id);
  if (!box) {
    box = document.createElement("div");
    box.id = id;
    box.slot = "footer-content";
    assistant.appendChild(box);
  }
  return box;
}
function askFollowup(q) {
  $("followups-fallback")?.replaceChildren();
  assistant.submitMessage(q).catch((err) => console.warn("[assistant] follow-up failed", err));
}
// Five suggested questions: two for KAI Logistik (Java), three for Singapore & Malaysia
const SUGGESTED_PROMPTS = [
  "A Surabaya exporter sends 20 t to a Tanjung Priok sailing. Compare truck only with truck + KAI rail, with VAT. Is rail competitive, and by how much would truck costs have to rise for rail to win?",
  "If the Tanjung Priok area floods, which rail stations and ports in North Jakarta are affected, and what are the alternatives?",
  "Compare truck, truck + rail and truck + sea for 20 t from Keppel Distripark to Port Klang Free Zone in SGD, and make a PDF report.",
  "Which Indonesian ports have a direct sea link to Singapore? Chart the 10 cheapest per ton in SGD.",
  "Plan one truck's delivery tour from Lineage Mandai to the Singapore cold stores and Changi Airfreight Centre.",
];
const BLOCK_RENDERERS = {
  "kg-chart": (data) => renderChart(data),
  "kg-followups": (data) => renderFollowups(data, askFollowup),
};
function renderChatBlocks() {
  const wanted = new Set();
  for (const req of assistant.slottableRequests ?? []) {
    const block = req.data?.block;
    const render = BLOCK_RENDERERS[block?.type];
    if (!render) continue;
    wanted.add(req.slotName);
    if (assistant.querySelector(`:scope > [slot="${req.slotName}"]`)) continue;
    const el = render(block.data);
    el.slot = req.slotName;
    assistant.appendChild(el);
  }
  for (const el of assistant.querySelectorAll(":scope > :is(.kg-chart, .kg-followups)[slot^='block-']")) if (!wanted.has(el.slot)) el.remove();
}
function setupAssistant(el) {
  const agentEl = document.createElement("arcgis-assistant-agent");
  agentEl.agent = agent;
  el.appendChild(agentEl);
  el.alwaysUseAgentId = AGENT_ID;
  el.suggestedPrompts = SUGGESTED_PROMPTS;
  el.addEventListener("arcgisSlottableRequest", renderChatBlocks);
}
// The assistant checks sign-in once on load; re-mount after the tiger credential appears (empty chat only)
function remountAssistant() {
  if (assistant.messages?.length) return;
  const fresh = assistant.cloneNode(false);
  assistant.replaceWith(fresh);
  assistant = fresh;
  setupAssistant(fresh);
}
setupAssistant(assistant);
if (auth.tigerSignedIn) remountAssistant();
// Suggested questions only on an empty chat; once a conversation starts, the follow-up questions take over.
// Polls the message count (typed, suggested and follow-up questions all land there); restores on a new chat.
setInterval(() => {
  const started = (assistant.messages?.length ?? 0) > 0;
  const showing = (assistant.suggestedPrompts?.length ?? 0) > 0;
  if (started && showing) assistant.suggestedPrompts = [];
  else if (!started && !showing) assistant.suggestedPrompts = SUGGESTED_PROMPTS;
}, 400);
const [IdentityManager] = await $arcgis.import(["@arcgis/core/identity/IdentityManager.js"]);
IdentityManager.on("credential-create", ({ credential }) => {
  if (/arcgis\.com/i.test(credential?.server ?? "")) setTimeout(remountAssistant, 300);
});

// ---------------------------------------------------------------------------
// Header menus: Clear · Report (PDF) · Theme
// ---------------------------------------------------------------------------
function clearRoutes() {
  for (const l of [routesLayer, barrierLayer, corridorLayer, focusLayer]) l.removeAll();
  lastResults = [];
  selectedMode = null;
  $("results").innerHTML = "";
  $("legs").innerHTML = "";
  $("results-block").hidden = true;
  $("route-msg").textContent = "";
}
function clearGraph() {
  records = new Map();
  typeCounts = new Map();
  const old = linkChart.allLayers.find((l) => l.type === "link-chart");
  if (old) linkChart.remove(old);
  graphMapLayer.removeAll();
  focusLayer.removeAll();
  emptyEl.hidden = false;
  detailMode = "summary";
  detailNode = null;
  detailBack.hidden = true;
  detailTitle.textContent = "Result summary";
  $("detail-ai").textContent = "Explain with AI";
  $("detail-ai").disabled = true;
  showDetailMessage("Cleared. Pick a question, compare routes or ask the AI assistant.");
  patternEl.innerHTML = "";
  listEl.selectedItems?.forEach((it) => (it.selected = false));
}
function clearTrip() {
  setStop("origin", null);
  setDestinations([]);
  od.avoid = null;
  $("avoid").inputValue = "";
}
const CLEAR = {
  routes: () => clearRoutes(),
  multi: () => multiStop.clearAll(),
  graph: () => clearGraph(),
  all: () => { clearRoutes(); multiStop.clearAll(); clearGraph(); clearTrip(); cypherEl.value = ""; searchLayer.removeAll(); $("map-search").inputValue = ""; view.goTo({ center: CONFIG.center, zoom: CONFIG.zoom }).catch(() => {}); },
};
for (const item of document.querySelectorAll("#clear-menu calcite-dropdown-item")) {
  item.addEventListener("calciteDropdownItemSelect", () => {
    const what = item.dataset.clear;
    CLEAR[what]?.();
    setStatus({ routes: "Route comparison cleared", multi: "Multi-stop analysis cleared", graph: "Graph results cleared", all: "Everything cleared" }[what], "neutral");
  });
}

// Theme: Calcite light/dark mode on <html>, with a matching basemap (unless the user picked another basemap)
const THEME_BASEMAP = { light: "gray-vector", dark: "dark-gray-vector" };
function applyTheme(theme, save = true) {
  const root = document.documentElement;
  root.classList.remove("calcite-mode-light", "calcite-mode-dark");
  root.classList.add(`calcite-mode-${theme}`);
  if (save) localStorage.setItem("theme", theme);
  const id = mapEl.map?.basemap?.id;
  if (!id || Object.values(THEME_BASEMAP).includes(id)) mapEl.basemap = THEME_BASEMAP[theme];
  MODE_COLOR.ROAD = theme === "light" ? "#6e6e6e" : "#bdbdbd"; // truck legs stay visible on a light basemap
  $("theme-trigger").icon = theme === "dark" ? "moon" : "brightness";
  for (const it of document.querySelectorAll("#theme-menu calcite-dropdown-item")) it.selected = it.dataset.theme === theme;
  if (records.size) drawGraphOnMap({ zoom: false }); // re-colour the transfer links
}
for (const item of document.querySelectorAll("#theme-menu calcite-dropdown-item")) {
  item.addEventListener("calciteDropdownItemSelect", () => applyTheme(item.dataset.theme));
}
{
  const saved = localStorage.getItem("theme");
  if (saved === "light" || saved === "dark") applyTheme(saved, false);
}

// Report (PDF): map + link chart + the current analysis
const { buildReport, snapshot } = await import("./report.js");
const viewIdle = (v, ms = 6000) => (v ? Promise.race([reactiveUtils.whenOnce(() => !v.updating), new Promise((r) => setTimeout(r, ms))]) : null);
/** Last question and answer in the assistant chat (best effort: the message format is internal to the component). */
function lastAssistantExchange() {
  const msgs = [...(assistant?.messages ?? [])];
  const textOf = (m) => (m == null ? "" : typeof m === "string" ? m
    : typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map(textOf).join("\n")
    : m.text ?? m.message ?? m.response ?? m.value ?? "");
  const isUser = (m) => /user|human/i.test(String(m?.role ?? m?.type ?? m?.author ?? m?.source ?? ""));
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (isUser(msgs[i])) continue;
    const answer = String(textOf(msgs[i])).trim();
    if (answer.length < 20) continue;
    const q = msgs.slice(0, i).reverse().find(isUser);
    return { question: q ? String(textOf(q)).trim().slice(0, 400) : "", answer: answer.slice(0, 6000) };
  }
  return null;
}
function reportContent() {
  const now = new Date();
  const stamp = now.toISOString().slice(0, 16).replace(/[-:T]/g, "").replace(/^(\d{8})(\d{4})$/, "$1-$2");
  const r = {
    title: "Multimodal Logistics Report",
    subtitle: `Generated ${now.toLocaleString("en-GB", { dateStyle: "long", timeStyle: "short" })} · Multimodal Logistics Explorer`,
    currencyNote: currency.code === "IDR" ? "Costs in Indonesian rupiah (Rp)."
      : `Costs in ${currency.label} (${currency.symbol}), converted at Rp ${fmtInt.format(currency.idrPerUnit)} per ${currency.code} (indicative rate).`,
    fileName: `logistics-report-${stamp}.pdf`,
  };
  const ok = lastResults.filter((x) => !x.error);
  if (lastResults.length) {
    const tripLabel = { order: "One trip, in the order listed", best: "One trip, best order", separate: "Separate trip to each destination" }[$("trip-type").value] ?? "";
    r.trip = [
      ["Origin", od.origin?.name ?? "–"],
      ["Destination(s)", od.destinations.filter(Boolean).map((d, i) => `${i + 1}. ${d.name}`).join("\n") || "–"],
      ["Cargo", `${fmtInt.format(lastTons)} t`],
      ...(lastTrip.stops > 1 ? [["Trip", tripLabel]] : []),
      ...(od.avoid ? [["Avoided", od.avoid.name]] : []),
      ["Policy", `${$("pol-vat").checked ? "VAT applied" : "No VAT"}; truck ${fmtRp(truckRate())}/t-km, rail ${fmtRp(railRate())}/t-km, sea ${fmtRp(seaRate())}/t-km${Number($("pol-odol").value) ? `; ODOL +${$("pol-odol").value}%` : ""}`],
    ];
    r.routes = lastResults.map((x) => {
      const m = modeInfo(x.mode);
      if (x.error) return { label: m.label, color: m.color, dest: x.dest, error: x.error };
      const a = x.attributes;
      return { label: m.label, color: m.color, dest: x.dest, chain: a.mode_chain, km: fmtInt.format(Math.round(a.total_km)), hours: String(a.hours),
        cost: fmtRp(a.cost_rp_ton), total: fmtRp(a.cost_rp_total), co2: a.co2_kg_ton != null ? String(a.co2_kg_ton) : "–" };
    });
    r.verdicts = [...$("results").querySelectorAll(".verdict")].map((el) => el.innerText.replace(/\s+/g, " "));
    r.routeNote = $("results").querySelector(":scope > .muted")?.innerText;
    const sel = ok.find((x) => x.key === selectedMode) ?? ok[0];
    if (sel) {
      r.legsTitle = `Route segments — ${modeInfo(sel.mode).label}${sel.dest ? ` to ${sel.dest}` : ""}`;
      r.legs = sel.legs.map((l) => {
        const transfer = String(l.mode).startsWith("transfer");
        return [transfer ? "Transfer" : l.mode, transfer ? `Transfer at ${hubName(l.from_name)}` : `${l.from_name} → ${l.to_name}`,
          transfer ? "" : fmtInt.format(Math.round(l.km)), (l.minutes / 60).toFixed(1), fmtRp(l.cost_rp_ton)];
      });
      r.corridor = (sel.corridor ?? []).slice(0, 40).map((f) => [f.name, typeInfo(f.type).label, fmtInt.format(Math.round(f.along)), f.dist.toFixed(1)]);
    }
  }
  r.multi = multiStop.reportData();
  if (records.size) {
    const all = [...records.values()];
    const ents = new Map(all.filter(isEntity).map((e) => [e.id, e]));
    const rels = all.filter((x) => !isEntity(x));
    const name = (id) => { const e = ents.get(id); return e ? `${entityName(e)} (${typeInfo(e.typeName).label})` : "?"; };
    const extra = (x) => {
      const p = x.properties ?? {};
      return x.typeName === "CONNECTS_TO" ? ` · ${p.mode} ${fmtInt.format(p.km ?? 0)} km · ${fmtRp(p.cost_rp_ton ?? 0)}/t`
        : x.typeName === "TRANSFER_NEAR" ? ` · ${p.distance_km} km` : "";
    };
    r.graph = {
      title: patternEl.innerText.replace(/\s+/g, " ").trim(),
      counts: [...typeCounts].filter(([t]) => all.some((x) => x.typeName === t && isEntity(x))).sort((a, b) => b[1] - a[1]).map(([t, n]) => [typeInfo(t).label, fmtInt.format(n)]),
      relations: rels.slice(0, 60).map((x) => [name(x.originId), `${x.typeName}${extra(x)}`, name(x.destinationId)]),
      moreRelations: Math.max(0, rels.length - 60),
      cypher: cypherEl.value.slice(0, 3000),
    };
  }
  r.assistant = lastAssistantExchange();
  return r;
}
/**
 * Build and download the PDF report. Used by the header button and by the AI assistant (make_report).
 * @param {{title?: string, summary?: string, question?: string}} opts summary = analysis text written by the assistant
 * @returns what went into the report (for the assistant)
 */
let reportBusy = false;
async function generateReport({ title, summary, question } = {}) {
  if (reportBusy) throw new Error("A report is already being prepared.");
  reportBusy = true;
  const btn = $("report-pdf");
  btn.loading = true;
  setStatus("Preparing the PDF report…", "neutral");
  const layout = workspace.dataset.layout;
  try {
    const r = reportContent();
    if (title) r.title = title;
    if (summary) r.assistant = { question: question ?? "", answer: summary, heading: "AI assistant — analysis" };
    // Both panes must be visible for their screenshots
    showSplit();
    await new Promise((res) => setTimeout(res, 500));
    await Promise.all([viewIdle(view), viewIdle(chartEl.view)]);
    r.mapShot = await snapshot(view);
    r.chartShot = r.graph ? await snapshot(chartEl.view) : null;
    await buildReport(r);
    setStatus(`Report saved: ${r.fileName}`, "brand");
    return {
      saved: true, file: r.fileName, currency: currency.code,
      sections: ["map", ...(r.routes ? ["route comparison"] : []), ...(r.multi ? [`multi-stop (${r.multi.title})`] : []),
        ...(r.graph ? ["knowledge graph (link chart, counts, relationships, query)"] : []), ...(r.assistant ? ["AI analysis"] : [])],
      note: r.routes || r.multi || r.graph ? undefined : "Nothing was analysed yet, so the report only contains the map.",
    };
  } finally {
    if (layout && layout !== "split") {
      workspace.dataset.layout = layout;
      $("layout").value = layout;
    }
    btn.loading = false;
    reportBusy = false;
  }
}
$("report-pdf").addEventListener("click", () => generateReport().catch((err) => {
  console.error(err);
  setStatus(`Report failed: ${err.message}`, "danger");
}));

// All components ready: wait for the map to finish drawing, then remove the loading screen
loading.step("Almost ready…", 100);
await Promise.race([
  reactiveUtils.whenOnce(() => !view.updating),
  new Promise((r) => setTimeout(r, 8000)),
]);
loading.hide();

// Debug handle for the browser console
window.logisticsApp = { queryRows, corridorFacilities, lastResults: () => lastResults };
