@echo off
REM Load the knowledge-graph enrichment layer into Indonesia_Logistics_KG (APCOP), using ArcGIS Pro's Python.
REM Sign in to APCOP Enterprise in ArcGIS Pro first (active portal). Log: kg\out_enrich\load.log
set PROPY="C:\Program Files\ArcGIS\Pro\bin\Python\Scripts\propy.bat"
set KGURL=https://apcop-knw.bd.esri.com/server/rest/services/Hosted/Indonesia_Logistics_KG/KnowledgeGraphServer
cd /d %~dp0kg
echo ==== %date% %time% ==== > out_enrich\load.log
call %PROPY% load_to_arcgis_knowledge.py --use-pro --url %KGURL% --src out_enrich/kg --only-new >> out_enrich\load.log 2>&1
call %PROPY% load_enrich_properties.py --use-pro --url %KGURL% >> out_enrich\load.log 2>&1
echo ==== done %date% %time% ==== >> out_enrich\load.log
type out_enrich\load.log
pause
