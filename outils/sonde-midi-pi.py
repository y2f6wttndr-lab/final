#!/usr/bin/env python3
"""Sonde MIDI IN/OUT du Raspberry Pi (TAMBOUR) — trafic AppleMIDI/RTP-MIDI.

Capture le trafic entre le Pi et l'iPad (ports 5004/5005) avec tcpdump et décode
les messages MIDI dans chaque sens, pour voir ce que le Pi envoie réellement et
ce qu'il reçoit.

Usage (sur le Pi, root ou sudo pour tcpdump) :
    sudo python3 sonde-midi-pi.py --seconds 15
    sudo python3 sonde-midi-pi.py --seconds 15 --ipad 192.168.1.93 --all
    sudo python3 sonde-midi-pi.py --seconds 15 --summary

Sortie : une ligne par message (horodatée, sens PI -> iPAD / iPAD -> PI), puis
un résumé par sens et par type de message.
"""
import argparse
import json
import os
import shutil
import socket
import statistics
import struct
import subprocess
import sys
import tempfile
import time
from collections import Counter, defaultdict

DEFAULT_IPAD = "192.168.1.93"
FILTER = "udp and (port 5004 or port 5005)"


def route_info(ipad):
    """Renvoie (ip_locale, interface) pour la route vers l'iPad."""
    try:
        out = subprocess.check_output(["ip", "-o", "-4", "route", "get", ipad], text=True)
        toks = out.split()
        dev = toks[toks.index("dev") + 1]
        src = toks[toks.index("src") + 1]
        return src, dev
    except Exception:
        return "192.168.1.45", "wlan0"


def lire_pcap(chemin):
    """Génère (timestamp, trame) depuis un pcap Ethernet."""
    with open(chemin, "rb") as f:
        data = f.read()
    if len(data) < 24:
        return
    magic = data[:4]
    if magic == b"\xd4\xc3\xb2\xa1":
        endian, nano = "<", False
    elif magic == b"\x4d\x3c\xb2\xa1":
        endian, nano = "<", True
    elif magic == b"\xa1\xb2\xc3\xd4":
        endian, nano = ">", False
    elif magic == b"\xa1\xb2\x3c\x4d":
        endian, nano = ">", True
    else:
        return
    linktype = struct.unpack(endian + "I", data[20:24])[0]
    off = 24
    while off + 16 <= len(data):
        ts_sec, ts_frac, incl, _orig = struct.unpack(endian + "IIII", data[off:off + 16])
        off += 16
        frame = data[off:off + incl]
        off += incl
        ts = ts_sec + ts_frac / (1e9 if nano else 1e6)
        ethertype = None
        if linktype == 1:  # Ethernet
            if len(frame) < 14:
                continue
            ethertype = struct.unpack(">H", frame[12:14])[0]
            ip = frame[14:]
        elif linktype == 113:  # Linux cooked v1
            if len(frame) < 16:
                continue
            ethertype = struct.unpack(">H", frame[14:16])[0]
            ip = frame[16:]
        elif linktype == 276:  # Linux cooked v2
            if len(frame) < 20:
                continue
            ethertype = struct.unpack(">H", frame[0:2])[0]
            ip = frame[20:]
        else:
            continue
        if ethertype is None or ip is None or len(ip) < 20:
            continue
        if ethertype == 0x8100 and len(ip) >= 4:  # VLAN
            ethertype = struct.unpack(">H", ip[2:4])[0]
            ip = ip[4:]
        if ethertype != 0x0800 or (ip[0] >> 4) != 4:
            continue
        ihl = (ip[0] & 0x0F) * 4
        if len(ip) < ihl + 8 or ip[9] != 17:  # UDP
            continue
        src = socket.inet_ntoa(ip[12:16])
        dst = socket.inet_ntoa(ip[16:20])
        udp = ip[ihl:]
        udp_len = struct.unpack(">H", udp[4:6])[0]
        payload = udp[8:8 + max(0, udp_len - 8)]
        yield ts, src, dst, payload


def skip_vlq(data, i, end):
    for _ in range(4):
        if i >= end:
            return None
        b = data[i]
        i += 1
        if not (b & 0x80):
            return i
    return i


def data_len(status):
    if 0x80 <= status <= 0xEF:
        hi = status & 0xF0
        return 1 if hi in (0xC0, 0xD0) else 2
    if status == 0xF0:
        return None
    if status in (0xF1, 0xF3):
        return 1
    if status == 0xF2:
        return 2
    return 0


def parse_midi_list(payload):
    """Extrait la liste MIDI d'un payload RTP-MIDI (section commandes)."""
    if not payload:
        return []
    flags = payload[0]
    if flags & 0x80:
        if len(payload) < 2:
            return []
        hdr = 2
        ln = ((flags & 0x0F) << 8) | payload[1]
    else:
        hdr = 1
        ln = flags & 0x0F
    start = hdr
    end = min(start + ln, len(payload))
    if start >= end:
        return []
    msgs = []
    running = None
    i = start
    if flags & 0x20:  # Z : delta initial
        i = skip_vlq(payload, i, end)
        if i is None or i >= end:
            return msgs
    first = True
    while i < end:
        if not first:
            i = skip_vlq(payload, i, end)
            if i is None or i >= end:
                break
        first = False
        octet = payload[i]
        if octet >= 0x80:
            status = octet
            i += 1
            if status < 0xF0:
                running = status
            elif status < 0xF8:
                running = None
        elif running is not None:
            status = running
        else:
            break
        n = data_len(status)
        if n is None:  # SysEx
            j = payload.find(b"\xF7", i, end)
            j = (end - 1) if j < 0 else j
            msgs.append(bytes([status]) + bytes(payload[i:j + 1]))
            i = j + 1
            running = None
            continue
        if i + n > end:
            break
        msgs.append(bytes([status]) + bytes(payload[i:i + n]))
        i += n
    return msgs


def decrire(msg):
    st = msg[0]
    if st == 0xF8:
        return "CLOCK"
    if st == 0xFA:
        return "START"
    if st == 0xFB:
        return "CONTINUE"
    if st == 0xFC:
        return "STOP"
    if st == 0xF2:
        return "SPP %d" % ((msg[2] << 7) | msg[1])
    if st == 0xF0:
        return "SYSEX " + msg.hex(" ")[:80]
    if st >= 0xF0:
        return "SYS " + msg.hex(" ")
    ch = (st & 0x0F) + 1
    hi = st & 0xF0
    if hi == 0x90:
        return "NOTE ON ch%d %d v%d" % (ch, msg[1], msg[2]) if len(msg) > 2 else "NOTE ON ch%d" % ch
    if hi == 0x80:
        return "NOTE OFF ch%d %d" % (ch, msg[1]) if len(msg) > 1 else "NOTE OFF ch%d" % ch
    if hi == 0xB0 and len(msg) > 2:
        d1, d2 = msg[1], msg[2]
        if d1 in (99, 98, 6, 38, 102, 103):
            return "NRPN ch%d %d=%d" % (ch, d1, d2)
        return "CC ch%d %d=%d" % (ch, d1, d2)
    if hi == 0xE0 and len(msg) > 2:
        return "BEND ch%d %d" % (ch, ((msg[2] << 7) | msg[1]) - 8192)
    return "MIDI " + msg.hex(" ")


def stats_horloge(paquets_f8, bpm):
    """Statistiques des F8 à partir de [(timestamp, nombre de F8 dans le paquet), ...]."""
    if len(paquets_f8) < 2:
        return None
    ideal = 60000.0 / bpm / 24.0
    duree = paquets_f8[-1][0] - paquets_f8[0][0]
    total = sum(n for _, n in paquets_f8)
    par_f8 = []
    gros = []
    for i in range(1, len(paquets_f8)):
        ts0, _ = paquets_f8[i - 1]
        ts1, n1 = paquets_f8[i]
        dt = (ts1 - ts0) * 1000.0
        n = max(1, int(n1))
        par_f8.extend([dt / n] * n)
        if dt > 1.5 * n * ideal or dt < 0.5 * n * ideal:
            gros.append({"t": round(ts1, 6), "dt_ms": round(dt, 3), "f8": n})
    moy = sum(par_f8) / len(par_f8)
    return {
        "n_f8": total,
        "n_paquets_f8": len(paquets_f8),
        "paquets_multiples": sum(1 for _, n in paquets_f8 if n > 1),
        "f8_par_paquet": round(total / len(paquets_f8), 3),
        "duree_s": round(duree, 3),
        "bpm": round((total - 1) / duree * 60.0 / 24.0, 3) if duree > 0 else 0.0,
        "ideal_ms": round(ideal, 3),
        "n": len(par_f8),
        "mean_ms": round(moy, 3),
        "jitter_ms": round(statistics.pstdev([x - ideal for x in par_f8]), 3),
        "min_ms": round(min(par_f8), 3),
        "max_ms": round(max(par_f8), 3),
        "gros_ecarts": gros,
        "paquets": [[round(ts, 6), int(n)] for ts, n in paquets_f8],
    }


def nom_tmc1(msg):
    """Nom d'une commande SysEx TAMBOUR « TMC1 » (F0 7D 'TMC1' nom=val F7), sinon None."""
    if len(msg) < 11 or msg[0] != 0xF0 or msg[-1] != 0xF7 or msg[1:6] != b"\x7D\x54\x4D\x43\x31":
        return None
    sep = msg.find(b"=", 6, len(msg) - 1)
    if sep <= 6:
        return None
    try:
        return msg[6:sep].decode("ascii")
    except UnicodeDecodeError:
        return None


def main():
    ap = argparse.ArgumentParser(description="Sonde MIDI IN/OUT du Pi (RTP-MIDI vers l'iPad).")
    ap.add_argument("--seconds", type=int, default=15, help="durée de capture (défaut 15)")
    ap.add_argument("--ipad", default=DEFAULT_IPAD, help="adresse de l'iPad (défaut %s)" % DEFAULT_IPAD)
    ap.add_argument("--iface", default="", help="interface réseau (défaut : route vers l'iPad)")
    ap.add_argument("--all", action="store_true", help="afficher tous les messages (défaut : 200 max par sens)")
    ap.add_argument("--summary", action="store_true", help="résumé seulement")
    ap.add_argument("--bpm", type=float, default=120.0, help="tempo de référence pour l'idéal F8 (défaut 120)")
    ap.add_argument("--json", metavar="FICHIER", help="enregistrer le résumé et les instants F8")
    a = ap.parse_args()

    if shutil.which("tcpdump") is None:
        print("tcpdump introuvable", file=sys.stderr)
        return 2
    ip_local, iface = route_info(a.ipad)
    if a.iface:
        iface = a.iface
    pcap = tempfile.mktemp(prefix="tambour-sonde-", suffix=".pcap")
    f8 = {"OUT": [], "IN": []}
    commandes = {"OUT": Counter(), "IN": Counter()}
    debut_unix = time.time()
    cmd = ["tcpdump", "-i", iface, "-n", "-s", "0", "-U", "-w", pcap,
           "udp and host %s and (port 5004 or port 5005)" % a.ipad]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    print("Sonde MIDI Pi : %s -> iPad %s, %d s (interface %s)" % (ip_local, a.ipad, a.seconds, iface), flush=True)
    time.sleep(a.seconds)
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except Exception:
        proc.kill()
    try:
        if os.path.getsize(pcap) == 0:
            print("Aucun paquet capturé.")
            return 0
        lignes = defaultdict(list)
        types = {"IN": Counter(), "OUT": Counter()}
        ctrl = Counter()
        pkts = Counter()
        evenements = {"IN": [], "OUT": []}
        for ts, src, dst, payload in lire_pcap(pcap):
            if len(payload) < 2:
                continue
            out = (src == ip_local)
            sens = "OUT" if out else "IN"
            pkts[sens] += 1
            if payload[:2] == b"\xFF\xFF":
                ctrl[sens] += 1
                continue
            if len(payload) < 13 or (payload[0] >> 6) != 2 or (payload[1] & 0x7F) != 0x61:
                continue
            msgs = parse_midi_list(payload[12:])
            n_f8 = 0
            for m in msgs:
                if m[0] == 0xF8:
                    n_f8 += 1
                if m[0] == 0xF0:
                    nom_cmd = nom_tmc1(m)
                    if nom_cmd:
                        commandes[sens][nom_cmd] += 1
                typ = "CLOCK" if m[0] == 0xF8 else ("START" if m[0] == 0xFA else ("CONTINUE" if m[0] == 0xFB else ("STOP" if m[0] == 0xFC else (
                    "NRPN" if (m[0] & 0xF0) == 0xB0 and len(m) > 1 and m[1] in (99, 98, 6, 38, 102, 103) else (
                        "CC" if (m[0] & 0xF0) == 0xB0 else ("SYSEX" if m[0] == 0xF0 else (
                            "NOTE" if (m[0] & 0xF0) in (0x80, 0x90) else "AUTRE")))))))
                types[sens][typ] += 1
                if typ in ("START", "STOP", "CONTINUE", "NOTE", "CC"):
                    if len(evenements[sens]) < 5000:
                        ev = {"t": round(ts, 6), "type": typ}
                        if typ in ("NOTE", "CC"):
                            ev["data"] = bytes(m).hex()
                        evenements[sens].append(ev)
                if not a.summary and (a.all or len(lignes[sens]) < 200):
                    lignes[sens].append("%s %s -> %s  %s" % (time.strftime("%H:%M:%S", time.localtime(ts)),
                                                             src, dst, decrire(m)))
            if n_f8:
                f8[sens].append((ts, n_f8))
        if not a.summary:
            for sens in ("OUT", "IN"):
                if lignes[sens]:
                    print("\n=== %s (Pi -> iPad) ===" % sens if sens == "OUT" else "\n=== IN (iPad -> Pi) ===")
                    for l in lignes[sens]:
                        print(l)
        print("\n=== RESUMÉ ===")
        for sens, nom in (("OUT", "Pi -> iPad"), ("IN", "iPad -> Pi")):
            print("%s : %d paquets (dont contrôle AppleMIDI : %d)" % (nom, pkts[sens], ctrl[sens]))
            if types[sens]:
                print("  messages : " + ", ".join("%s=%d" % (k, v) for k, v in types[sens].most_common()))
        horloge = {}
        for sens in ("OUT", "IN"):
            st = stats_horloge(f8[sens], a.bpm)
            if st:
                horloge[sens] = st
        if horloge:
            print("\n=== HORLOGE F8 ===")
            for sens, nom in (("OUT", "Pi -> iPad"), ("IN", "iPad -> Pi")):
                st = horloge.get(sens)
                if not st:
                    continue
                note = " · F8 regroupés par paquet" if st["paquets_multiples"] else ""
                print("%s : %d F8 en %.2f s · %.2f F8/paquet · %.3f BPM%s" % (
                    nom, st["n_f8"], st["duree_s"], st["f8_par_paquet"], st["bpm"], note))
                print("  intervalles : n=%d · idéal %.3f ms · moyenne %.3f ms · jitter %.3f ms · min %.3f · max %.3f" % (
                    st["n"], st["ideal_ms"], st["mean_ms"], st["jitter_ms"], st["min_ms"], st["max_ms"]))
                if st["gros_ecarts"]:
                    print("  écarts > 1,5× (ou < 0,5×) : %d" % len(st["gros_ecarts"]))
                    for e in st["gros_ecarts"][:10]:
                        print("    %s  dt=%.1f ms (%d F8)" % (
                            time.strftime("%H:%M:%S", time.localtime(e["t"])) + ".%03d" % int((e["t"] % 1) * 1000),
                            e["dt_ms"], e["f8"]))
        for sens, nom in (("OUT", "Pi -> iPad"), ("IN", "iPad -> Pi")):
            if commandes[sens]:
                print("\n=== COMMANDES TMC1 %s ===" % nom)
                for k, v in commandes[sens].most_common(15):
                    print("  %-22s %d" % (k, v))
        if a.json:
            try:
                dossier = os.path.dirname(os.path.abspath(a.json))
                if dossier:
                    os.makedirs(dossier, exist_ok=True)
                resultat = {
                    "debut_unix": round(debut_unix, 6), "fin_unix": round(time.time(), 6),
                    "duree_s": a.seconds, "bpm_reference": a.bpm,
                    "paquets": {s: pkts[s] for s in ("OUT", "IN")},
                    "controle": {s: ctrl[s] for s in ("OUT", "IN")},
                    "messages": {s: dict(types[s]) for s in ("OUT", "IN")},
                    "commandes": {s: dict(commandes[s]) for s in ("OUT", "IN")},
                    "horloge": horloge,
                    "evenements": evenements,
                }
                with open(a.json, "w", encoding="utf-8") as f:
                    json.dump(resultat, f, ensure_ascii=False, indent=1)
                print("  JSON : %s" % a.json)
            except OSError as e:
                print("  JSON non écrit : %s" % e)
    finally:
        try:
            os.remove(pcap)
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
