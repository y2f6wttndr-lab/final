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
import os
import shutil
import socket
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


def main():
    ap = argparse.ArgumentParser(description="Sonde MIDI IN/OUT du Pi (RTP-MIDI vers l'iPad).")
    ap.add_argument("--seconds", type=int, default=15, help="durée de capture (défaut 15)")
    ap.add_argument("--ipad", default=DEFAULT_IPAD, help="adresse de l'iPad (défaut %s)" % DEFAULT_IPAD)
    ap.add_argument("--iface", default="", help="interface réseau (défaut : route vers l'iPad)")
    ap.add_argument("--all", action="store_true", help="afficher tous les messages (défaut : 200 max par sens)")
    ap.add_argument("--summary", action="store_true", help="résumé seulement")
    a = ap.parse_args()

    if shutil.which("tcpdump") is None:
        print("tcpdump introuvable", file=sys.stderr)
        return 2
    ip_local, iface = route_info(a.ipad)
    if a.iface:
        iface = a.iface
    pcap = tempfile.mktemp(prefix="tambour-sonde-", suffix=".pcap")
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
            for m in msgs:
                typ = "CLOCK" if m[0] == 0xF8 else ("START" if m[0] == 0xFA else ("STOP" if m[0] == 0xFC else (
                    "NRPN" if (m[0] & 0xF0) == 0xB0 and len(m) > 1 and m[1] in (99, 98, 6, 38, 102, 103) else (
                        "CC" if (m[0] & 0xF0) == 0xB0 else ("SYSEX" if m[0] == 0xF0 else (
                            "NOTE" if (m[0] & 0xF0) in (0x80, 0x90) else "AUTRE"))))))
                types[sens][typ] += 1
                if not a.summary and (a.all or len(lignes[sens]) < 200):
                    lignes[sens].append("%s %s -> %s  %s" % (time.strftime("%H:%M:%S", time.localtime(ts)),
                                                             src, dst, decrire(m)))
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
    finally:
        try:
            os.remove(pcap)
        except OSError:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
