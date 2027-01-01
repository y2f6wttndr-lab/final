#!/usr/bin/env python3
"""Mesure audio multicanal (MOTU 8pre FireWire, 4 paires stéréo WASAPI -> 8 entrées mono).

Capture les 4 paires analogiques en même temps, détecte les attaques par canal et
donne les instants d'attaque sur la MÊME base de temps ADC (inputBufferAdcTime,
commune aux 4 flux). On compare ainsi les canaux sans horloge croisée PC/Pi ni
biais d'horloge.

Usage :
    python outils/mesure-multicanal.py --seconds 20 --json .dsh-tmp-mesures/multi.json
    python outils/mesure-multicanal.py --seconds 20 --canaux "5=ipad6,6=ipad6,7=ipad8,8=ipad8"
    python outils/mesure-multicanal.py --comparer 5,7     # phase du canal 7 vs 5

Canaux de 1 à 8 : 1-2 = Analog 1-2, 3-4 = Analog 3-4, 5-6 = Analog 5-6, 7-8 = Analog 7-8.
"""
import argparse
import bisect
import json
import os
import sys
import time
import wave

PYLIBS = os.environ.get("TAMBOUR_PYLIBS", r"C:\Users\azerty\AppData\Local\tambour-tools\pylibs")
if os.path.isdir(PYLIBS) and PYLIBS not in sys.path:
    sys.path.insert(0, PYLIBS)

import numpy as np  # noqa: E402
import sounddevice as sd  # noqa: E402

PAIRES_ORDRE = ["Analog 1-2", "Analog 3-4", "Analog 5-6", "Analog 7-8"]


def trouver_paires(hostapi_nom="Windows WASAPI", motif="MOTU"):
    """Retourne [(device, nom, paire_index)] pour Analog 1-2, 3-4, 5-6, 7-8."""
    apis = sd.query_hostapis()
    indices = [i for i, h in enumerate(apis) if hostapi_nom.lower() in h["name"].lower()]
    if not indices:
        raise RuntimeError("API hôte introuvable : %s (disponibles : %s)" % (
            hostapi_nom, ", ".join(h["name"] for h in apis)))
    api = indices[0]
    trouves = {}
    for i, d in enumerate(sd.query_devices()):
        if d["hostapi"] != api:
            continue
        if motif.lower() not in d["name"].lower() or d.get("max_input_channels", 0) < 2:
            continue
        for k, pair in enumerate(PAIRES_ORDRE):
            if pair in d["name"]:
                trouves[k] = (i, d["name"], k)
    return [trouves[k] for k in sorted(trouves)]


def detect_onsets(audio, sr, threshold, min_gap_s, max_level=0.0):
    """Même détection que mesure-envoi-reception.py (attaque à l'échantillon près)."""
    absa = np.abs(audio)
    if max_level and max_level > 0:
        absa[absa > max_level] = 0.0
    onsets = []
    i = 0
    n = len(absa)
    min_gap = int(min_gap_s * sr)
    while i < n:
        if absa[i] > threshold:
            j1 = min(n, i + int(0.03 * sr))
            peak_i = i + int(np.argmax(absa[i:j1]))
            peak = float(absa[peak_i])
            seuil_on = max(threshold, peak * 0.1)
            a0 = max(0, peak_i - int(0.01 * sr))
            k = peak_i
            while k > a0 and absa[k] > seuil_on:
                k -= 1
            onset_i = k + 1
            onsets.append(onset_i)
            i = onset_i + min_gap
        else:
            i += 1
    return onsets


class Flux:
    def __init__(self, dev, nom, k):
        self.dev = dev
        self.nom = nom
        self.k = k
        self.blocs = []  # (adc, frames, np.ndarray[frames,2])
        self.map = []

    def cb(self, indata, frames, t, status):
        adc = float(getattr(t, "inputBufferAdcTime", 0.0) or 0.0)
        cur = float(getattr(t, "currentTime", 0.0) or 0.0)
        self.map.append(time.perf_counter() - cur)
        self.blocs.append((adc, frames, indata.copy()))


def stats_clics(onsets, sr, ideal_ms):
    if len(onsets) < 2:
        return {}
    ci = [(onsets[i] - onsets[i - 1]) * 1000.0 for i in range(1, len(onsets))]
    mean = sum(ci) / len(ci)
    var = sum((x - ideal_ms) ** 2 for x in ci) / len(ci)
    return {
        "n_intervalles": len(ci), "ideal_ms": round(ideal_ms, 3),
        "moyenne_ms": round(mean, 3), "jitter_ms": round(var ** 0.5, 3),
        "min_ms": round(min(ci), 3), "max_ms": round(max(ci), 3),
        "bpm": round(60000.0 / mean, 3) if mean > 0 else None,
    }


def main():
    ap = argparse.ArgumentParser(description="Mesure audio multicanal MOTU 8pre (8 entrées mono).")
    ap.add_argument("--seconds", type=float, default=15.0)
    ap.add_argument("--samplerate", type=int, default=44100)
    ap.add_argument("--threshold", type=float, default=0.05)
    ap.add_argument("--max-level", type=float, default=0.95)
    ap.add_argument("--min-gap", type=float, default=0.4)
    ap.add_argument("--bpm", type=float, default=120.0)
    ap.add_argument("--label", default="multicanal")
    ap.add_argument("--canaux", default="", help="étiquettes par canal, ex. 5=ipad6,7=ipad8")
    ap.add_argument("--comparer", default="", help="canaux à comparer, ex. 5,7 (phase du 2e vs 1er)")
    ap.add_argument("--fenetre", type=float, default=100.0, help="fenêtre (ms) des clics considérés comme sur le temps")
    ap.add_argument("--wav", default="", help="enregistrer l'audio brut des canaux dans un WAV 16 bits")
    ap.add_argument("--hostapi", default="Windows WASAPI")
    ap.add_argument("--motif", default="MOTU")
    ap.add_argument("--json", default="")
    a = ap.parse_args()

    paires = trouver_paires(a.hostapi, a.motif)
    if len(paires) < 1:
        print("aucune paire MOTU trouvée (%s / %s)" % (a.hostapi, a.motif))
        return 2
    print("paires : " + " | ".join("%s -> dev %d (canaux %d-%d)" % (n, d, 2 * k + 1, 2 * k + 2)
                                  for d, n, k in paires))

    flux = []
    for dev, nom, k in paires:
        f = Flux(dev, nom, k)
        flux.append(f)
    streams = [sd.InputStream(device=f.dev, channels=2, samplerate=a.samplerate,
                              dtype="float32", blocksize=0, callback=f.cb) for f in flux]
    for s in streams:
        s.start()
    print("Capture %.1f s à %d Hz — %d entrées mono" % (a.seconds, a.samplerate, 2 * len(paires)))
    time.sleep(a.seconds)
    for s in streams:
        s.stop()
        s.close()

    if not any(f.blocs for f in flux):
        print("aucun échantillon capturé")
        return 1

    # Audio brut éventuel (canaux actifs dans l'ordre des paires).
    if a.wav:
        try:
            nmin = min(len(np.concatenate([b[2] for b in f.blocs], axis=0)) for f in flux if f.blocs)
            pistes = [np.concatenate([b[2] for b in f.blocs], axis=0)[:nmin] for f in flux if f.blocs]
            tout = np.concatenate(pistes, axis=1)
            pcm = (np.clip(tout, -1, 1) * 32767).astype(np.int16)
            os.makedirs(os.path.dirname(os.path.abspath(a.wav)), exist_ok=True)
            with wave.open(a.wav, "wb") as w:
                w.setnchannels(tout.shape[1]); w.setsampwidth(2); w.setframerate(a.samplerate)
                w.writeframes(pcm.tobytes())
            print("WAV : %s (%d canaux, %.1f s)" % (a.wav, tout.shape[1], nmin / float(a.samplerate)))
        except OSError as e:
            print("WAV non écrit : %s" % e)

    # Base de temps ADC commune : on prend l'adc du premier bloc de chaque flux.
    t0 = min(f.blocs[0][0] for f in flux if f.blocs)
    etiquettes = {}
    for item in a.canaux.split(","):
        if "=" in item:
            k, v = item.split("=", 1)
            try:
                etiquettes[int(k)] = v.strip()
            except ValueError:
                pass

    resultat = {"label": a.label, "samplerate": a.samplerate, "threshold": a.threshold,
                "max_level": a.max_level, "min_gap": a.min_gap, "bpm": a.bpm,
                "debut_adc": round(t0, 6), "canaux": {}}

    for f in flux:
        if not f.blocs:
            continue
        audio = np.concatenate([b[2] for b in f.blocs], axis=0)
        # début de chaque bloc en échantillons cumulés + temps adc
        debuts = []
        cum = 0
        for adc, frames, _ in f.blocs:
            debuts.append((cum, adc))
            cum += frames
        for c in range(2):
            canal = 2 * f.k + c + 1  # 1..8
            x = audio[:, c]
            onsets_i = detect_onsets(x, a.samplerate, a.threshold, a.min_gap, a.max_level)
            temps = []
            for oi in onsets_i:
                # bloc contenant l'échantillon (debuts triés par cum)
                j = bisect.bisect_right([d[0] for d in debuts], oi) - 1
                j = max(0, min(j, len(debuts) - 1))
                start_i, adc = debuts[j]
                temps.append(adc + (oi - start_i) / float(a.samplerate))
            temps.sort()
            rel = [t - t0 for t in temps]
            st = stats_clics(temps, a.samplerate, 60000.0 / a.bpm)
            etiq = etiquettes.get(canal, "Analog %d" % canal)
            resultat["canaux"][str(canal)] = {
                "nom": etiq, "device": f.nom, "n_onsets": len(temps),
                "debut_adc": round(f.blocs[0][0] - t0, 6),
                "onsets_adc": [round(t, 6) for t in temps],
                "onsets_rel": [round(t, 6) for t in rel],
                "niveaux_crete": round(float(np.max(np.abs(x))), 4) if len(x) else 0.0,
                "stats": st,
            }
            print("  canal %d (%-10s) : %2d onsets · crête %.3f · %s" % (
                canal, etiq, len(temps), float(np.max(np.abs(x))) if len(x) else 0.0,
                ("moyenne %.2f ms, jitter %.2f ms, %.2f BPM" % (
                    st.get("moyenne_ms", 0), st.get("jitter_ms", 0), st.get("bpm") or 0)) if st else "pas d'intervalle"))

    # Comparaison directe de phase entre canaux (même horloge ADC).
    if a.comparer:
        try:
            ch = [int(x) for x in a.comparer.split(",")]
        except ValueError:
            ch = []
        if len(ch) >= 2:
            ref = resultat["canaux"].get(str(ch[0]))
            if ref and ref["n_onsets"] >= 2:
                for c in ch[1:]:
                    q = resultat["canaux"].get(str(c))
                    if not q or q["n_onsets"] < 2:
                        print("  comparaison %d -> %d : pas assez d'onsets" % (ch[0], c))
                        continue
                    per = 60.0 / a.bpm
                    refs = ref["onsets_adc"]
                    diffs = []
                    for t in q["onsets_adc"]:
                        # onset de q le plus proche d'un onset de ref (phase modulo 1 temps)
                        best = min(refs, key=lambda r: abs((t - r + per / 2) % per - per / 2))
                        d = ((t - best + per / 2) % per) - per / 2
                        diffs.append(d * 1000.0)
                    if diffs:
                        diffs.sort()
                        med = diffs[len(diffs) // 2]
                        moy = sum(diffs) / len(diffs)
                        ecart_type = (sum((d - moy) ** 2 for d in diffs) / len(diffs)) ** 0.5
                        proches = [d for d in diffs if abs(d) <= a.fenetre]
                        med_p = (sorted(proches)[len(proches) // 2]) if proches else None
                        print("  phase canal %d vs %d : médiane %+.2f ms, moyenne %+.2f ms, écart-type %.2f ms (%d mesures)" % (
                            c, ch[0], med, moy, ecart_type, len(diffs)))
                        print("    clics sur le temps (|d| <= %.0f ms) : %d / %d, médiane %s" % (
                            a.fenetre, len(proches), len(diffs),
                            ("%+.2f ms" % med_p) if med_p is not None else "—"))
                        resultat.setdefault("comparaisons", []).append({
                            "ref": ch[0], "canal": c, "mediane_ms": round(med, 3),
                            "moyenne_ms": round(moy, 3), "ecart_type_ms": round(ecart_type, 3), "n": len(diffs),
                            "fenetre_ms": a.fenetre, "n_sur_le_temps": len(proches),
                            "mediane_sur_le_temps_ms": (round(med_p, 3) if med_p is not None else None)})

    if a.json:
        try:
            os.makedirs(os.path.dirname(os.path.abspath(a.json)), exist_ok=True)
            with open(a.json, "w", encoding="utf-8") as f:
                json.dump(resultat, f, ensure_ascii=False, indent=1)
            print("JSON : %s" % a.json)
        except OSError as e:
            print("JSON non écrit : %s" % e)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        sys.exit(1)
