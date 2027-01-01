#!/usr/bin/env python3
"""TAMBOUR — moniteur USB de la sonde de synchro des iPads.

Lit en boucle la clé `tambour5.dev.synchro` de chaque iPad branché en USB et
affiche / enregistre l'état utile aux essais de synchro :

- `beatAudible - beat` en ms (doit être ≈ -latenceRetenue ; s'il devient positif,
  la correspondance perf <-> currentTime est polluée) ;
- l'état interne du suiveur MIDI : `EXT.off`, ancrage (`anc`), compteur (`n`),
  ancre de phase (`p0`), dernière erreur de phase, décalage manuel ;
- `SORTIE.off`, `SORTIE.mode` (filtre/sortie) ;
- `SAUTS` : ré-acquisitions détectées de la correspondance perf <-> currentTime
  (EXT et SORTIE), et candidats en attente de confirmation ;
- source MIDI, âge, verrouillage, BPM.

Usage :
    python outils/sonde-synchro-usb.py --seconds 30
    python outils/sonde-synchro-usb.py --seconds 60 --interval 1 --json .dsh-tmp-mesures/sonde.csv

Prérequis : pymobiledevice3 (variable TAMBOUR_PYMD3 ou
C:\\Users\\azerty\\AppData\\Local\\pymd3), câble USB, app installée.
"""
import argparse
import asyncio
import json
import os
import shutil
import sqlite3
import sys
import tempfile
import time

PYMD3 = os.environ.get("TAMBOUR_PYMD3", r"C:\Users\azerty\AppData\Local\pymd3")
for sub in ("", "win32", "win32com", "pythonwin", "pywin32_system32"):
    p = os.path.join(PYMD3, sub) if sub else PYMD3
    if p not in sys.path:
        sys.path.insert(0, p)
    if sub == "pywin32_system32":
        try:
            os.add_dll_directory(p)
        except (AttributeError, OSError):
            pass

from pymobiledevice3.lockdown import create_using_usbmux  # noqa: E402
from pymobiledevice3.services.house_arrest import HouseArrestService  # noqa: E402
from pymobiledevice3.usbmux import list_devices  # noqa: E402

BID = os.environ.get("TAMBOUR_BID", "com.symphonikla.tambourbatterie.6DQNMR4T5T")
SONDE = "tambour5.dev.synchro"


def decode(b):
    if isinstance(b, str):
        return b
    try:
        return b.decode("utf-16-le")
    except UnicodeDecodeError:
        return b.decode("utf-8", "replace")


async def lire_localstorage(afc):
    """Trouve le LocalStorage de l'app et renvoie {clé: texte}."""
    trouves = []

    async def walk(path, depth=0):
        if depth > 8:
            return
        try:
            entries = await afc.listdir(path)
        except Exception:
            return
        for name in entries:
            p = path.rstrip("/") + "/" + name
            if name == "LocalStorage":
                trouves.append(p)
                continue
            if name in ("IndexedDB", "MediaKeys", "ResourceLoadStatistics", "SearchHistory"):
                continue
            try:
                if await afc.isdir(p):
                    await walk(p, depth + 1)
            except Exception:
                pass

    await walk("Library/WebKit/WebsiteData")
    if not trouves:
        raise RuntimeError("LocalStorage introuvable")
    dossier = trouves[0]
    tmp = tempfile.mkdtemp(prefix=".dsh-tmp-sonde-", dir=os.environ.get("TAMBOUR_TMP") or os.getcwd())
    try:
        for f in ("localstorage.sqlite3", "localstorage.sqlite3-wal", "localstorage.sqlite3-shm"):
            try:
                data = await afc.get_file_contents(dossier + "/" + f)
            except Exception:
                if f == "localstorage.sqlite3":
                    raise
                continue
            with open(os.path.join(tmp, f), "wb") as out:
                out.write(data)
        con = sqlite3.connect(os.path.join(tmp, "localstorage.sqlite3"))
        try:
            rows = con.execute("select key, value from ItemTable").fetchall()
        finally:
            con.close()
        return {k: decode(v) for k, v in rows}
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def resume(o):
    """Extrait les champs utiles de la sonde JSON."""
    bt, ba = o.get("beat"), o.get("beatAudible")
    bpm = o.get("bpm") or 120
    diff = (ba - bt) * 60000.0 / bpm if bt is not None and ba is not None else None
    au = o.get("audio") or {}
    ex = o.get("ext") or {}
    e = ex.get("ext") or {}
    so = ex.get("sortie") or {}
    m = o.get("midi") or {}
    err = e.get("err") or []
    return {
        "t": o.get("iso"), "bpm": bpm, "playing": o.get("playing"),
        "beat": bt, "beatAudible": ba, "diffMs": diff,
        "mode": au.get("mode"), "sortieOffMs": au.get("offsetPerfCtxMs"),
        "sortieRawMs": au.get("rawOffsetMs"), "extRawMs": e.get("rawOff"),
        "extOffMs": e.get("off"), "anc": e.get("anc"), "n": e.get("n"), "p0": e.get("p0"),
        "errMs": (err[-1] * 1000.0) if err else None, "decalageMs": e.get("decalageMs"),
        "bpmE": e.get("bpmE"), "sortieMode": so.get("mode"),
        "extSauts": e.get("offSauts"), "sortieSauts": so.get("sauts"),
        "extHors": e.get("offHors"), "sortieHors": so.get("hors"),
        "extAcquis": e.get("offAcquis"),
        "source": m.get("source"), "ageMs": m.get("ageMs"),
        "clockFollow": m.get("clockFollow"), "clock": m.get("clock"),
    }


async def main():
    ap = argparse.ArgumentParser(description="Moniteur USB de la sonde de synchro des iPads.")
    ap.add_argument("--seconds", type=float, default=30.0)
    ap.add_argument("--interval", type=float, default=1.0)
    ap.add_argument("--udid", action="append", default=None, help="UDID à interroger (répétable)")
    ap.add_argument("--json", default="", help="enregistrer les relevés (JSON par ligne)")
    a = ap.parse_args()

    devs = await list_devices()
    if a.udid:
        devs = [d for d in devs if d.serial in a.udid]
    if not devs:
        print("aucun iPad USB", file=sys.stderr)
        return 2
    # Une session HouseArrest par iPad, gardée ouverte pour des relevés rapides.
    sessions = []
    for d in devs:
        try:
            lock = await create_using_usbmux(serial=d.serial)
            afc = await HouseArrestService.create(lock, BID)
            sessions.append({"udid": d.serial, "afc": afc})
        except Exception as e:
            print("iPad %s : ouverture impossible (%s)" % (d.serial, e), file=sys.stderr)
    if not sessions:
        return 1

    sortie = open(a.json, "w", encoding="utf-8") if a.json else None
    fin = time.monotonic() + a.seconds
    print("Moniteur sonde : %d iPad(s), %.0f s, pas %.1f s" % (len(sessions), a.seconds, a.interval))
    print("iPad            t        bpm  beatAudible-beat  EXT.off  anc  n      p0    err_ms  SORTIE.off/mode  source  sautsE/S")
    try:
        while time.monotonic() < fin:
            for s in sessions:
                try:
                    cles = await lire_localstorage(s["afc"])
                    o = json.loads(cles.get(SONDE) or "null")
                    if not o:
                        continue
                    r = resume(o)
                    if sortie:
                        sortie.write(json.dumps({"udid": s["udid"], **r}, ensure_ascii=False) + "\n")
                    print("%-14s %s %5s %+12s %9s %4s %6s %7s %8s %8s/%-6s %s  %s/%s" % (
                        s["udid"][:14], (r["t"] or "")[11:19], r["bpm"],
                        ("%+.1f" % r["diffMs"]) if r["diffMs"] is not None else "?",
                        r["extOffMs"], r["anc"], r["n"], r["p0"],
                        ("%.2f" % r["errMs"]) if r["errMs"] is not None else "—",
                        r["sortieOffMs"], r["sortieMode"] or "—", r["source"] or "—",
                        r["extSauts"] if r["extSauts"] is not None else "—",
                        r["sortieSauts"] if r["sortieSauts"] is not None else "—"))
                except Exception as e:
                    print("iPad %s : lecture impossible (%s)" % (s["udid"], e), file=sys.stderr)
            await asyncio.sleep(max(0.05, a.interval - (time.monotonic() % a.interval)))
    finally:
        if sortie:
            sortie.close()
        for s in sessions:
            try:
                await s["afc"].close()
            except Exception:
                pass
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
