// Multi-stop analysis on the road network (ArcGIS Online, tiger sign-in, uses credits),
// with stops and facilities taken from the knowledge graph.
//   vrp      Fleet routing — several trucks from one depot, capacity and working-time limits
//   tsp      Optimized delivery tour — one truck, best visiting order
//   closest  Nearest facility — for each site, the nearest port / ferry port / airport / station by road
//   service  Drive-time hinterland — what a depot reaches in N hours, and which graph facilities are inside

const [geoprocessor, closestFacility, ClosestFacilityParameters, serviceArea, ServiceAreaParameters, FeatureSet,
  routeRest, RouteParameters, containsOperator, Point, Graphic, GraphicsLayer] = await $arcgis.import([
  "@arcgis/core/rest/geoprocessor.js",
  "@arcgis/core/rest/closestFacility.js",
  "@arcgis/core/rest/support/ClosestFacilityParameters.js",
  "@arcgis/core/rest/serviceArea.js",
  "@arcgis/core/rest/support/ServiceAreaParameters.js",
  "@arcgis/core/rest/support/FeatureSet.js",
  "@arcgis/core/rest/route.js",
  "@arcgis/core/rest/support/RouteParameters.js",
  "@arcgis/core/geometry/operators/containsOperator.js",
  "@arcgis/core/geometry/Point.js",
  "@arcgis/core/Graphic.js",
  "@arcgis/core/layers/GraphicsLayer.js",
]);

const URLS = {
  route: "https://route-api.arcgis.com/arcgis/rest/services/World/Route/NAServer/Route_World",
  closest: "https://route-api.arcgis.com/arcgis/rest/services/World/ClosestFacility/NAServer/ClosestFacility_World",
  service: "https://route-api.arcgis.com/arcgis/rest/services/World/ServiceAreas/NAServer/ServiceArea_World",
  vrpSync: "https://logistics.arcgis.com/arcgis/rest/services/World/VehicleRoutingProblemSync/GPServer/EditVehicleRoutingProblem",
  vrpJob: "https://logistics.arcgis.com/arcgis/rest/services/World/VehicleRoutingProblem/GPServer/SolveVehicleRoutingProblem",
};

export const ANALYSES = {
  vrp: "Several trucks leave one depot and share the deliveries. Each truck has a capacity and a maximum working time; the service decides which truck serves which stop and in what order.",
  tsp: "One truck visits every stop. The service finds the best order, starting at the depot (and optionally returning to it).",
  closest: "For each stop (a factory, terminal or town), finds the nearest facility of the chosen type by road — e.g. the closest main sea port or international airport.",
  service: "Shows how far trucks get from the depot in the given hours, and lists the ports, stations, airports and cold storage from the knowledge graph inside each zone.",
};
const ANALYSES_TITLE = { vrp: "Fleet routing (VRP)", tsp: "Optimized delivery tour", closest: "Nearest facility", service: "Drive-time hinterland" };

// Facility types (and filters) from the knowledge graph — for loading stops and as closest-facility targets
export const FACILITY_CHOICES = {
  "SeaPort:main": { type: "SeaPort", label: "Main / collector sea ports", where: "n.hierarchy IN ['Main','Collector']" },
  SeaPort: { type: "SeaPort", label: "All sea ports" },
  FerryPort: { type: "FerryPort", label: "Ferry ports" },
  "Airport:intl": { type: "Airport", label: "International airports", where: "n.status_int STARTS WITH 'Internasional'" },
  Airport: { type: "Airport", label: "All airports" },
  "RailStation:freight": { type: "RailStation", label: "Freight rail stations (active)", where: "n.function CONTAINS 'Barang' AND n.status = 'Beroperasi'" },
  RailStation: { type: "RailStation", label: "All rail stations" },
  ColdStorage: { type: "ColdStorage", label: "Cold storage" },
  "SpecialTerminal:Mining": { type: "SpecialTerminal", label: "Mining terminals", where: "n.category = 'Mining'" },
  "SpecialTerminal:Industry": { type: "SpecialTerminal", label: "Industry terminals", where: "n.category = 'Industry'" },
  "SpecialTerminal:Agriculture": { type: "SpecialTerminal", label: "Agriculture terminals", where: "n.category = 'Agriculture'" },
  "SpecialTerminal:Plantation": { type: "SpecialTerminal", label: "Plantation terminals", where: "n.category = 'Plantation'" },
};
const SERVICE_TYPES = ["SeaPort", "FerryPort", "Airport", "RailStation", "ColdStorage", "SpecialTerminal"];
const PALETTE = ["#34ac46", "#50a7da", "#f2b134", "#da4d1e", "#a066d3", "#00a3a3", "#e85d9a", "#9bd14b", "#ffd166", "#6c8cff", "#ff8a65", "#4dd0e1"];
const WGS84 = { wkid: 4326 };
const pt = (s) => new Point({ x: s.x, y: s.y, spatialReference: WGS84 });
const kmBetween = (a, b) => {
  const k = 111.32 * Math.cos((((a.y + b.y) / 2) * Math.PI) / 180);
  return Math.hypot((a.x - b.x) * k, (a.y - b.y) * 110.57);
};

export function initMultiStop(d) {
  const { $, esc, fmtInt, typeInfo } = d;
  const outLayer = new GraphicsLayer({ title: "Multi-stop results" });
  const stopsLayer = new GraphicsLayer({ title: "Multi-stop stops", listMode: "hide" });
  d.map.addMany([outLayer, stopsLayer]);

  const st = { type: "vrp", depot: null, stops: [], entities: [], summary: null };
  let clickMode = null; // "depot" | "stops"
  const msg = (t) => ($("ms-msg").textContent = t ?? "");

  // ---- UI: analysis type ---------------------------------------------------------------
  function setType(type) {
    st.type = type;
    $("ms-type").value = type;
    $("ms-type-desc").textContent = ANALYSES[type];
    $("ms-depot-block").hidden = type === "closest";
    $("ms-stops-block").hidden = type === "service";
    for (const t of ["vrp", "tsp", "closest", "service"]) $(`ms-opt-${t}`).hidden = t !== type;
    $("ms-depot-block").heading = type === "service" ? "2 · Start point (depot or port)" : "2 · Depot / start";
    $("ms-stops-block").heading = type === "closest" ? "3 · Sites (factories, terminals, towns)" : "3 · Delivery stops";
  }
  $("ms-type").addEventListener("calciteSegmentedControlChange", (e) => setType(e.target.value));

  // ---- facility type selects -----------------------------------------------------------
  for (const [selId, keys] of [["ms-g-type", Object.keys(FACILITY_CHOICES)], ["ms-c-type", ["SeaPort:main", "SeaPort", "FerryPort", "Airport:intl", "Airport", "RailStation:freight", "ColdStorage"]]]) {
    for (const k of keys) {
      const o = document.createElement("calcite-option");
      Object.assign(o, { value: k, textContent: FACILITY_CHOICES[k].label });
      $(selId).appendChild(o);
    }
  }
  $("ms-g-type").value = "ColdStorage";
  d.provinces().then((names) => {
    for (const n of names) {
      const it = document.createElement("calcite-combobox-item");
      Object.assign(it, { value: n, heading: n, selected: n === "Jawa Barat" });
      $("ms-g-prov").appendChild(it);
    }
  });

  // ---- depot & stops -------------------------------------------------------------------
  function draw() {
    stopsLayer.removeAll();
    st.stops.forEach((s, i) => stopsLayer.add(new Graphic({
      geometry: pt(s),
      symbol: s.type ? d.facilityMarker(s.type, 16, 9) : { type: "simple-marker", size: 9, color: "#ffffff", outline: { color: "#1a1a1a", width: 1 } },
      attributes: { name: s.name, n: i + 1 },
      popupTemplate: { title: "Stop {n}: {name}" },
    })));
    if (st.depot) stopsLayer.add(new Graphic({
      geometry: pt(st.depot),
      symbol: { type: "simple-marker", style: "square", size: 15, color: "#ffffff", outline: { color: "#1a1a1a", width: 2 } },
      attributes: { name: st.depot.name },
      popupTemplate: { title: "Depot: {name}" },
    }));
  }
  function renderStops() {
    $("ms-stop-count").textContent = `${st.stops.length} stop${st.stops.length === 1 ? "" : "s"}`;
    $("ms-stop-list").innerHTML = st.stops.map((s, i) => `<div class="ms-stop">
        <span class="ms-n">${i + 1}</span>
        <span class="ms-name">${esc(s.name)}${s.type ? `<br><small>${esc(typeInfo(s.type).label)}</small>` : ""}</span>
        <calcite-action icon="x" scale="s" text="Remove" data-i="${i}"></calcite-action></div>`).join("");
    $("ms-stop-list").querySelectorAll("calcite-action").forEach((a) => a.addEventListener("click", () => {
      st.stops.splice(Number(a.dataset.i), 1);
      renderStops();
    }));
    draw();
  }
  function setDepot(s) {
    st.depot = s;
    $("ms-depot").inputValue = s?.name ?? "";
    draw();
  }
  function addStops(list) {
    const seen = new Set(st.stops.map((s) => s.id ?? `${s.x},${s.y}`));
    for (const s of list) {
      const key = s.id ?? `${s.x},${s.y}`;
      if (!seen.has(key) && st.stops.length < 200) { st.stops.push(s); seen.add(key); }
    }
    renderStops();
  }
  d.attachPlaceSuggest($("ms-depot"), setDepot, { onError: msg });
  d.attachPlaceSuggest($("ms-stop-add"), (s) => { addStops([s]); $("ms-stop-add").inputValue = ""; }, { onError: msg });

  const setClick = (mode) => {
    clickMode = clickMode === mode ? null : mode;
    d.view.container.style.cursor = clickMode ? "crosshair" : "";
    $("ms-pick-stops").active = clickMode === "stops";
    msg(clickMode === "stops" ? "Click the map to add stops. Click the button again to stop." : clickMode === "depot" ? "Click the map to set the depot." : "");
  };
  $("ms-pick-depot").addEventListener("click", () => setClick("depot"));
  $("ms-pick-stops").addEventListener("click", () => setClick("stops"));
  d.view.on("click", (e) => {
    if (!clickMode) return;
    e.stopPropagation();
    const { longitude: x, latitude: y } = e.mapPoint;
    const s = { name: `${y.toFixed(4)}, ${x.toFixed(4)}`, x, y };
    if (clickMode === "depot") { setDepot(s); setClick("depot"); } else addStops([{ ...s, name: `Point ${st.stops.length + 1}` }]);
  });
  $("ms-clear").addEventListener("click", () => {
    st.stops = [];
    outLayer.removeAll();
    $("ms-results-block").hidden = true;
    renderStops();
  });

  async function graphFacilities(key, province, limit = 100) {
    const c = FACILITY_CHOICES[key];
    if (!c) throw new Error(`Unknown facility type ${key}`);
    const base = [c.where, "n.shape IS NOT NULL"].filter(Boolean).join(" AND ");
    // Facilities are LOCATED_IN a Regency (ports, stations, cold storage) or directly in a Province (most TERSUS terminals)
    const queries = province
      ? [`MATCH (n:${c.type})-[:LOCATED_IN]->(r:Regency) WHERE ${base} AND r.province = ${d.litS(province)} RETURN n.globalid, n.name, n.shape LIMIT ${limit}`,
         `MATCH (n:${c.type})-[:LOCATED_IN]->(v:Province) WHERE ${base} AND v.name = ${d.litS(province)} RETURN n.globalid, n.name, n.shape LIMIT ${limit}`]
      : [`MATCH (n:${c.type}) WHERE ${base} RETURN n.globalid, n.name, n.shape LIMIT ${limit}`];
    const seen = new Map();
    for (const q of queries) {
      for (const [id, name, shape] of await d.queryRows(q)) {
        const p = d.asPoint(shape);
        if (p && !seen.has(String(id))) seen.set(String(id), { id: String(id), name, type: c.type, x: p.x, y: p.y });
      }
    }
    return [...seen.values()].slice(0, limit);
  }
  async function loadFromGraph(key = $("ms-g-type").value, province = [].concat($("ms-g-prov").value ?? [])[0], limit = Number($("ms-g-limit").value) || 30) {
    if (!province) throw new Error("Choose a province.");
    const rows = await graphFacilities(key, province, limit);
    addStops(rows);
    msg(`${rows.length} ${FACILITY_CHOICES[key].label.toLowerCase()} in ${province} added from the knowledge graph.`);
    if (rows.length) d.view.goTo(rows.map(pt)).catch(() => {});
    return rows;
  }
  $("ms-g-load").addEventListener("click", () => loadFromGraph().catch((e) => msg(e.message)));

  // Examples (KAI Logistik meeting, 7 Dec 2026, plus the cold-chain VRP)
  const EXAMPLES = {
    // Planned dry port: which freight sources a truck reaches in 1 and 2 hours
    klari: async () => {
      setType("service");
      const st = (await d.facilityPoints("RailStation")).find((f) => /^KLARI$/i.test(f.name));
      setDepot(st ? { name: "Klari (planned dry port)", x: st.x, y: st.y, id: st.id, type: "RailStation" } : { name: "Klari (planned dry port)", x: 107.3453, y: -6.3499 });
      $("ms-breaks").value = "1, 2";
      return "Klari dry port: press Run analysis to see the 1 h and 2 h truck catchment and the facilities inside it.";
    },
    // First mile: industry terminals in Jawa Timur → nearest active freight rail station
    firstmile: async () => {
      setType("closest");
      st.stops = [];
      await loadFromGraph("SpecialTerminal:Industry", "Jawa Timur", 30);
      $("ms-c-type").value = "RailStation:freight";
      $("ms-c-count").value = "1";
      return "First mile: press Run analysis to find the nearest freight rail station by road for each industry terminal in Jawa Timur.";
    },
    // Cold chain from Tanjung Priok to the cold storages in Jawa Barat (2 trucks)
    cold: async () => {
      setType("vrp");
      const priok = (await d.facilityPoints("SeaPort")).find((f) => /priok/i.test(f.name));
      if (priok) setDepot({ name: `${priok.name} (Sea port)`, x: priok.x, y: priok.y, id: priok.id, type: "SeaPort" });
      st.stops = [];
      await loadFromGraph("ColdStorage", "Jawa Barat", 30);
      $("ms-vehicles").value = "2";
      $("ms-capacity").value = "15";
      $("ms-demand").value = "1";
      $("ms-maxhours").value = "16";
      return "Example loaded: 2 trucks (15 t, 16 h) from Tanjung Priok to the cold storages in Jawa Barat. Press Run analysis.";
    },
  };
  $("ms-sample").addEventListener("click", async () => {
    try {
      msg(await EXAMPLES[$("ms-example").value || "klari"]());
    } catch (e) {
      msg(e.message);
    }
  });

  // ---- solvers -------------------------------------------------------------------------
  const num = (id, def) => Number($(id).value) || def;
  const travelModeName = () => $("ms-mode").value || "Trucking Time";
  const minutesOf = (a) => a.Total_TruckTravelTime ?? a.Total_TravelTime ?? a.Total_Minutes ?? 0;
  const kmOf = (a) => a.Total_Kilometers ?? (a.Total_Miles != null ? a.Total_Miles * 1.609344 : 0);
  const line = (geometry, color, width = 3.5, attrs = {}, title = "") => new Graphic({
    geometry, symbol: { type: "simple-line", color, width }, attributes: attrs, popupTemplate: title ? { title } : undefined,
  });

  async function solveVrp() {
    if (!st.depot) throw new Error("Set a depot first.");
    if (!st.stops.length) throw new Error("Add at least one stop.");
    const trucks = Math.min(20, num("ms-vehicles", 2));
    const capacity = num("ms-capacity", 10);
    const demand = num("ms-demand", 1);
    const maxHours = num("ms-maxhours", 10);
    const serviceMin = num("ms-service", 30);
    const tm = await d.travelMode(travelModeName());
    const names = st.stops.map((s, i) => `${i + 1}. ${s.name}`.slice(0, 90));
    const orders = new FeatureSet({ features: st.stops.map((s, i) => new Graphic({ geometry: pt(s), attributes: { Name: names[i], DeliveryQuantities: String(demand), ServiceTime: serviceMin } })) });
    const depots = new FeatureSet({ features: [new Graphic({ geometry: pt(st.depot), attributes: { Name: "Depot" } })] });
    const sync = trucks <= 2 && st.stops.length <= 100;
    const routes = new FeatureSet({ features: Array.from({ length: trucks }, (_, i) => new Graphic({
      attributes: { Name: `Truck ${i + 1}`, StartDepotName: "Depot", EndDepotName: $("ms-vrp-return").checked ? "Depot" : null, Capacities: String(capacity), MaxTotalTime: maxHours * 60, CostPerUnitTime: 1, MaxOrderCount: sync ? 100 : 200 },
    })) });
    const params = {
      orders, depots, routes, travel_mode: JSON.stringify(tm.toJSON ? tm.toJSON() : tm),
      time_units: "Minutes", distance_units: "Kilometers", populate_route_lines: true, populate_directions: false,
      default_date: Date.now(),
    };
    const opts = { outSpatialReference: WGS84 };
    let out;
    if (sync) {
      msg("Solving the vehicle routing problem…");
      const res = await geoprocessor.execute(URLS.vrpSync, params, opts);
      out = Object.fromEntries(res.results.map((r) => [r.paramName, r.value]));
    } else {
      const job = await geoprocessor.submitJob(URLS.vrpJob, params, opts);
      await job.waitForJobCompletion({ interval: 3000, statusCallback: (j) => msg(`Vehicle routing job: ${String(j.jobStatus).replace("job-", "")}…`) });
      out = {};
      for (const n of ["out_routes", "out_stops", "out_unassigned_stops", "solve_succeeded"]) {
        out[n] = (await job.fetchResultData(n, opts).catch(() => null))?.value;
      }
    }
    if (out.solve_succeeded === false && !out.out_routes?.features?.length) throw new Error("The vehicle routing problem could not be solved (check capacity and working time).");
    const used = (out.out_routes?.features ?? []).filter((f) => f.attributes.OrderCount > 0);
    const stopsByRoute = new Map();
    for (const f of out.out_stops?.features ?? []) {
      const a = f.attributes;
      if (a.StopType !== 0 && a.StopType !== undefined) continue;
      if (!stopsByRoute.has(a.RouteName)) stopsByRoute.set(a.RouteName, []);
      stopsByRoute.get(a.RouteName).push({ seq: a.Sequence, name: a.Name });
    }
    outLayer.removeAll();
    const rows = used.map((f, i) => {
      const a = f.attributes;
      const color = PALETTE[i % PALETTE.length];
      if (f.geometry) outLayer.add(line(f.geometry, color, 4, a, a.Name));
      const seq = (stopsByRoute.get(a.Name) ?? []).sort((x, y) => x.seq - y.seq).map((s) => s.name);
      return { truck: a.Name, color, stops: seq, orders: a.OrderCount, km: Math.round(a.TotalDistance ?? 0), hours: Math.round(((a.TotalTime ?? 0) / 60) * 10) / 10, load_t: a.OrderCount * demand };
    });
    const unassigned = (out.out_unassigned_stops?.features ?? []).map((f) => f.attributes.Name);
    $("ms-results").innerHTML = `<table class="res-table"><thead><tr><th>Truck</th><th>Stops</th><th>Load (t)</th><th>km</th><th>Hours</th></tr></thead><tbody>${
      rows.map((r) => `<tr title="${esc(r.stops.join(" → "))}"><td><span class="dot" style="background:${r.color}"></span>${esc(r.truck)}</td><td>${r.orders}</td><td>${fmtInt.format(r.load_t)} / ${fmtInt.format(capacity)}</td><td>${fmtInt.format(r.km)}</td><td>${r.hours}</td></tr>`).join("")
    }</tbody></table>
    <span class="muted small">${rows.length} of ${trucks} trucks used · ${fmtInt.format(rows.reduce((s, r) => s + r.km, 0))} km in total.${unassigned.length ? ` <strong>${unassigned.length} stop(s) could not be served</strong> (capacity or working time): ${esc(unassigned.slice(0, 5).join(", "))}${unassigned.length > 5 ? "…" : ""}` : " All stops served."} Hover a row for its stop order.</span>`;
    return { analysis: "vrp", trucks_available: trucks, trucks_used: rows.length, capacity_t: capacity, demand_per_stop_t: demand, max_hours: maxHours,
      routes: rows.map(({ color, ...r }) => r), total_km: rows.reduce((s, r) => s + r.km, 0), unassigned };
  }

  async function solveTsp() {
    const start = st.depot ?? st.stops[0];
    const visits = st.depot ? st.stops : st.stops.slice(1);
    if (!start || !visits.length) throw new Error("Set a depot and at least one stop.");
    if (visits.length > 148) throw new Error("Up to 148 stops for an optimized tour.");
    const ret = $("ms-tsp-return").checked;
    const seq = [start, ...visits, ...(ret ? [start] : [])];
    const params = new RouteParameters({
      stops: new FeatureSet({ features: seq.map((s, i) => new Graphic({ geometry: pt(s), attributes: { Name: i === 0 ? `Start: ${s.name}` : (ret && i === seq.length - 1 ? `Return: ${s.name}` : s.name).slice(0, 100) } })) }),
      travelMode: await d.travelMode(travelModeName()),
      findBestSequence: true, preserveFirstStop: true, preserveLastStop: ret, returnStops: true, returnRoutes: true, returnDirections: false,
      outSpatialReference: WGS84, accumulateAttributes: ["Kilometers", "TravelTime", "TruckTravelTime"],
    });
    msg("Finding the best visiting order…");
    const res = await routeRest.solve(URLS.route, params);
    const rr = res.routeResults?.[0];
    if (!rr?.route) throw new Error("No route returned.");
    const order = (rr.stops ?? []).map((g) => g.attributes).sort((a, b) => a.Sequence - b.Sequence).map((a) => a.Name);
    // Same stops in the order they were entered, for comparison
    let naiveKm = 0;
    for (let i = 1; i < seq.length; i++) naiveKm += kmBetween(seq[i - 1], seq[i]);
    outLayer.removeAll();
    outLayer.add(line(rr.route.geometry, "#34ac46", 4, {}, "Optimized tour"));
    const km = Math.round(kmOf(rr.route.attributes));
    const hours = Math.round((minutesOf(rr.route.attributes) / 60) * 10) / 10;
    $("ms-results").innerHTML = `<div class="stat-grid"><div class="stat-card"><span class="k">Distance</span><span class="v">${fmtInt.format(km)} km</span></div>
      <div class="stat-card"><span class="k">Driving time</span><span class="v">${hours} h</span></div>
      <div class="stat-card"><span class="k">Stops</span><span class="v">${visits.length}</span></div></div>
      <span class="section-label">Visiting order</span><ol class="ms-order">${order.map((n) => `<li>${esc(n)}</li>`).join("")}</ol>
      <span class="muted small">Straight-line length of the stops in the order you entered them: ${fmtInt.format(Math.round(naiveKm))} km (road distance is longer).</span>`;
    return { analysis: "tsp", km, hours, stops: visits.length, order, return_to_start: ret };
  }

  async function solveClosest() {
    const sites = st.stops.length ? st.stops : st.depot ? [st.depot] : [];
    if (!sites.length) throw new Error("Add at least one site.");
    if (sites.length > 100) throw new Error("Up to 100 sites at a time.");
    const key = $("ms-c-type").value || "SeaPort:main";
    const k = Math.min(3, num("ms-c-count", 1));
    const all = await graphFacilities(key, null, 5000);
    if (!all.length) throw new Error(`No ${FACILITY_CHOICES[key].label.toLowerCase()} found in the knowledge graph.`);
    // Candidates: the 8 nearest (straight line) per site, up to 100 in total
    const cand = new Map();
    for (const s of sites) all.map((f) => [f, kmBetween(s, f)]).sort((a, b) => a[1] - b[1]).slice(0, 8).forEach(([f]) => cand.set(f.id, f));
    const facs = [...cand.values()].slice(0, 100);
    const params = new ClosestFacilityParameters({
      incidents: new FeatureSet({ features: sites.map((s) => new Graphic({ geometry: pt(s), attributes: { Name: String(s.name).slice(0, 100) } })) }),
      facilities: new FeatureSet({ features: facs.map((f) => new Graphic({ geometry: pt(f), attributes: { Name: String(f.name).slice(0, 100) } })) }),
      defaultTargetFacilityCount: k, travelDirection: "to-facility", returnRoutes: true, returnFacilities: false, returnIncidents: false,
      outSpatialReference: WGS84, travelMode: await d.travelMode(travelModeName()), accumulateAttributes: ["Kilometers", "TravelTime", "TruckTravelTime"],
    });
    msg(`Finding the nearest ${FACILITY_CHOICES[key].label.toLowerCase()} by road…`);
    const res = await closestFacility.solve(URLS.closest, params);
    const feats = res.routes?.features ?? [];
    outLayer.removeAll();
    const rows = feats.map((f) => {
      const a = f.attributes;
      const fac = facs[a.FacilityID - 1];
      const site = sites[a.IncidentID - 1];
      const color = PALETTE[(a.IncidentID - 1) % PALETTE.length];
      outLayer.add(line(f.geometry, color, a.FacilityRank === 1 ? 3.5 : 2, a, `${site?.name} → ${fac?.name}`));
      return { site: site?.name, facility: fac?.name, rank: a.FacilityRank, km: Math.round(kmOf(a)), hours: Math.round((minutesOf(a) / 60) * 10) / 10, fac, color };
    }).sort((x, y) => String(x.site).localeCompare(String(y.site)) || x.rank - y.rank);
    for (const r of rows) if (r.fac && r.rank === 1) outLayer.add(new Graphic({
      geometry: pt(r.fac), symbol: d.facilityMarker(r.fac.type, 22, 14),
      attributes: { name: r.fac.name }, popupTemplate: { title: "{name}" },
    }));
    st.entities = [...new Map(rows.filter((r) => r.fac).map((r) => [r.fac.id, r.fac])).values()];
    $("ms-results").innerHTML = `<table class="res-table"><thead><tr><th>Site</th><th>Nearest</th><th>km</th><th>Hours</th></tr></thead><tbody>${
      rows.map((r) => `<tr><td><span class="dot" style="background:${r.color}"></span>${esc(r.site)}</td><td>${r.rank > 1 ? `<small>#${r.rank}</small> ` : ""}${esc(r.facility)}</td><td>${fmtInt.format(r.km)}</td><td>${r.hours}</td></tr>`).join("")
    }</tbody></table><span class="muted small">Facilities: ${esc(FACILITY_CHOICES[key].label)} from the knowledge graph. Road distance by truck.</span>`;
    return { analysis: "closest", facility_type: FACILITY_CHOICES[key].label, results: rows.map(({ fac, color, ...r }) => r) };
  }

  async function solveService() {
    if (!st.depot) throw new Error("Set a start point first.");
    const hours = String($("ms-breaks").value || "1,2,4").split(/[,;\s]+/).map(Number).filter((h) => h > 0).sort((a, b) => a - b).slice(0, 4);
    if (!hours.length) throw new Error("Enter drive times in hours, e.g. 1, 2, 4.");
    const params = new ServiceAreaParameters({
      facilities: new FeatureSet({ features: [new Graphic({ geometry: pt(st.depot), attributes: { Name: String(st.depot.name).slice(0, 100) } })] }),
      defaultBreaks: hours.map((h) => h * 60), travelDirection: "from-facility", travelMode: await d.travelMode(travelModeName()),
      outSpatialReference: WGS84, trimOuterPolygon: true, splitPolygonsAtBreaks: true, outputPolygons: "simplified",
    });
    msg("Calculating drive-time zones…");
    const res = await serviceArea.solve(URLS.service, params);
    const polys = (res.serviceAreaPolygons?.features ?? []).sort((a, b) => a.attributes.ToBreak - b.attributes.ToBreak);
    if (!polys.length) throw new Error("No drive-time zones returned.");
    outLayer.removeAll();
    const fills = ["#34ac46", "#f2b134", "#da4d1e", "#a066d3"];
    polys.slice().reverse().forEach((p) => {
      const i = polys.indexOf(p);
      outLayer.add(new Graphic({ geometry: p.geometry, attributes: p.attributes,
        symbol: { type: "simple-fill", color: [...hexRgb(fills[i % 4]), 0.18], outline: { color: fills[i % 4], width: 1.5 } },
        popupTemplate: { title: `${p.attributes.FromBreak / 60}–${p.attributes.ToBreak / 60} h by truck` } }));
    });
    // Knowledge graph facilities inside each zone
    const counts = polys.map(() => new Map());
    const inside = [];
    for (const type of SERVICE_TYPES) {
      for (const f of await d.facilityPoints(type).catch(() => [])) {
        const p = pt(f);
        const zi = polys.findIndex((z) => z.geometry.extent?.contains?.(p) !== false && containsOperator.execute(z.geometry, p));
        if (zi < 0) continue;
        counts[zi].set(type, (counts[zi].get(type) ?? 0) + 1);
        inside.push({ ...f, zone: hours[zi] });
      }
    }
    st.entities = inside.filter((f) => f.type !== "SpecialTerminal").sort((a, b) => a.zone - b.zone).slice(0, 150);
    $("ms-results").innerHTML = `<table class="res-table"><thead><tr><th>Within</th>${SERVICE_TYPES.map((t) => `<th>${esc(typeInfo(t).label)}</th>`).join("")}</tr></thead><tbody>${
      polys.map((p, i) => `<tr><td><span class="dot" style="background:${fills[i % 4]}"></span>${p.attributes.FromBreak / 60}–${p.attributes.ToBreak / 60} h</td>${SERVICE_TYPES.map((t) => `<td>${counts[i].get(t) ?? 0}</td>`).join("")}</tr>`).join("")
    }</tbody></table><span class="muted small">Facilities from the knowledge graph inside each drive-time band from ${esc(st.depot.name)}.</span>`;
    d.view.goTo(outLayer.graphics.toArray()).catch(() => {});
    return { analysis: "service_area", start: st.depot.name, zones_hours: hours,
      facilities_per_zone: polys.map((p, i) => ({ zone: `${p.attributes.FromBreak / 60}-${p.attributes.ToBreak / 60} h`, ...Object.fromEntries([...counts[i]].map(([t, n]) => [typeInfo(t).label, n])) })),
      examples: inside.filter((f) => ["SeaPort", "Airport", "RailStation", "FerryPort"].includes(f.type)).slice(0, 20).map((f) => `${typeInfo(f.type).label} ${f.name} (≤${f.zone} h)`) };
  }

  async function run() {
    const btn = $("ms-run");
    btn.loading = true;
    try {
      await d.ensureAgolAuth();
      const solver = { vrp: solveVrp, tsp: solveTsp, closest: solveClosest, service: solveService }[st.type];
      if (st.type !== "closest" && st.type !== "service") st.entities = [st.depot, ...st.stops].filter((s) => s?.id);
      st.summary = await solver();
      $("ms-results-block").hidden = false;
      $("ms-graph").disabled = !st.entities.length;
      if (st.type !== "service" && outLayer.graphics.length) d.view.goTo(outLayer.graphics.toArray()).catch(() => {});
      msg("");
      d.setStatus("Multi-stop analysis done", "brand");
      return st.summary;
    } catch (e) {
      // GP errors carry the useful text in details.messages
      const detail = [].concat(e.details?.messages ?? []).map((m) => (typeof m === "string" ? m : m.description)).filter(Boolean).join(" ");
      msg(`${e.message}${detail ? ` ${detail.replace(/Failed to execute.*$/s, "").trim()}` : ""}`);
      throw e;
    } finally {
      btn.loading = false;
    }
  }
  $("ms-run").addEventListener("click", () => run().catch(() => {}));
  $("ms-graph").addEventListener("click", () => d.showEntities(st.entities, `Multi-stop: ${st.entities.length} facilities`));

  setType("vrp");
  renderStops();

  // ---- API for the AI assistant ---------------------------------------------------------
  async function runFromAgent(a) {
    const type = { vrp: "vrp", tsp: "tsp", closest: "closest", service_area: "service", service: "service" }[a.analysis] ?? "vrp";
    $("tab-multi").selected = true;
    setType(type);
    if (a.depot) setDepot(await d.geocode(a.depot));
    if (a.stop_places?.length || a.stops_from_graph) st.stops = [];
    for (const name of a.stop_places ?? []) addStops([await d.geocode(name)]);
    if (a.stops_from_graph) {
      const g = a.stops_from_graph;
      await loadFromGraph(g.facility ?? "ColdStorage", g.province, Math.min(100, g.limit ?? 30));
    }
    if (a.vehicles) $("ms-vehicles").value = String(a.vehicles);
    if (a.capacity_tons) $("ms-capacity").value = String(a.capacity_tons);
    if (a.demand_tons) $("ms-demand").value = String(a.demand_tons);
    if (a.max_hours) $("ms-maxhours").value = String(a.max_hours);
    if (a.facility) $("ms-c-type").value = a.facility;
    if (a.per_site) $("ms-c-count").value = String(a.per_site);
    if (a.hours?.length) $("ms-breaks").value = a.hours.join(", ");
    if (a.return_to_start != null) $("ms-tsp-return").checked = !!a.return_to_start;
    if (a.travel_mode) $("ms-mode").value = a.travel_mode;
    const summary = await run();
    if (st.entities.length) await d.showEntities(st.entities, `Multi-stop: ${st.entities.length} facilities`);
    return summary;
  }
  /** Remove the depot, stops and result graphics (menu: Clear → Multi-stop). */
  function clearAll() {
    st.stops = [];
    st.entities = [];
    st.summary = null;
    setDepot(null);
    outLayer.removeAll();
    $("ms-results").innerHTML = "";
    $("ms-results-block").hidden = true;
    renderStops();
    msg("");
  }
  /** Last analysis for the PDF report, or null. */
  function reportData() {
    if (!st.summary || $("ms-results-block").hidden) return null;
    return { title: ANALYSES_TITLE[st.type] ?? st.type, description: ANALYSES[st.type], depot: st.depot?.name ?? null, stops: st.stops.length,
      vehicle: $("ms-mode").selectedOption?.textContent ?? $("ms-mode").value, resultsEl: $("ms-results") };
  }
  return { runFromAgent, loadFromGraph, setType, clearAll, reportData };
}

function hexRgb(h) {
  const n = parseInt(h.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
