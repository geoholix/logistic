"""
Publish the multimodal network dataset (file geodatabase) as routing services
on ArcGIS Enterprise https://gis.esriindonesia.co.id/portal.

No enterprise geodatabase needed: the file gdb sits in a folder on the
ArcGIS Server machine, registered as a *folder* data store.

Run on the VM (or any machine with ArcGIS Pro / arcgis API for Python 2.3+):

    python publish_routing.py --server-path "D:\\data\\logistics"

Before running:
  1. Unzip multimodal.gdb.zip (from D:\\git\\SupplyChain\\data\\network) into the
     folder given by --server-path, ON THE ARCGIS SERVER MACHINE, so that
     <server-path>\\multimodal.gdb\\Network\\Multimodal_ND exists.
  2. Make sure the ArcGIS Server account can read that folder.
  3. You need an Administrator account (data store registration +
     Publish Routing Services are admin-level).

Sign-in uses OAuth with GIS_CLIENT_ID from ../.env (a browser sign-in as a
named user). The client SECRET is deliberately NOT used: an app token cannot
register data stores or publish services.
"""
import argparse
import json
import os
import sys
from pathlib import Path

from arcgis.gis import GIS
from arcgis.network import publish_routing_services, SolverType

PORTAL_URL = "https://gis.esriindonesia.co.id/portal"
ND_RELATIVE_PATH = "/multimodal.gdb/Network/Multimodal_ND"


def load_env(path: Path) -> dict:
    env = {}
    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line and not line.startswith("#") and "=" in line:
                k, v = line.split("=", 1)
                env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def sign_in(args, env) -> GIS:
    if args.profile:
        return GIS(profile=args.profile)
    if args.use_pro:
        return GIS("pro")  # uses the portal ArcGIS Pro is signed in to
    client_id = env.get("GIS_CLIENT_ID")
    if not client_id:
        sys.exit("GIS_CLIENT_ID not found in .env and no --profile/--use-pro given.")
    # Interactive OAuth: prints a URL, you sign in, paste the code back.
    return GIS(PORTAL_URL, client_id=client_id)


def pick_server(gis: GIS, wanted_url: str | None) -> dict:
    servers = gis.admin.federation.servers["servers"]
    print("Federated servers:")
    for s in servers:
        print(f"  - {s['url']}  role={s.get('serverRole')}  function={s.get('serverFunction') or '-'}  id={s['id']}")
    if wanted_url:
        match = [s for s in servers if wanted_url.rstrip('/') in s["url"]]
        if not match:
            sys.exit(f"No federated server matches {wanted_url}")
        return match[0]
    # default: hosting server, else first one
    hosting = [s for s in servers if s.get("serverRole") == "HOSTING_SERVER"]
    return (hosting or servers)[0]


def check_network_analyst(gis: GIS, server_info: dict) -> None:
    """Best-effort check that the server is licensed for Network Analyst."""
    try:
        server = [s for s in gis.admin.servers.list() if server_info["url"].rstrip("/") in s.url][0]
        lic = json.dumps(server.system.licenses).lower()
        ok = "network" in lic
        print(f"Network Analyst license on server: {'FOUND' if ok else 'NOT FOUND'}")
        if not ok:
            print("  -> Publishing will fail without the Network Analyst server extension.")
    except Exception as exc:  # noqa: BLE001
        print(f"Could not read server licenses ({exc}); continuing.")


def get_or_create_folder_datastore(gis: GIS, name: str, server_path: str, server_id: str):
    existing = gis.content.search(f'title:"{name}"', item_type="Data Store")
    if existing:
        print(f"Using existing data store item {existing[0].id}")
        return existing[0]

    text = {
        "type": "folder",
        "path": f"/fileShares/{name}",
        "info": {"path": server_path, "dataStoreConnectionType": "shared"},
    }
    props = {
        "title": name,
        "type": "Data Store",
        "tags": "logistics,network,routing",
        "snippet": "Folder data store holding multimodal.gdb (Multimodal_ND)",
    }
    item = gis.content.folders.get().add(item_properties=props, text=json.dumps(text)).result()
    print(f"Created data store item {item.id}")

    ok = gis.datastore.validate(server_id=server_id, item=item)
    print(f"Validate data store on server: {ok}")
    if not ok:
        sys.exit("Validation failed: check the path exists on the server and the "
                 "ArcGIS Server account can read it.")
    gis.datastore.register(item=item, server_id=server_id, bind=False)
    print("Registered data store with server.")
    return item


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--server-path", required=True,
                   help=r"Folder on the ArcGIS Server machine that contains multimodal.gdb, e.g. D:\data\logistics")
    p.add_argument("--datastore-name", default="logistics_network")
    p.add_argument("--service-folder", default="Logistics")
    p.add_argument("--server-url", help="Federated server URL to publish to (default: hosting server)")
    p.add_argument("--profile", help="Saved arcgis profile name instead of OAuth")
    p.add_argument("--use-pro", action="store_true", help="Use ArcGIS Pro's active portal sign-in")
    p.add_argument("--all-solvers", action="store_true",
                   help="Publish all solvers (default: Route + Closest Facility + OD Cost Matrix + Service Area)")
    args = p.parse_args()

    env = load_env(Path(__file__).resolve().parent.parent / ".env")
    gis = sign_in(args, env)
    me = gis.users.me
    print(f"Signed in as {me.username} (role: {me.role}) on {gis.url}")
    if me.role != "org_admin":
        print("WARNING: not an administrator; data store registration / publishing may be refused.")

    server = pick_server(gis, args.server_url)
    print(f"Publishing to: {server['url']}")
    check_network_analyst(gis, server)

    ds_item = get_or_create_folder_datastore(gis, args.datastore_name, args.server_path, server["id"])

    if args.all_solvers:
        solvers = SolverType.ALL
    else:
        wanted = ["ROUTE", "CLOSESTFACILITY", "ORIGINDESTINATIONCOSTMATRIX", "SERVICEAREA"]
        solvers = [getattr(SolverType, n) for n in wanted if hasattr(SolverType, n)]

    print(f"Publishing {ND_RELATIVE_PATH} -> folder '{args.service_folder}' ...")
    job = publish_routing_services(
        datastore=ds_item,
        path=ND_RELATIVE_PATH,
        server_id=server["id"],
        folder=args.service_folder,
        solver_types=solvers,
        gis=gis,
    )
    result = job.result()
    print("Done:")
    print(json.dumps(result, indent=2, default=str))
    print(f"\nCheck: {server['url']}/rest/services/{args.service_folder}")


if __name__ == "__main__":
    main()
