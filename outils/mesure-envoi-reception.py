#!/usr/bin/env python3
"""Mesure du décalage réel envoi -> réception audio pour un iPad TAMBOUR.

Le PC envoie l'horloge MIDI (AppleMIDI) à l'iPad, devient maître, et enregistre
la sortie casque de l'iPad sur l'entrée micro/audio du PC. Il mesure le temps
entre chaque impulsion de temps (F8) envoyée et l'attaque du clic entendu.

Usage :
    python mesure-envoi-reception.py --ipad ipad8.local --bpm 120 --seconds 15
    python mesure-envoi-reception.py --listen --seconds 10

Modes :
    (défaut)  PC maître AppleMIDI -> iPad esclave -> sortie casque -> entrée PC.
    --listen  n'envoie rien : enregistre et détecte les clics, pour vérifier le
              niveau et le tempo quand un autre appareil est maître (Pi).
"""
import argparse
import ctypes
import json
import math
import os
import queue
import random
import socket
import struct
import sys
import threading
import time

PYLIBS = os.environ.get("TAMBOUR_PYLIBS", r"C:\Users\azerty\AppData\Local\tambour-tools\pylibs")
if os.path.isdir(PYLIBS) and PYLIBS not in sys.path:
    sys.path.insert(0, PYLIBS)

import numpy as np  # noqa: E402
import sounddevice as sd  # noqa: E402

PROTO = 2
CMD_IN = 0x494E
CMD_OK = 0x4F4B
CMD_CK = 0x434B


def moyenne(v):
    return sum(v) / len(v) if v else 0.0


def mediane(v):
    s = sorted(v)
    n = len(s)
    if not n:
        return 0.0
    m = n // 2
    return s[m] if n % 2 else (s[m - 1] + s[m]) / 2.0


def ecart_type(v):
    if len(v) < 2:
        return 0.0
    m = moyenne(v)
    return math.sqrt(sum((x - m) ** 2 for x in v) / (len(v) - 1))


def pente(xs, ys):
    """Pente de la régression linéaire (moindres carrés)."""
    if len(xs) < 2:
        return 0.0
    mx, my = moyenne(xs), moyenne(ys)
    den = sum((x - mx) ** 2 for x in xs)
    if den == 0:
        return 0.0
    return sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / den


EXCLUS = ("stereo mix", "what u hear", "loopback", "line ", "line-in", "aux", "spdif", "s/pdif",
          "headset", "airpods", "jbl", "bluetooth", "umc", "scarlett", "focusrite", "yeti", "usb audio")


def est_entree_micro(info):
    """Vrai uniquement pour une entrée micro (pas une entrée ligne, loopback, casque ou interface)."""
    if info.get("max_input_channels", 0) < 1:
        return False
    n = str(info.get("name", "")).lower()
    if "micro" not in n and "mic" not in n:
        return False
    return not any(x in n for x in EXCLUS)


def choisir_entree_micro(demande):
    """Choisit l'entrée micro : explicite si --device, sinon la meilleure micro disponible."""
    devices = list(sd.query_devices())
    apis = sd.query_hostapis()

    def api(d):
        try:
            return str(apis[d.get("hostapi", 0)].get("name", ""))
        except Exception:
            return ""

    def rang(d):
        a = api(d).lower()
        if "wasapi" in a:
            return 0
        if "directsound" in a:
            return 1
        if "mme" in a:
            return 2
        return 3

    if demande is not None:
        trouves = []
        for i, d in enumerate(devices):
            if str(demande) == str(i) or str(demande).lower() in str(d.get("name", "")).lower():
                if est_entree_micro(d):
                    trouves.append((i, d))
        if not trouves:
            raise RuntimeError("le périphérique demandé n'est pas une entrée micro (%r)" % (demande,))
        trouves.sort(key=lambda t: rang(t[1]))
        return trouves[0][0], trouves[0][1], api(trouves[0][1])

    candidats = [(i, d) for i, d in enumerate(devices) if est_entree_micro(d)]
    if not candidats:
        raise RuntimeError("aucune entrée micro trouvée (entrées vues : %s)" % ", ".join(
            "%d:%s" % (i, d.get("name", "?")) for i, d in enumerate(devices) if d.get("max_input_channels", 0) > 0))
    candidats.sort(key=lambda t: rang(t[1]))
    return candidats[0][0], candidats[0][1], api(candidats[0][1])


def session_packet(cmd, token, ssrc, name=None):
    p = struct.pack(">HHIII", 0xFFFF, cmd, PROTO, token, ssrc)
    if name:
        p += name.encode("utf-8") + b"\x00"
    return p


def parse_session(p):
    if len(p) < 16:
        return None
    cmd = struct.unpack(">H", p[2:4])[0]
    ver, token, ssrc = struct.unpack(">III", p[4:16])
    return cmd, ver, token, ssrc


def bind_pair():
    for _ in range(200):
        port = random.randrange(49152, 65532, 2)
        c = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            c.bind(("", port))
        except OSError:
            c.close()
            continue
        d = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        try:
            d.bind(("", port + 1))
        except OSError:
            d.close()
            c.close()
            continue
        c.settimeout(0.5)
        d.settimeout(0.5)
        return c, d
    c = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    c.bind(("", 0))
    c.settimeout(0.5)
    d = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    d.bind(("", 0))
    d.settimeout(0.5)
    return c, d


def wait_ok(sock, token, timeout):
    end = time.time() + timeout
    while time.time() < end:
        try:
            data, addr = sock.recvfrom(4096)
        except socket.timeout:
            continue
        r = parse_session(data)
        if r and r[0] == CMD_OK and r[2] == token:
            return r, addr
    return None, None


class AppleMidi:
    """Maître AppleMIDI minimal : envoie FA puis F8 et note l'heure réelle de chaque envoi."""

    def __init__(self, host, port, bpm, name):
        self.ip = socket.gethostbyname(host)
        self.port = port
        self.bpm = float(bpm)
        self.token = random.getrandbits(32)
        self.ssrc = random.getrandbits(32)
        self.ctrl, self.data = bind_pair()
        self.seq = random.randrange(0, 32768)
        self.tick_times = []
        self.lock = threading.Lock()
        self.stop_evt = threading.Event()
        self.thread = None
        self.ok = False

    def connect(self):
        self.ctrl.sendto(session_packet(CMD_IN, self.token, self.ssrc, "TAMBOUR-PC"), (self.ip, self.port))
        r, _addr = wait_ok(self.ctrl, self.token, 5.0)
        if not r:
            return False
        self.data.sendto(session_packet(CMD_IN, self.token, self.ssrc, "TAMBOUR-PC"), (self.ip, self.port + 1))
        r2, _addr2 = wait_ok(self.data, self.token, 5.0)
        if not r2:
            return False
        now = int(time.perf_counter() * 10000)
        self.data.sendto(struct.pack(">HHIB3xQQQ", 0xFFFF, CMD_CK, self.ssrc, 0, now, 0, 0), (self.ip, self.port + 1))
        self.ok = True
        return True

    def send_midi(self, midi):
        payload = bytes([len(midi) & 0x0F]) + bytes(midi)
        hdr = struct.pack(">BBHII", 0x80, 0x61, self.seq & 0xFFFF, 0, self.ssrc)
        self.seq = (self.seq + 1) & 0xFFFF
        try:
            self.data.sendto(hdr + payload, (self.ip, self.port + 1))
        except OSError:
            pass

    def start(self):
        self.thread = threading.Thread(target=self._run, name="applemidi-clock", daemon=True)
        self.thread.start()

    def _run(self):
        self.send_midi([0xFA])
        interval = 60.0 / self.bpm / 24.0
        n = 0
        next_t = time.perf_counter() + 0.1
        while not self.stop_evt.is_set():
            now = time.perf_counter()
            delay = next_t - now
            if delay > 0.002:
                time.sleep(delay - 0.002)
            while time.perf_counter() < next_t:
                pass
            ts = time.perf_counter()
            self.send_midi([0xF8])
            with self.lock:
                self.tick_times.append(ts)
            n += 1
            next_t += interval
        self.send_midi([0xFC])

    def tick_snapshot(self):
        with self.lock:
            return list(self.tick_times)

    def close(self):
        self.stop_evt.set()
        if self.thread is not None:
            self.thread.join(timeout=2)
        for s in (self.ctrl, self.data):
            try:
                s.close()
            except OSError:
                pass


class Recorder:
    def __init__(self, device, samplerate, threshold, min_gap, max_level=0.0):
        self.sr = int(samplerate) if samplerate else 48000
        self.threshold = float(threshold)
        self.min_gap = float(min_gap)
        self.max_level = float(max_level or 0.0)
        self.blocks = []
        self.adc_times = []
        self.offsets = []
        self.onsets = queue.Queue()
        self.last_onset_adc = None
        self.stream = sd.InputStream(device=device, channels=1, samplerate=self.sr, dtype="float32",
                                     blocksize=0, callback=self._cb)

    def _cb(self, indata, frames, t_info, status):
        x = np.asarray(indata[:, 0], dtype=np.float32).copy()
        self.blocks.append(x)
        adc = float(getattr(t_info, "inputBufferAdcTime", 0.0) or 0.0)
        cur = float(getattr(t_info, "currentTime", 0.0) or 0.0)
        self.adc_times.append(adc)
        self.offsets.append(time.perf_counter() - cur)
        absx = np.abs(x)
        if self.max_level > 0:
            absx[absx > self.max_level] = 0.0
        idx = np.flatnonzero(absx > self.threshold)
        if idx.size:
            i = int(idx[0])
            t_adc = adc + i / self.sr
            if self.last_onset_adc is None or t_adc - self.last_onset_adc > self.min_gap:
                self.last_onset_adc = t_adc
                self.onsets.put((t_adc, float(absx[i])))

    def start(self):
        self.blocks = []
        self.adc_times = []
        self.offsets = []
        self.last_onset_adc = None
        self.stream.start()

    def stop(self):
        self.stream.stop()
        self.stream.close()

    def audio(self):
        if not self.blocks:
            return np.zeros(0, dtype=np.float32), 0.0
        a = np.concatenate(self.blocks).astype(np.float32)
        perf_offset = mediane(self.offsets) if self.offsets else 0.0
        return a, self.adc_times[0] + perf_offset


def detect_onsets(audio, sr, threshold, min_gap_s, max_level=0.0):
    """Détecte les attaques (clic) à l'échantillon près, avec debounce."""
    absa = np.abs(audio)
    if max_level and max_level > 0:
        absa[absa > max_level] = 0.0
    onsets = []
    i = 0
    n = len(absa)
    min_gap = int(min_gap_s * sr)
    while i < n:
        if absa[i] > threshold:
            # pic local dans les 30 ms suivantes
            j1 = min(n, i + int(0.03 * sr))
            peak_i = i + int(np.argmax(absa[i:j1]))
            peak = float(absa[peak_i])
            seuil_on = max(threshold, peak * 0.1)
            a0 = max(0, peak_i - int(0.01 * sr))
            # remonte jusqu'à la dernière zone silencieuse avant le pic
            k = peak_i
            while k > a0 and absa[k] > seuil_on:
                k -= 1
            onset_i = k + 1
            onsets.append(onset_i)
            i = onset_i + min_gap
        else:
            i += 1
    return onsets


def main():
    ap = argparse.ArgumentParser(description="Mesure du décalage réel envoi/réception audio pour TAMBOUR.")
    ap.add_argument("--ipad", default="ipad8.local", help="hôte AppleMIDI de l'iPad (défaut ipad8.local)")
    ap.add_argument("--port", type=int, default=5004)
    ap.add_argument("--bpm", type=float, default=120.0)
    ap.add_argument("--seconds", type=float, default=15.0)
    ap.add_argument("--label", default="ipad", help="nom de l'iPad pour comparer les mesures")
    ap.add_argument("--listen", action="store_true", help="ne pas envoyer d'horloge (autre maître)")
    ap.add_argument("--device", default=None, help="numéro ou nom de l'entrée audio (défaut : entrée par défaut)")
    ap.add_argument("--samplerate", type=int, default=0, help="fréquence d'échantillonnage (défaut : 48000 ou appareil)")
    ap.add_argument("--threshold", type=float, default=0.02, help="seuil de détection du clic (0..1, défaut 0.02)")
    ap.add_argument("--max-level", type=float, default=0.0, help="ignorer les sons plus forts (0 = désactivé ; ex. 0.05 pour ne garder que le métronome)")
    ap.add_argument("--min-gap", type=float, default=0.15, help="délai minimal entre deux clics (s)")
    ap.add_argument("--search-ms", type=float, default=350.0, help="fenêtre après le temps pour trouver le clic")
    ap.add_argument("--json", metavar="FICHIER", help="enregistrer le résultat JSON")
    ap.add_argument("--outlier-ms", type=float, default=5.0, help="seuil pour compter un écart hors médiane (défaut 5 ms)")
    ap.add_argument("--scenario", default="", help="nom du scénario (reference, pi, tambour…)")
    ap.add_argument("--compare", nargs="+", metavar="JSON", help="comparer des résultats JSON et sortir")
    a = ap.parse_args()

    if a.compare:
        rows = []
        for chemin in a.compare:
            try:
                with open(chemin, encoding="utf-8") as f:
                    d = json.load(f)
            except Exception as e:
                print("lecture impossible %s : %s" % (chemin, e))
                continue
            rows.append(d)
        print("%-18s %-10s %4s %9s %9s %9s %9s %12s %11s %11s" % (
            "label", "scenario", "n", "med ms", "ecart ms", "min ms", "max ms", "derive ms/min", "clk jit ms", "clic Jit ms"))
        for d in rows:
            off = d.get("offset") or {}
            dr = d.get("drift") or {}
            cj = (d.get("click") or {}).get("jitter_ms")
            kj = (d.get("clock_send") or {}).get("jitter_ms")
            print("%-18s %-10s %4s %9s %9s %9s %9s %12s %11s %11s" % (
                str(d.get("label", "?"))[:18], str(d.get("scenario", ""))[:10], off.get("n", "-"),
                off.get("median_ms", "-"), off.get("stdev_ms", "-"), off.get("min_ms", "-"), off.get("max_ms", "-"),
                dr.get("slope_ms_per_min", "-"), kj if kj is not None else "-", cj if cj is not None else "-"))
        return 0

    try:
        dev, info, api_nom = choisir_entree_micro(a.device)
    except Exception as e:
        print("Entrée micro inutilisable : %s" % e)
        return 2
    if not a.samplerate:
        a.samplerate = int(info.get("default_samplerate") or 48000)
        if abs(a.samplerate - 48000) > 1000:
            a.samplerate = 48000
        try:
            sd.check_input_settings(device=dev, channels=1, samplerate=a.samplerate)
        except Exception:
            a.samplerate = int(info.get("default_samplerate") or 44100)
    print("Entrée micro : #%s %s (%s) · %d Hz" % (dev, info.get("name", "?"), api_nom, a.samplerate))

    rec = Recorder(dev, a.samplerate, a.threshold, a.min_gap, a.max_level)
    try:
        if os.name == "nt":
            ctypes.windll.winmm.timeBeginPeriod(1)
    except Exception:
        pass
    midi = None
    if not a.listen:
        midi = AppleMidi(a.ipad, a.port, a.bpm, "TAMBOUR-PC")
        if not midi.connect():
            print("AppleMIDI : impossible de joindre l'iPad %s" % a.ipad)
            return 1
        print("AppleMIDI : connecté à %s (%s), maître, %.2f BPM" % (a.ipad, midi.ip, a.bpm))

    rec.start()
    time.sleep(0.5)
    if midi:
        midi.start()
    print("Mesure %.1f s%s — laissez le métronome/la lecture tourner..." % (
        a.seconds, " (écoute seule)" if a.listen else ""))
    print("Label : %s" % a.label)

    end = time.perf_counter() + a.seconds
    printed = 0
    while time.perf_counter() < end:
        try:
            t_adc, amp = rec.onsets.get(timeout=0.1)
        except queue.Empty:
            continue
        # affichage en direct du clic détecté (estimation)
        offset_ms = mediane(rec.offsets) if rec.offsets else 0.0
        t_perf = t_adc + offset_ms
        info_live = ""
        if midi:
            ticks = midi.tick_snapshot()
            if ticks:
                per = 60.0 / a.bpm
                beat = ticks[0] + round((t_perf - ticks[0]) / per) * per
                info_live = " · écart %+.1f ms" % ((t_perf - beat) * 1000.0)
        t0_live = (rec.adc_times[0] + (mediane(rec.offsets) if rec.offsets else 0.0)) if rec.adc_times else 0.0
        print("  clic  t=%.3f s  niveau=%.3f%s" % (t_perf - t0_live, amp, info_live), flush=True)
        printed += 1

    if midi:
        midi.close()
    rec.stop()

    audio, t_start = rec.audio()
    dur = len(audio) / a.samplerate if a.samplerate else 0.0
    niveau_max = float(np.max(np.abs(audio))) if len(audio) else 0.0
    print("\nCapture : %.2f s, %d échantillons, niveau max %.3f" % (dur, len(audio), niveau_max))
    if niveau_max >= 0.98:
        print("ATTENTION : signal écrêté (niveau max %.2f) — baissez le volume de l'iPad, sinon les attaques sont déformées." % niveau_max)

    beats = []
    offsets = []
    click_intervals = []
    per = 60.0 / a.bpm
    listen_times = []
    abs_audio = np.abs(audio)
    if a.max_level > 0:
        abs_audio[abs_audio > a.max_level] = 0.0
    if midi and midi.tick_times:
        ticks = list(midi.tick_times)
        k = 0
        while True:
            idx = k * 24
            if idx >= len(ticks):
                break
            t_beat = ticks[idx]
            if t_beat > t_start + dur:
                break
            t0 = t_beat - 0.005
            t1 = t_beat + min(a.search_ms / 1000.0, per * 0.5)
            i0 = max(0, int(round((t0 - t_start) * a.samplerate)))
            i1 = min(len(audio), int(round((t1 - t_start) * a.samplerate)))
            if i1 > i0:
                seg = abs_audio[i0:i1]
                p = int(np.argmax(seg))
                peak = float(seg[p])
                if peak >= a.threshold:
                    j = i0 + p
                    while j > i0 and abs_audio[j] > max(a.threshold, peak * 0.1):
                        j -= 1
                    onset = (j + 1) / a.samplerate + t_start
                    off_ms = (onset - t_beat) * 1000.0
                    beats.append({"beat": k, "t_beat": round(t_beat - t_start, 6), "t_onset": round(onset - t_start, 6),
                                  "offset_ms": round(off_ms, 3), "peak": round(peak, 4)})
                    offsets.append(off_ms)
            k += 1
        for b0, b1 in zip(beats, beats[1:]):
            db = b1["beat"] - b0["beat"]
            if db > 0:
                click_intervals.append((b1["t_onset"] - b0["t_onset"]) * 1000.0 / db)
    else:
        onsets = detect_onsets(audio, a.samplerate, a.threshold, a.min_gap, a.max_level)
        times = [t_start + i / a.samplerate for i in onsets]
        click_intervals = [(times[i] - times[i - 1]) * 1000.0 for i in range(1, len(times))]
        listen_times = [round(t - t_start, 6) for t in times]
        print("  clics détectés : %d" % len(times))

    clock_send = {}
    if midi and len(midi.tick_times) > 1:
        ci = [(midi.tick_times[i] - midi.tick_times[i - 1]) * 1000.0 for i in range(1, len(midi.tick_times))]
        ideal = 60000.0 / a.bpm / 24.0
        clock_send = {"n": len(ci), "ideal_ms": round(ideal, 3), "mean_ms": round(moyenne(ci), 3),
                      "stdev_ms": round(ecart_type(ci), 3), "jitter_ms": round(ecart_type([x - ideal for x in ci]), 3),
                      "max_dev_ms": round(max(abs(x - ideal) for x in ci), 3),
                      "bpm": round(60000.0 / (moyenne(ci) * 24.0), 3)}
    click_stats = {}
    if click_intervals:
        ideal_b = per * 1000.0
        click_stats = {"n": len(click_intervals), "ideal_ms": round(ideal_b, 3), "mean_ms": round(moyenne(click_intervals), 3),
                       "stdev_ms": round(ecart_type(click_intervals), 3),
                       "jitter_ms": round(ecart_type([x - ideal_b for x in click_intervals]), 3),
                       "min_ms": round(min(click_intervals), 3), "max_ms": round(max(click_intervals), 3),
                       "bpm": round(60000.0 / moyenne(click_intervals), 3)}
    offset_stats = {}
    drift = {}
    outliers = []
    if offsets:
        med = mediane(offsets)
        offset_stats = {"n": len(offsets), "median_ms": round(med, 3), "mean_ms": round(moyenne(offsets), 3),
                        "stdev_ms": round(ecart_type(offsets), 3), "min_ms": round(min(offsets), 3),
                        "max_ms": round(max(offsets), 3), "spread_ms": round(max(offsets) - min(offsets), 3)}
        ts = [b["t_beat"] for b in beats]
        p = pente(ts, offsets)
        span = (max(ts) - min(ts)) if ts else 0.0
        drift = {"slope_ms_per_s": round(p, 3), "slope_ms_per_min": round(p * 60.0, 3),
                 "total_ms": round(p * span, 3), "span_s": round(span, 2)}
        outliers = [{"beat": b["beat"], "offset_ms": b["offset_ms"]} for b in beats
                    if abs(b["offset_ms"] - med) > a.outlier_ms]

    debut_unix = round(time.time() - (time.perf_counter() - t_start), 6)
    result = {"label": a.label, "scenario": a.scenario, "ipad": a.ipad, "bpm": a.bpm,
              "debut_unix": debut_unix,
              "mode": "listen" if a.listen else "master", "threshold": a.threshold,
              "max_level": a.max_level,
              "capture_s": round(dur, 3), "samplerate": a.samplerate, "clicks": len(beats),
              "clock_send": clock_send, "click": click_stats, "offset": offset_stats,
              "drift": drift, "outlier_ms": a.outlier_ms, "outliers": outliers, "beats": beats,
              "onsets_s": listen_times}
    print("\n=== RÉSULTAT — %s%s ===" % (a.label, (" · " + a.scenario) if a.scenario else ""))
    if clock_send:
        print("  horloge envoyée (PC) : %d F8 · intervalle idéal %.2f ms · moyenne %.2f ms · jitter %.3f ms · écart max %.3f ms · %.3f BPM" % (
            clock_send["n"], clock_send["ideal_ms"], clock_send["mean_ms"], clock_send["jitter_ms"],
            clock_send["max_dev_ms"], clock_send["bpm"]))
    if click_stats:
        print("  clics audio : %d intervalles · idéal %.2f ms · moyenne %.2f ms · jitter %.3f ms · min %.2f · max %.2f · %.3f BPM" % (
            click_stats["n"], click_stats["ideal_ms"], click_stats["mean_ms"], click_stats["jitter_ms"],
            click_stats["min_ms"], click_stats["max_ms"], click_stats["bpm"]))
        if abs(click_stats["mean_ms"] - click_stats["ideal_ms"]) > 0.25 * click_stats["ideal_ms"]:
            print("  ATTENTION : les clics détectés ne sont pas au rythme demandé (%.0f ms) — un seul clic par temps doit être audible, sans le reste du motif." % click_stats["ideal_ms"])
    if offsets:
        print("  décalage réel envoi -> attaque : médiane %.2f ms · moyenne %.2f ms · écart-type %.2f ms · min %.2f · max %.2f (n=%d)" % (
            offset_stats["median_ms"], offset_stats["mean_ms"], offset_stats["stdev_ms"],
            offset_stats["min_ms"], offset_stats["max_ms"], len(offsets)))
        print("  désynchronisation : dérive %+.3f ms/min (%+.3f ms sur %.1f s) · amplitude %.2f ms · outliers > %.1f ms : %d" % (
            drift["slope_ms_per_min"], drift["total_ms"], drift["span_s"], offset_stats["spread_ms"],
            a.outlier_ms, len(outliers)))
        print("  décalages par temps (ms) : " + " ".join("%.1f" % x for x in offsets))
    else:
        print("  aucun écart calculé (mode écoute ou aucun clic trouvé)")
    print("  résolution d'échantillon : %.2f ms" % (1000.0 / a.samplerate))
    if a.json:
        try:
            dossier = os.path.dirname(os.path.abspath(a.json))
            if dossier:
                os.makedirs(dossier, exist_ok=True)
            with open(a.json, "w", encoding="utf-8") as f:
                json.dump(result, f, ensure_ascii=False, indent=1)
            print("  JSON : %s" % a.json)
        except OSError as e:
            print("  JSON non écrit : %s" % e)
    try:
        if os.name == "nt":
            ctypes.windll.winmm.timeEndPeriod(1)
    except Exception:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
