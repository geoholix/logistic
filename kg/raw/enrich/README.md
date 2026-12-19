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
| bps_rice_production_2025_t.csv | Paddy and rice by province 2025, tonnes | BPS table "Produksi Padi dan Beras Menurut Provinsi" |

Key signals: Strait of Hormuz transits -92 to -99 % vs 2023 since Mar 2026; Bab el-Mandeb -50 to -65 %; Gulf ports (Jebel Ali, Jeddah, Ras Laffan) calls -60 to -97 % Sep–Nov 2026; Malacca near 2023 level.
`full/` holds the unreduced PortWatch exports (daily chokepoint transits for SE Asian straits 2025–2026, monthly transits for all 28 chokepoints since 2019, all 132 disruption events, 705 ports in 25 countries, monthly port activity 2025–2026, 12,968 port-to-port connections touching IDN/MYS/SGP).

Still to collect: KEK and industrial estate list with coordinates, coal and nickel by province (only Sumsel coal 120 Mt 2025 and national totals found), Lebaran/Nataru truck restriction rules, centrality computation.
