// Multimodal Logistics Explorer — app configuration (no secrets here; see .env + server.mjs)
window.APP_CONFIG = {
  // Indonesia
  center: [113.5, -3.5],
  zoom: 5,
  basemap: "dark-gray-vector",

  // ArcGIS Online org with AI assistants (arcgis-assistant) — user signs in from the chat panel
  aiPortalUrl: "https://tiger.maps.arcgis.com",

  // Knowledge graph on APCOP (built by kg/build_kg.py, loaded by kg/load_to_arcgis_knowledge.py)
  knowledgeGraph: {
    serviceUrl: "https://apcop-knw.bd.esri.com/server/rest/services/Hosted/Indonesia_Logistics_KG/KnowledgeGraphServer",
    tokenKey: "apcop", // portal key in .env (APCOP_*)
    auth: "oauth", // "oauth" = user signs in to APCOP (OAuth 2.0); "proxy" = server.mjs adds an app token
  },

  // ── Route service ──────────────────────────────────────────────────────────
  // provider "agol": ArcGIS Online World Route (road + ferry only), signed in as the tiger user (uses credits).
  // provider "gp"  : the multimodal web tool (routing/MultimodalRouting.pyt) — swap in routeServiceMultimodal below.
  routeService: {
    provider: "agol",
    url: "https://route-api.arcgis.com/arcgis/rest/services/World/Route/NAServer/Route_World",
    // Road cost assumption (SupplyChain/config/cost_parameters.csv truck_rp_per_ton_km)
    roadCostRpPerTonKm: 500,
    travelModes: [
      { id: "Trucking Time", label: "Truck only", color: "#34ac46", icon: "car" },
      { id: "Truck + rail (KAI)", label: "Truck + rail (KAI Logistik)", color: "#a066d3", icon: "train", kind: "rail" },
      { id: "Truck + sea", label: "Truck + sea (short sea shipping)", color: "#0079c2", icon: "sea", kind: "sea" },
      // Cross-border (and multi-leg domestic) sea / air on the multimodal network incl. 45 foreign gateways
      { id: "Truck + sea (cross-border)", label: "Truck + sea (cross-border, via hubs)", color: "#00a3a3", icon: "sea", kind: "xsea" },
      { id: "Truck + air", label: "Truck + air cargo", color: "#f2b134", icon: "plane", kind: "air" },
      { id: "Trucking Distance", label: "Truck — shortest", color: "#50a7da", icon: "measure" },
      { id: "Driving Time", label: "Van — fastest", color: "#f2b134", icon: "car" },
    ],
    defaultModes: ["Trucking Time", "Truck + rail (KAI)", "Truck + sea", "Truck + sea (cross-border)", "Truck + air"],
  },

  // Rail option for the ArcGIS Online provider: truck first mile → KAI rail → truck last mile.
  // Terminals and services from the KAI Logistik meeting (7 Dec 2026); other rail links come from the graph (CONNECTS_TO RAIL).
  rail: {
    links: [
      // Kalog 1 & 2 daily round trips, Kalog 3 every two days
      { name: "Kalog (Kalimas – Sungai Lagoa)", a: { name: "Kalimas", x: 112.7351, y: -7.2197 }, b: { name: "Sungai Lagoa", x: 106.8781, y: -6.1119 }, km: null },
    ],
    circuity: 1.12, // rail km ≈ straight line × this, when the graph has no rail km for the link
    maxAccessKm: 120, // max straight-line truck distance to/from a rail terminal
  },

  // Cost and emission assumptions (Rp per ton; SupplyChain/config/cost_parameters.csv) — not quotes
  costs: {
    truckRpPerTonKm: 500,
    railRpPerTonKm: 300,
    railHandlingRpPerTon: 50000, // lift on/off per terminal
    railSpeedKmh: 45,
    railTransferMin: 360, // per terminal
    // Short sea shipping (cost_parameters.csv): port-to-port on the network's sea lanes
    seaRpPerTonKm: 300,
    seaHandlingRpPerTon: 75000, // THC + stevedoring per port call
    seaSpeedKmh: 22,
    seaTransferMin: 1440, // port dwell per port
    seaMaxAccessKm: 150, // max straight-line truck distance to/from a port
    seaPorts: "n.hierarchy IN ['Main','Collector']", // ports considered for the sea option
    // Policy factors raised by KAI Logistik: VAT on rail 12%, on trucking 1.2% (yellow-plate trucks 0%)
    vat: { rail: 0.12, truck: 0.012, sea: 0, air: 0 }, // sea: not discussed with KAI Logistik — set when known
    // Cross-border sea / air (modes "Truck + sea (cross-border)" and "Truck + air"): legs, costs and times come from
    // app/data/intl_network.json (tools/build_intl_network.py ← SupplyChain multimodal.gpkg, scripts 16–17).
    // The rates below only label the results; change them in SupplyChain/config/intl_params.csv and rebuild.
    crossBorder: {
      network: "./data/intl_network.json",
      maxAccessKm: 150, // max straight-line truck distance to/from a port or airport
      roadDetour: 1.3, // straight line → road km, for ranking terminals and where no road route exists
      airHandlingRpPerTon: 1500000, airTransferMin: 360, // Indonesian airport (cut-off + handling + RA screening)
      foreignSeaHandlingRpPerTon: 150000, foreignSeaTransferMin: 1440,
      foreignAirHandlingRpPerTon: 1500000, foreignAirTransferMin: 360,
      seaRpPerTonKm: 120, seaLegFixedRpPerTon: 300000, airRpPerTonKm: 4000, airLegFixedRpPerTon: 15000000,
      borderSeaMin: 2880, borderAirMin: 720,
      // a truck reaches terminals in the stop's country, or in a country joined to it by road
      roadLinkedCountries: [["SG", "MY", "TH"], ["CN", "HK"], ["NL", "DE"], ["AE", "QA", "SA"], ["IN", "PK", "BD"]],
      countryMatchKm: 100, // the stop takes the country of the nearest terminal within this distance
    },
    // kg CO2 per ton-km (typical values, to be replaced with KAI / GLEC factors)
    co2KgPerTonKm: { ROAD: 0.062, RAIL: 0.022, SEA: 0.016, FERRY: 0.03, AIR: 0.6 },
  },

  // Display currency. All costs are computed in IDR; SGD and MYR are converted with these
  // indicative rates (Rp per unit, mid-2026 levels) — update them before a demo.
  currency: {
    default: "IDR",
    list: [
      { code: "IDR", symbol: "Rp", label: "IDR — Indonesian rupiah", idrPerUnit: 1 },
      { code: "SGD", symbol: "S$", label: "SGD — Singapore dollar", idrPerUnit: 13000 },
      { code: "MYR", symbol: "RM", label: "MYR — Malaysian ringgit", idrPerUnit: 4300 },
      { code: "USD", symbol: "US$", label: "USD — US dollar", idrPerUnit: 16500 },
    ],
  },

  // Multimodal web tool — to use it, rename this to routeService (and the one above to something else).
  // Copies: APCOP https://apcop-ags.bd.esri.com/server/rest/services/Indonesia_MultimodalRoute_v2/GPServer/Solve%20Multimodal%20Route (tokenKey "apcop", auth "oauth")
  //         VM    https://gis.esriindonesia.co.id/server/rest/services/Logistics/MultimodalRoute/GPServer/Solve%20Multimodal%20Route (tokenKey "gis", auth "proxy")
  routeServiceMultimodal: {
    provider: "gp",
    url: "https://apcop-ags.bd.esri.com/server/rest/services/Indonesia_MultimodalRoute_v2/GPServer/Solve%20Multimodal%20Route",
    tokenKey: "apcop",
    auth: "oauth",
    travelModes: [
      { id: "T1 Truck and Ferry", label: "Truck + ferry", color: "#50a7da", icon: "car" },
      { id: "T2 Truck Rail and Ferry", label: "Truck + rail", color: "#a066d3", icon: "train" },
      { id: "T3 Short Sea Shipping", label: "Short sea shipping", color: "#00a3a3", icon: "sea" },
      { id: "T4 Truck and Air", label: "Truck + air", color: "#f2b134", icon: "plane" },
      { id: "T5 Cheapest All Modes", label: "Cheapest (any mode)", color: "#34ac46", icon: "dollar" },
      { id: "T6 Fastest All Modes", label: "Fastest (any mode)", color: "#da4d1e", icon: "clock" },
    ],
    defaultModes: ["T1 Truck and Ferry", "T2 Truck Rail and Ferry", "T3 Short Sea Shipping", "T4 Truck and Air"],
  },

  // Geocoder for origin/destination search (uses the signed-in ArcGIS Online user, non-stored = no credits)
  geocodeUrl: "https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer",
  // Countries the place search covers (ISO 3166-1 alpha-3, comma separated)
  // Indonesia + the countries with gateways in the cross-border network
  geocodeCountries: "IDN,MYS,SGP,BRN,THA,VNM,PHL,TLS,PNG,CHN,HKG,TWN,KOR,JPN,AUS,NZL,LKA,BGD,IND,PAK,ARE,QAT,SAU,NLD,DEU",

  // The app opens empty. To preload an example trip, set exampleTrip: { origin: {name,x,y}, destination: {name,x,y}, tons }
  exampleTrip: null,
  // Optional preset id (e.g. "scenarios") to run in the link chart on load; null = nothing
  startupQuery: null,

  // Live Kemenhub GISHub layers (WFS) for context — optional, toggled off by default
  contextLayers: [],
};
