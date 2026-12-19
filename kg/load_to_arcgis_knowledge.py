"""
Load the CSV knowledge graph (kg/out) into an ArcGIS Knowledge graph service.

Run from ArcGIS Pro's Python (Python window, notebook in the MultimodalLogistics
project, or propy.bat) on a machine that can reach the portal:

    propy.bat load_to_arcgis_knowledge.py --use-pro
    propy.bat load_to_arcgis_knowledge.py --portal https://gis.esriindonesia.co.id/portal

Requirements: ArcGIS Enterprise with ArcGIS Knowledge configured, a user with
privileges to create knowledge graphs, arcgis >= 2.4.

Entity ids are deterministic (uuid5 of type|key), so relationships can be added
without querying ids back. To reload from scratch, delete the knowledge graph
item in the portal and run again (re-adding existing ids fails).

To add new records to a graph that is already loaded (e.g. the Malaysia/Singapore
facilities from kg/raw/foreign_*.csv) without touching what is there:
    propy.bat load_to_arcgis_knowledge.py --use-pro --only-new --dry-run   # report only
    propy.bat load_to_arcgis_knowledge.py --use-pro --only-new
--only-new adds entities whose kg_key is not in the graph yet and only the relationships
that touch one of them; it never deletes or updates existing records.
"""
import argparse
import math
import uuid
from pathlib import Path

import pandas as pd
from arcgis.gis import GIS
from arcgis.graph import (Entity, EntityType, GraphProperty, KnowledgeGraph, Relationship,
                          RelationshipType, SearchIndexProperties)

NS = uuid.UUID("6f1c2a52-8a54-4c1e-9b0e-3d2f7f0a9c11")
OUT = Path(__file__).resolve().parent / "out"
BATCH = 500
SKIP = {"lat", "lon"}


def eid(etype, key):
    return "{" + str(uuid.uuid5(NS, f"{etype}|{key}")).upper() + "}"


def ftype(series):
    s = series.dropna()
    if s.empty:
        return "esriFieldTypeString"
    if pd.api.types.is_bool_dtype(s) or set(map(str, s.unique())) <= {"True", "False"}:
        return "esriFieldTypeString"
    if pd.api.types.is_numeric_dtype(s):
        return "esriFieldTypeDouble"
    return "esriFieldTypeString"


def val(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    return str(v) if isinstance(v, bool) else (v.item() if hasattr(v, "item") else v)


def batched(items, n=BATCH):
    for i in range(0, len(items), n):
        yield items[i:i + n]


def cypher_str(v):
    """openCypher string literal: double quotes when the value has an apostrophe (e.g. DATO' ...)."""
    v = str(v).replace("\\", "\\\\")
    return '"' + v.replace('"', '\\"') + '"' if "'" in v else "'" + v + "'"


def type_names(kg):
    """Names of the graph's entity and relationship types. arcgis 2.4 returns lists of type objects
    (as_dict=False) where older versions returned dicts keyed by name; handle both."""
    dm = kg.query_data_model(as_dict=False)
    def names(x):
        if isinstance(x, dict):
            return set(x.keys())
        return {getattr(t, "name", None) or (t.get("name") if isinstance(t, dict) else None) for t in (x or [])} - {None}
    return names(getattr(dm, "entity_types", None)), names(getattr(dm, "relationship_types", None))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--portal", default="https://gis.esriindonesia.co.id/portal")
    ap.add_argument("--use-pro", action="store_true")
    ap.add_argument("--client-id", help="OAuth client id (named-user sign-in)")
    ap.add_argument("--service-name", default="Indonesia_Logistics_KG")
    ap.add_argument("--url", help="Existing KnowledgeGraphServer URL (skip creation)")
    ap.add_argument("--only-new", action="store_true",
                    help="Add only entities whose kg_key is not yet in the graph, and only relationships that "
                         "touch one of them. Never deletes or changes existing records.")
    ap.add_argument("--dry-run", action="store_true", help="With --only-new: report what would be added, add nothing")
    ap.add_argument("--src", default="out", help="Folder under kg/ with entities/ and relationships/ (e.g. out_enrich/kg)")
    a = ap.parse_args()

    gis = GIS("pro") if a.use_pro else (GIS(a.portal, client_id=a.client_id) if a.client_id else GIS(a.portal))
    only = None
    print("Signed in as", gis.users.me.username, "on", gis.url)

    if a.url:
        url = a.url
    else:
        found = gis.content.search(f'title:"{a.service_name}"', item_type="Knowledge Graph")
        if found:
            url = found[0].url
        else:
            item = gis.content.create_service(name=a.service_name, service_type="KnowledgeGraph",
                                              capabilities="Query,Editing,Create,Update,Delete")
            url = item.url
            print("Created knowledge graph service:", url)
    kg = KnowledgeGraph(url, gis=gis)

    src = Path(__file__).resolve().parent / a.src
    ent_files = sorted((src / "entities").glob("*.csv"))
    rel_files = sorted((src / "relationships").glob("*.csv"))
    ents = {f.stem: pd.read_csv(f, low_memory=False) for f in ent_files}
    rels = {f.stem: pd.read_csv(f, low_memory=False) for f in rel_files}

    # ---------------- incremental load: keep only what the graph does not have yet
    if a.only_new:
        types0, _ = type_names(kg)
        if not types0:
            raise SystemExit("--only-new: could not read any entity types from the graph; stopping")
        new_keys = set()
        for t, df in list(ents.items()):
            keys = df["kg_key"].astype(str).tolist()
            have = set()
            if t in types0:
                # small IN-list chunks: short GET URLs and no max-record-count truncation.
                # A failed lookup stops the run (treating keys as new would re-add existing records).
                for chunk in batched(keys, 60):
                    lst = "[" + ",".join(cypher_str(k) for k in chunk) + "]"
                    have |= {str(r[0]) for r in kg.query(f"MATCH (n:{t}) WHERE n.kg_key IN {lst} RETURN n.kg_key")}
            ents[t] = df[~df["kg_key"].astype(str).isin(have)]
            new_keys |= {(t, k) for k in ents[t]["kg_key"].astype(str)}
            print(f"  {t}: {len(df)} in kg/out, {len(have)} already in graph, {len(ents[t])} to add")
        _, rtypes0 = type_names(kg)
        for t, df in list(rels.items()):
            if not len(df):
                continue
            if t not in rtypes0:
                print(f"  {t}: new relationship type, {len(df)} to add")
                continue
            touch = [(ft, str(fk)) in new_keys or (tt, str(tk)) in new_keys
                     for ft, fk, tt, tk in zip(df.from_type, df.from_key, df.to_type, df.to_key)]
            rels[t] = df[touch]
            print(f"  {t}: {len(rels[t])} relationships to add (touching new entities)")
        ents = {t: df for t, df in ents.items() if len(df)}
        rels = {t: df for t, df in rels.items() if len(df)}
        if a.dry_run:
            raise SystemExit("dry run: nothing added")

    # ---------------- data model
    have_e, have_r = type_names(kg)
    new_e, new_r = [], []
    for t, df in ents.items():
        if t in have_e:
            continue
        props = {c: GraphProperty(name=c, field_type=ftype(df[c])) for c in df.columns if c not in SKIP}
        if {"lat", "lon"} <= set(df.columns):
            props["shape"] = GraphProperty(name="shape", field_type="esriFieldTypeGeometry",
                                           geometry_type="esriGeometryPoint")
        new_e.append(EntityType(name=t, properties=props))
    for t, df in rels.items():
        if t in have_r:
            continue
        cols = [c for c in df.columns if c not in ("from_type", "from_key", "to_type", "to_key")]
        new_r.append(RelationshipType(name=t, properties={c: GraphProperty(name=c, field_type=ftype(df[c]))
                                                          for c in cols}))
    if new_e or new_r:
        kg.named_object_type_adds(entity_types=new_e, relationship_types=new_r, as_dict=False)
        print(f"Data model: +{len(new_e)} entity types, +{len(new_r)} relationship types")

    # ---------------- entities
    for t, df in ents.items():
        adds = []
        for _, r in df.iterrows():
            props = {c: val(r[c]) for c in df.columns if c not in SKIP and val(r[c]) is not None}
            if "lat" in df.columns and val(r.get("lat")) is not None:
                props["shape"] = {"_objectType": "geometry", "x": float(r["lon"]), "y": float(r["lat"]),
                                  "spatialReference": {"wkid": 4326}}
            adds.append({"_objectType": "entity", "_typeName": t, "_id": eid(t, r["kg_key"]),
                         "_properties": props})
        for i, b in enumerate(batched(adds)):
            res = kg.apply_edits(adds=b)
            if i == 0:
                print("  first response:", str(res)[:300])
            if isinstance(res, dict) and res.get("error"):
                print("  error", t, res["error"])
                raise SystemExit("stopping: entity add failed")
        print(f"Entities {t}: {len(adds)}")

    # ---------------- relationships
    for t, df in rels.items():
        cols = [c for c in df.columns if c not in ("from_type", "from_key", "to_type", "to_key")]
        adds = [{"_objectType": "relationship", "_typeName": t,
                 "_originEntityId": eid(r.from_type, r.from_key),
                 "_destinationEntityId": eid(r.to_type, r.to_key),
                 "_properties": {c: val(r[c]) for c in cols if val(r[c]) is not None}}
                for _, r in df.iterrows()]
        for b in batched(adds):
            res = kg.apply_edits(adds=b)
            if isinstance(res, dict) and res.get("error"):
                print("  error", t, res["error"])
        print(f"Relationships {t}: {len(adds)}")

    # ---------------- search index on names
    try:
        kg.update_search_index(adds={t: SearchIndexProperties(property_names=["name"])
                                     for t, df in ents.items() if "name" in df.columns}, as_dict=False)
    except Exception as exc:  # noqa: BLE001
        print("Search index update skipped:", exc)

    for t in list(ents) + list(rels):
        try:
            q = f"MATCH (n:{t}) RETURN count(n)" if t in ents else f"MATCH ()-[r:{t}]->() RETURN count(r)"
            print("  count", t, list(kg.query(q))[0][0])
        except Exception as exc:  # noqa: BLE001
            print("  count", t, "err", str(exc)[:120])
    print("\nCheck:", url)
    print("Try:  MATCH (p:SeaPort {code:'PNJ'})-[l:CONNECTS_TO]->(q) RETURN q.name, l.mode, l.km, l.cost_rp_ton")


if __name__ == "__main__":
    main()
