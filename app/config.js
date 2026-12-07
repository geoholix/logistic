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
      { id: "Trucking Time", label: "Truck — fastest", color: "#34ac46", icon: "car" },
      { id: "Trucking Distance", label: "Truck — shortest", color: "#50a7da", icon: "measure" },
      { id: "Driving Time", label: "Van — fastest", color: "#f2b134", icon: "car" },
    ],
    defaultModes: ["Trucking Time", "Trucking Distance"],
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

  // Example trip shown on first load
  exampleTrip: {
    origin: { name: "Lampung Tengah (sugar belt)", x: 105.21, y: -4.87 },
    destination: { name: "Denpasar", x: 115.2167, y: -8.65 },
    tons: 20,
  },

  // Live Kemenhub GISHub layers (WFS) for context — optional, toggled off by default
  contextLayers: [],
};
