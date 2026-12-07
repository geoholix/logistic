# Logistics KG build summary

| Entity type | Count |
|---|---|
| Airport | 254 |
| ColdStorage | 129 |
| Commodity | 9 |
| FerryPort | 251 |
| Organization | 812 |
| Province | 38 |
| RailFreightService | 58 |
| RailStation | 901 |
| RailWarehouse | 5 |
| Regency | 480 |
| RoadTerminal | 128 |
| RouteScenario | 6 |
| SeaPort | 632 |
| Sector | 23 |
| ShippingService | 51 |
| SpecialTerminal | 1957 |

| Relationship type | Count | Pairs |
|---|---|---|
| AIR_ROUTE | 166 | Airport->Airport |
| CALLS_AT | 157 | ShippingService->SeaPort |
| CARRIES | 65 | RailFreightService->Commodity |
| DESTINATION | 57 | RailFreightService->RailStation |
| IN_SECTOR | 1957 | SpecialTerminal->Sector |
| CONNECTS_TO | 1051 | Airport->Airport, FerryPort->FerryPort, RailStation->RailStation, SeaPort->SeaPort |
| LOCATED_IN | 4136 | Airport->Regency, ColdStorage->Regency, FerryPort->Regency, RailStation->Regency, RailWarehouse->Regency, SeaPort->Regency |
| OPERATED_BY | 1035 | RailStation->Organization, SeaPort->Organization, ShippingService->Organization |
| ORIGIN | 58 | RailFreightService->RailStation |
| OWNED_BY | 1494 | SpecialTerminal->Organization |
| PART_OF | 478 | Regency->Province |
| TRANSFER_NEAR | 354 | FerryPort->RailStation, SeaPort->Airport, SeaPort->FerryPort, SeaPort->RailStation |
| USES_HUB | 20 | RouteScenario->Airport, RouteScenario->FerryPort, RouteScenario->RailStation, RouteScenario->SeaPort |

Dropped dangling relationships: {'PART_OF': 0, 'LOCATED_IN': 0, 'OPERATED_BY': 0, 'IN_SECTOR': 0, 'OWNED_BY': 0, 'AIR_ROUTE': 0, 'ORIGIN': 0, 'DESTINATION': 1, 'CARRIES': 0, 'CALLS_AT': 0, 'CONNECTS_TO': 0, 'TRANSFER_NEAR': 0, 'USES_HUB': 0}
Graph: 5734 nodes, 11028 edges