# Indonesia Multimodal Logistics Knowledge Graph

Built from local data in `D:\git\SupplyChain` (Kemenhub GISHub layers + the costed
multimodal network behind the ArcGIS Pro project *MultimodalLogistics*).

## Files
| File | Purpose |
|---|---|
| `build_kg.py` | Builds entities/relationships from SupplyChain data → `out/` |
| `fetch_portwatch.py` | Optional: IMF PortWatch Indonesian ports + yearly port calls/trade → `raw/` (needs internet) |
| `load_to_arcgis_knowledge.py` | Creates the ArcGIS Knowledge service and loads `out/` (run in ArcGIS Pro's Python) |
| `out/entities/*.csv`, `out/relationships/*.csv` | Graph data, one file per type (lat/lon on spatial entities) |
| `out/logistics_kg.graphml` | Same graph for networkx / Gephi |
| `out/schema.json`, `out/summary.md` | Data model and counts |

## Data model
Entities: Province, Regency, SeaPort (all hierarchy levels), SpecialTerminal (TERSUS),
FerryPort, RailStation, Airport, RoadTerminal, ColdStorage, RailWarehouse,
Organization (port operators, terminal owners, KAI, PELNI), Sector, Commodity,
ShippingService (PELNI vessels), RailFreightService, RouteScenario, PortWatchPort (optional).

Relationships:
- `CONNECTS_TO` facility→facility with mode, km, minutes, cost_rp_ton, gencost_rp_ton (the 1,051 sea/rail/air/ferry edges of Multimodal_ND)
- `AIR_ROUTE` Airport→Airport (Kemenhub routes), `CALLS_AT` ShippingService→SeaPort, `ORIGIN`/`DESTINATION`/`CARRIES` for rail freight
- `TRANSFER_NEAR` intermodal proximity (main/collector port ↔ active rail station ≤10 km, port ↔ airport ≤25 km, port ↔ ferry port ≤5 km, ferry port ↔ rail ≤5 km)
- `LOCATED_IN` facility→Regency, `PART_OF` Regency→Province, `OPERATED_BY`, `OWNED_BY`, `IN_SECTOR`
- `USES_HUB` RouteScenario→facility (seq) for the Lampung Tengah → Denpasar scenarios
- `SAME_AS` PortWatchPort→SeaPort (when PortWatch data is fetched)

Road legs are not in the graph on purpose: door-to-door solving stays in the network
dataset / route service; the graph explains chains, operators, sectors and context.

## Run
```bat
:: 1. (optional) enrich with PortWatch, then rebuild
python fetch_portwatch.py --year 2025
python build_kg.py
:: 2. load into ArcGIS Knowledge (ArcGIS Pro Python, signed in to gis.esriindonesia.co.id)
"C:\Program Files\ArcGIS\Pro\bin\Python\scripts\propy.bat" load_to_arcgis_knowledge.py --use-pro
```
`build_kg.py` needs geopandas/pyogrio/networkx (ArcGIS Pro's default env has them, or `pip install geopandas pyogrio networkx`).

## Example openCypher queries
```cypher
// Where can cargo go by sea from Panjang, and what does it cost per ton?
MATCH (p:SeaPort {code:'PNJ'})-[l:CONNECTS_TO {mode:'SEA'}]->(q:SeaPort) RETURN q.name, l.km, l.cost_rp_ton ORDER BY l.cost_rp_ton LIMIT 10

// Main ports with an active rail station nearby (rail-sea transfer candidates)
MATCH (p:SeaPort)-[t:TRANSFER_NEAR]->(s:RailStation) RETURN p.name, s.name, t.distance_km

// Which special terminals (and owners) by sector in a province
MATCH (t:SpecialTerminal)-[:LOCATED_IN]->(:Regency)-[:PART_OF]->(:Province {kg_key:'LAMPUNG'}),
      (t)-[:IN_SECTOR]->(s:Sector) RETURN s.name, count(t) ORDER BY count(t) DESC

// Hubs used by each Lampung Tengah → Denpasar scenario
MATCH (r:RouteScenario)-[u:USES_HUB]->(h) RETURN r.name, u.seq, h.name ORDER BY r.name, u.seq
```

## Caveats
- Costs come from `SupplyChain/config/cost_parameters.csv` (assumed, not calibrated).
- PELNI port calls are inferred: ports within 3 km of the route line.
- Kemenhub air routes only link airports with an IATA code in AIRPORT_PT.
- Province names were normalised (e.g. NTB → Nusa Tenggara Barat); regency names keep the source spelling.
