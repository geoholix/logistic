# kg/raw/enrich — data for graph scenarios (collected 19 Dec 2026)

| File | Content | Source / licence |
|---|---|---|
| pw_chokepoints.csv | 28 maritime chokepoints (vessel counts, top industries) | IMF PortWatch, PortWatch_chokepoints_database (attribute IMF PortWatch) |
| pw_chokepoint_baseline_2023.csv | 2023 monthly average transits for 14 chokepoints | IMF PortWatch Daily_Chokepoints_Data |
| pw_chokepoint_monthly_2025_2026.csv | Monthly transits Jan 2025 – Dec 2026 (Dec partial, to 13 Dec) for 14 chokepoints, with % vs 2023 | IMF PortWatch Daily_Chokepoints_Data |
| pw_ports_activity.csv | 184 ports (all IDN/MYS/SGP + top 4 per gateway country): vessels, calls, import/export kt for 2025 and last 12 months, Sep–Nov 2026 calls vs 2025 % | IMF PortWatch ports database + Daily_Ports_Data |
| pw_port_connectivity.csv | connected ports / partner countries per port (PortWatch spillover network, links touching IDN/MYS/SGP) | IMF PortWatch Spillover_Simulator_Maritime_Connections (modelled) |
| pw_disruptions_apac.csv | 26 RED/ORANGE natural-hazard events 2022–2026 in Asia-Pacific with affected PortWatch port ids | IMF PortWatch disruptions database (GDACS-based) |
| tollaut_fy2024_trayek.csv / tollaut_fy2024_calls.csv | 39 Tol Laut routes with ordered ports of call and nautical miles | Kepdirjen Hubla, jaringan trayek angkutan barang di laut TA 2024 (via ppid.kemendagri.go.id). 2026 has 41 routes, list not published |
| carrier_services_2026.csv | 16 international container services touching Indonesia / Malaysia / Singapore with rotations and start dates | carrier and trade-press announcements (URL per row) |
| bps_plantation_production_2024_kt.csv | Palm oil, coconut, rubber, coffee, cocoa, tea, sugarcane by province, 2024, thousand tonnes | BPS table "Produksi Tanaman Perkebunan Menurut Provinsi" |
| kek_2026.csv | 24 special economic zones (type, area, regulation), approximate coordinates | Katadata list (Dewan Nasional KEK), coordinates approximate |
| restrictions_events.csv | Nataru 2026/27 and 2025/26 truck restrictions (SKB), Hormuz and Red Sea shipping disruptions, Flores M7.7 earthquake | SKB numbers + press; IMF PortWatch |
| bps_rice_production_2025_t.csv | Paddy and rice by province 2025, tonnes | BPS table "Produksi Padi dan Beras Menurut Provinsi" |

Key signals: Strait of Hormuz transits -92 to -99 % vs 2023 since Mar 2026; Bab el-Mandeb -50 to -65 %; Gulf ports (Jebel Ali, Jeddah, Ras Laffan) calls -60 to -97 % Sep–Nov 2026; Malacca near 2023 level.
`full/` holds the unreduced PortWatch exports (daily chokepoint transits for SE Asian straits 2025–2026, monthly transits for all 28 chokepoints since 2019, all 132 disruption events, 705 ports in 25 countries, monthly port activity 2025–2026, 12,968 port-to-port connections touching IDN/MYS/SGP).

Derived (kg/compute_enrich.py and kg/link_enrich.py, outputs in kg/out_enrich/):
- passes_through.csv: 2,017 sea-leg x chokepoint crossings (Malacca 587, Taiwan 242, Sunda 160, Bab el-Mandeb 133, Makassar 113, Lombok 68, Hormuz 56 ...)
- centrality.csv: betweenness, articulation points and terminals cut off, per mode layer (SEA top: Batu Ampar/Batam, Makassar, Singapore, Bitung, Balikpapan; FERRY cut-off risk: Waingapu, Telaga Punggur, Lembar; RAIL: Madiun, Rewulu, Port Klang Northport)
- same_as_portwatch.csv (117/184 PortWatch ports matched; IDN 74/88), tollaut_calls_linked.csv (83/111 ports), services_calls_linked.csv (67/79 calls), kek_linked.csv (24/24 within 80 km of a port), province_production.csv (38/38)

Scenario coverage:
| Scenario | Data in hand |
|---|---|
| Chokepoint disruption (Malacca / Hormuz / Red Sea): affected legs, ports, services, alternatives, ETA change | passes_through, pw_chokepoint_monthly, services_calls_linked, intl network |
| Port disruption (typhoon / earthquake) ripple to regions and KEK | pw_disruptions, same_as_portwatch, kek_linked, LOCATED_IN |
| Critical terminals / single points of failure | centrality.csv |
| Why the ETA waits: services, carriers, frequency | services_calls_linked, tollaut_calls_linked, app/data/schedules.json |
| Commodity origin to export port (palm oil, rice, coal via port exports) | province_production, pw_ports_activity (export tonnes, top industry) |
| Truck restriction during Nataru (now in force) | restrictions_events.csv |

Gaps: Tol Laut rede ports in Papua missing from the graph (28 names); coal and nickel by province only as national totals (use PortWatch export tonnes of Banjarmasin, Samarinda, Bunati, Morowali etc. as proxy); 2026 Tol Laut list unpublished; Lebaran 2027 rules not yet issued.

Still to collect: Kemenperin industrial estates (181 KI) with coordinates.
