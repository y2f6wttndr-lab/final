#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Nouveau pupitre TAMBOUR — clone du pupitre tactile, sortie Mackie étendu.

L'ANCIEN PROGRAMME N'EST PAS MODIFIÉ : ce fichier le charge en lecture seule comme
bibliothèque d'interface (mêmes touches, mêmes modules, mêmes dessins) puis remplace
uniquement la couche d'émission. Aucun NRPN TAMBOUR n'est envoyé.

Sorties : PUPITRE MC P1..P4 (virtuelles, reliées aux iPad A–D par rtpmidid/ALSA).
Chaque commande part en SysEx Mackie étendu (voir mackie_ext.py). Les réponses des
iPad (songmap, transport, bpm) restent les NRPN miroir existants, lus par le même
chemin d'entrée que l'ancien pupitre.

États séparés : .tambour_mackie_*.json ; au premier lancement ils sont copiés depuis
les fichiers de l'ancien pupitre si les nouveaux n'existent pas encore.
"""
import hashlib
import importlib.util
import json
import os
import queue
import shutil
import sys
import threading
import time

import numpy as np

ICI = os.path.dirname(os.path.abspath(__file__))
if ICI not in sys.path:
    sys.path.insert(0, ICI)
from mackie_ext import encoder

ORIGINAL = os.environ.get("TAMBOUR_PUPITRE_ORIGINAL", "/home/azerty/pupitre_tambour.py")
PREFIXE = "PUPITRE MC"


def _charger_original():
    spec = importlib.util.spec_from_file_location("tambour_pupitre_original", ORIGINAL)
    if spec is None or spec.loader is None:
        raise RuntimeError("pupitre original introuvable : " + ORIGINAL)
    mod = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


BASE = _charger_original()
_BASE_PUPITRE = BASE.Pupitre

# [UI LÉGÈRE] Le pupitre est dessiné en 1920x720, puis recopié dans /dev/fb0.
# Pour alléger le Pi, on dessine en interne à une définition réduite (2/3 par
# défaut = 1280x480) et on agrandit au plus proche voisin vers le framebuffer.
# Toutes les coordonnées logiques restent celles de 1920x720 : seule la couche
# de dessin les met à l'échelle. TAMBOUR_ECHELLE=1 désactive ce mode.
_UI_SCALE = max(0.25, min(1.0, float(os.environ.get("TAMBOUR_ECHELLE", "0.6666666667"))))
_PG = BASE.pygame


def _ui_point(p, s):
    return (int(round(p[0] * s)), int(round(p[1] * s)))


def _ui_rect(r, s):
    if isinstance(r, _PG.Rect):
        return _PG.Rect(int(round(r.x * s)), int(round(r.y * s)),
                        max(1, int(round(r.width * s))), max(1, int(round(r.height * s))))
    x, y, w, h = r
    return (int(round(x * s)), int(round(y * s)), max(1, int(round(w * s))), max(1, int(round(h * s))))


def _ui_width(v, s):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return v
    if v <= 0:
        # pygame attend un entier : 0.0 (largeur nulle, bordure pleine) est refusé.
        return int(v)
    return max(1, int(round(v * s)))


def _ui_points(points, s):
    return [_ui_point(p, s) for p in points]


class _ScaledSurface:
    """Surface de dessin logique (1920x720) reportée dans une surface réelle plus petite."""

    def __init__(self, real, scale):
        self.real = real
        self.scale = float(scale)
        self._clip = None

    def fill(self, color, rect=None, special_flags=0):
        if rect is None:
            return self.real.fill(color, special_flags=special_flags)
        return self.real.fill(color, _ui_rect(rect, self.scale), special_flags)

    def set_clip(self, rect):
        self._clip = rect
        return self.real.set_clip(None if rect is None else _ui_rect(rect, self.scale))

    def get_clip(self):
        # La base sauvegarde le clip puis le restaure : on rend le rectangle
        # logique pour qu'il ne soit pas remis à l'échelle une seconde fois.
        return self._clip

    def blit(self, source, dest, area=None, special_flags=0):
        if isinstance(dest, _PG.Rect):
            d = _ui_rect(dest, self.scale)
        else:
            d = _ui_point(dest, self.scale)
        return self.real.blit(source, d, area, special_flags)

    def subsurface(self, rect):
        return self.real.subsurface(_ui_rect(rect, self.scale))

    def get_size(self):
        return self.real.get_size()

    def get_width(self):
        return self.real.get_width()

    def get_height(self):
        return self.real.get_height()


def _indices_ui(n_dst, n_src):
    """Indice du pixel source réduit pour chaque pixel de sortie (voisin le plus proche)."""
    return np.minimum(n_src - 1, ((np.arange(n_dst, dtype=np.float64) + 0.5) * (n_src / float(n_dst))).astype(np.int32))


def _ui_patch_draw():
    """Met à l'échelle les primitives pygame.draw quand elles visent la surface réduite."""
    draw = _PG.draw
    orig_rect, orig_circle = draw.rect, draw.circle
    orig_line, orig_lines, orig_polygon = draw.line, draw.lines, draw.polygon

    def rect(surface, color, r, width=0, border_radius=0, *args, **kwargs):
        if isinstance(surface, _ScaledSurface):
            s = surface.scale
            return orig_rect(surface.real, color, _ui_rect(r, s), _ui_width(width, s),
                             _ui_width(border_radius, s), *args, **kwargs)
        return orig_rect(surface, color, r, width, border_radius, *args, **kwargs)

    def circle(surface, color, center, radius, width=0, *args, **kwargs):
        if isinstance(surface, _ScaledSurface):
            s = surface.scale
            return orig_circle(surface.real, color, _ui_point(center, s),
                               max(1, int(round(radius * s))), _ui_width(width, s), *args, **kwargs)
        return orig_circle(surface, color, center, radius, width, *args, **kwargs)

    def line(surface, color, start, end, width=1, *args, **kwargs):
        if isinstance(surface, _ScaledSurface):
            s = surface.scale
            return orig_line(surface.real, color, _ui_point(start, s), _ui_point(end, s),
                             _ui_width(width, s), *args, **kwargs)
        return orig_line(surface, color, start, end, width, *args, **kwargs)

    def lines(surface, color, closed, points, width=1, *args, **kwargs):
        if isinstance(surface, _ScaledSurface):
            s = surface.scale
            return orig_lines(surface.real, color, closed, _ui_points(points, s),
                              _ui_width(width, s), *args, **kwargs)
        return orig_lines(surface, color, closed, points, width, *args, **kwargs)

    def polygon(surface, color, points, width=0, *args, **kwargs):
        if isinstance(surface, _ScaledSurface):
            s = surface.scale
            return orig_polygon(surface.real, color, _ui_points(points, s),
                                _ui_width(width, s), *args, **kwargs)
        return orig_polygon(surface, color, points, width, *args, **kwargs)

    draw.rect, draw.circle = rect, circle
    draw.line, draw.lines, draw.polygon = line, lines, polygon


_ui_patch_draw()

_TEXTES = {}


def _texte_cache(surface, s, size, color, pos, anchor="topleft", bold=True):
    """Texte mis en cache ; à l'échelle réduite, la police et la position sont réduites."""
    try:
        couleur = tuple(int(c) for c in color)
    except TypeError:
        couleur = tuple(color)
    if isinstance(surface, _ScaledSurface):
        sc = surface.scale
        nsize = max(1, int(round(int(size) * sc)))
        cle = (str(s), nsize, couleur, bool(bold))
        image = _TEXTES.get(cle)
        if image is None:
            image = BASE.font(nsize, bool(bold)).render(str(s), True, couleur)
            if len(_TEXTES) > 1536:
                _TEXTES.clear()
            _TEXTES[cle] = image
        rect = image.get_rect(**{anchor: _ui_point(pos, sc)})
        surface.real.blit(image, rect)
        return _PG.Rect(int(round(rect.x / sc)), int(round(rect.y / sc)),
                        int(round(rect.width / sc)), int(round(rect.height / sc)))
    cle = (str(s), int(size), couleur, bool(bold))
    image = _TEXTES.get(cle)
    if image is None:
        image = BASE.font(int(size), bool(bold)).render(str(s), True, couleur)
        if len(_TEXTES) > 1536:
            _TEXTES.clear()
        _TEXTES[cle] = image
    rect = image.get_rect(**{anchor: pos})
    surface.blit(image, rect)
    return rect


BASE.texte = _texte_cache

# Les touches noires du clavier portent les mêmes numéros que les pads (par ex. 37, 39,
# 44, 46...) : le filtre par note de l'ancien pupitre les coupait aussi. On le neutralise
# ici et on réserve ces numéros uniquement sur le canal des pads (voir jouer_note_mpk).
BASE.MPK_PADS_RESERVES = ()

# Le knob K5–K8 n'est plus un passe-bande : c'est le filtre bipolaire du mixeur.
BASE.MIX_KNOBS[1] = ("FILTRE", BASE.MIX_KNOBS[1][1], BASE.MIX_KNOBS[1][2], BASE.MIX_KNOBS[1][3])

# K1–K4 ne règlent plus le BASS/AIGU : ils envoient les 8 pistes de l'iPad vers
# l'ENVOI FX (BBD + réverb). Aucun changement du moteur TAMBOUR n'est nécessaire.
BASE.MIX_KNOBS[0] = ("ENVOI BBD", BASE.MIX_KNOBS[0][1], BASE.MIX_KNOBS[0][2], False)

# Chemins d'état propres au nouveau pupitre (l'ancien reste sur ses fichiers).
_anciens = (BASE.ETAT_PATH, BASE.MIX_PATH, BASE.LAYOUT_PATH)
_dossier = os.environ.get("TAMBOUR_MACKIE_STATE", "/home/azerty")
BASE.ETAT_PATH = os.path.join(_dossier, ".tambour_mackie_pupitre.json")
BASE.MIX_PATH = os.path.join(_dossier, ".tambour_mackie_mixeur.json")
BASE.LAYOUT_PATH = os.path.join(_dossier, ".tambour_mackie_disposition.json")
CLK_ETAT_PATH = os.environ.get("TAMBOUR_CLK_STATE") or os.path.join(_dossier, ".tambour_mackie_horloge.json")
HORLOGE_RTP_SCRIPT = os.path.join(ICI, "horloge_rtp.py")
MAITRE_PATH = os.environ.get("TAMBOUR_MAITRE_PATH") or os.path.join(_dossier, ".tambour_mackie_maitre.json")


def charger_maitre():
    """Réglage persistant CLOCK ENVOI : le Pi est-il maître de l'horloge ?"""
    try:
        with open(MAITRE_PATH, "r", encoding="utf-8") as f:
            d = json.load(f)
        return bool(d.get("maitre", False))
    except Exception:
        return False


def sauver_maitre(valeur):
    try:
        tmp = MAITRE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump({"maitre": bool(valeur)}, f)
        os.replace(tmp, MAITRE_PATH)
    except Exception as e:
        print("Sauvegarde réglage CLOCK ENVOI impossible :", e, flush=True)
try:
    for src, dst in zip(_anciens, (BASE.ETAT_PATH, BASE.MIX_PATH, BASE.LAYOUT_PATH)):
        if not os.path.exists(dst) and os.path.exists(src):
            shutil.copyfile(src, dst)
except Exception as e:
    print("Amorçage des états Mackie :", e, flush=True)

# --- Écran CALIBRATION : réglages du tactile du pupitre ---
BASE.MODULES_DISPO = tuple(BASE.MODULES_DISPO) + ("calibration",)
TACTILE_PATH = os.environ.get("TAMBOUR_TACTILE_PATH") or os.path.join(_dossier, ".tambour_mackie_tactile.json")
TACTILE_DEFAUT = {
    "delai_appui": 0, "anti_rebond": 0, "seuil_mouvement": 0, "lissage": 0,
    "x_min": 0, "x_max": 16383, "y_min": 0, "y_max": 9599,
}
# (clé, libellé, min, max, pas, suffixe)
TACTILE_CHAMPS = (
    ("delai_appui", "DÉLAI APPUI", 0, 400, 20, "ms"),
    ("anti_rebond", "ANTI-REBOND", 0, 400, 20, "ms"),
    ("seuil_mouvement", "SEUIL MOUVEMENT", 0, 64, 4, "px"),
    ("lissage", "LISSAGE", 0, 90, 10, "%"),
    ("x_min", "X MIN (RAW)", 0, 16000, 32, ""),
    ("x_max", "X MAX (RAW)", 500, 16383, 32, ""),
    ("y_min", "Y MIN (RAW)", 0, 9200, 16, ""),
    ("y_max", "Y MAX (RAW)", 300, 9599, 16, ""),
)


def borner_tactile(c):
    """Ramène les réglages dans leurs bornes et garantit x_min < x_max, y_min < y_max."""
    for cle, _lib, mn, mx, _pas, _suf in TACTILE_CHAMPS:
        try:
            v = int(round(float(c.get(cle, TACTILE_DEFAUT[cle]))))
        except Exception:
            v = TACTILE_DEFAUT[cle]
        c[cle] = max(mn, min(mx, v))
    c["x_min"] = min(c["x_min"], c["x_max"] - 200)
    c["x_max"] = max(c["x_max"], c["x_min"] + 200)
    c["y_min"] = min(c["y_min"], c["y_max"] - 200)
    c["y_max"] = max(c["y_max"], c["y_min"] + 200)
    return c


def charger_tactile():
    c = dict(TACTILE_DEFAUT)
    try:
        with open(TACTILE_PATH, "r", encoding="utf-8") as f:
            d = json.load(f)
        if isinstance(d, dict):
            for cle in TACTILE_DEFAUT:
                if cle in d and isinstance(d[cle], (int, float)):
                    c[cle] = d[cle]
    except Exception:
        pass
    return borner_tactile(c)


def sauver_tactile(c):
    try:
        tmp = TACTILE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(c, f, indent=1)
        os.replace(tmp, TACTILE_PATH)
    except Exception as e:
        print("Sauvegarde calibration tactile impossible :", e, flush=True)


class SortieMackie(BASE.SortieMIDI):
    """Remplace seulement l'émission. Les helpers ALSA (_clients) de l'ancien restent utilisés."""

    def __init__(self):
        self.port = None          # aucun port global : chaque commande part vers les sorties P1..P4
        self.sorties = []
        self.route_ok = False
        self.verrou = threading.Lock()   # le fil MPK et la boucle d'affichage partagent les sorties
        try:
            import mido
            self.mido = mido
        except Exception as e:
            self.mido = None
            print("MIDI indisponible :", e, flush=True)

    def verifier_route(self, force=False):
        return bool(self.route_ok)

    def _emettre(self, port, nom, valeur01):
        if self.mido is None:
            return False
        with self.verrou:
            port.send(self.mido.Message("sysex", data=list(encoder(nom, valeur01))))
        return True

    def nrpn(self, nom, valeur01):
        """Commande globale (bpm, playstop, mute:i…) -> toutes les sorties MK Mackie des iPad en ligne."""
        if self.mido is None:
            return False
        ok = False
        for port in list(self.sorties):
            try:
                ok = self._emettre(port, nom, valeur01) or ok
            except Exception as e:
                print("Envoi Mackie %s : %s" % (nom, e), flush=True)
        return ok

    def appui(self, nom):
        self.nrpn(nom, 1.0)
        self.nrpn(nom, 0.0)


class PupitreMackie(BASE.Pupitre):
    """Même Pupitre (interface et logique locale intactes), sortie Mackie étendue."""

    CANAL_PADS_MPK = 9   # canal MIDI 10, réglage usine des pads du MPK Mini Mk II
    CANAL_EFFETS_MPK = 10  # canal MIDI 11 : pads d'effets du Programme 2
    # Banque A du programme actif : pads 1..8 (notes 44..51) -> pistes 1..8.
    # Chaque pad déclenche le son de base de sa piste (cible trig:<piste>).
    PADS_PISTES_MPK = {44: 0, 45: 1, 46: 2, 47: 3, 48: 4, 49: 5, 50: 6, 51: 7}
    # Programme 2 : Banque A -> STRAWBERRY 0–7, Banque B -> VANILLA 8–15.
    EFFETS_PADS_MPK = {
        37: 0, 36: 1, 42: 2, 82: 3, 40: 4, 38: 5, 46: 6, 44: 7,   # Banque A (A1..A8)
        48: 8, 47: 9, 45: 10, 43: 11, 49: 12, 55: 13, 51: 14, 53: 15,  # Banque B (B1..B8)
    }

    def __init__(self):
        # Les notes du MPK sont jouées tout de suite par un fil dédié : la boucle
        # d'affichage peut s'arrêter ~0,3 s pour relancer aconnect, ce qui regroupait
        # les notes et les faisait paraître quantisées.
        self.file_mpk_notes = queue.Queue()
        super().__init__()
        # [UI LÉGÈRE] On remplace la surface 1920x720 de la base par une surface
        # réduite : tout le dessin logique reste inchangé, mais les pixels sont
        # calculés en 1280x480 puis agrandis au voisin le plus proche vers /dev/fb0.
        self._ui_pixels = None
        if _UI_SCALE < 0.999:
            sw = max(1, int(round(BASE.W * _UI_SCALE)))
            sh = max(1, int(round(BASE.H * _UI_SCALE)))
            self.ecran = _ScaledSurface(_PG.Surface((sw, sh)), _UI_SCALE)
            self._ui_pixels = (_indices_ui(BASE.W, sw), _indices_ui(BASE.H, sh))
        self.mpk_axe_cible = None
        self.mpk_pad_slot = None
        self.mpk_pads_tenus = {}
        self.mpk_mode_fx = False
        self.mpk_effet_actif = None
        self.mpk_effet_slot = None
        self.mpk_effets_tenus = {}
        self.mpk_effets_ordre = []
        self._mpk_verif = 0.0
        self._fil_mpk = threading.Thread(target=self._boucle_mpk_notes, name="mpk-notes", daemon=True)
        self._fil_mpk.start()
        self._tactile_reglages = charger_tactile()
        self._tactile_attente = {}
        self._tactile_ignores = set()
        self._tactile_blocage = 0.0
        # MIDI CLOCK SEND : horloge maître RTP-MIDI émise depuis le module TRANSPORT.
        self._clk_running = False
        self._clk_proc = None
        self._clk_arret_voulu = False
        self._clk_cibles = []
        self._clk_erreur = ""
        self._clk_nb_ipads = 0
        self._clk_maitre = charger_maitre()
        # L'horloge n'est envoyée que pendant la lecture : un fil la coupe dès que
        # la lecture s'arrête, quel que soit le chemin d'arrêt (touche STOP, miroir,
        # perte de maîtrise). Sans cela, le processus d'horloge continuait ses F8
        # après l'arrêt.
        self._fil_clk_etat = threading.Thread(target=self._boucle_horloge, name="midi-clock-etat", daemon=True)
        self._fil_clk_etat.start()

    def publier_rect(self, rect):
        """Écrit un rectangle logique dans /dev/fb0, en agrandissant le rendu réduit."""
        if not isinstance(self.ecran, _ScaledSurface):
            return _BASE_PUPITRE.publier_rect(self, rect)
        rect = _PG.Rect(rect).clip(_PG.Rect(0, 0, BASE.W, BASE.H))
        if rect.width <= 0 or rect.height <= 0:
            return
        ix, iy = self._ui_pixels
        sx = ix[rect.x:rect.right]
        sy = iy[rect.y:rect.bottom]
        sx0, sx1 = int(sx.min()), int(sx.max()) + 1
        sy0, sy1 = int(sy.min()), int(sy.max()) + 1
        zone = self.ecran.real.subsurface(_PG.Rect(sx0, sy0, sx1 - sx0, sy1 - sy0))
        rgb = np.frombuffer(_PG.image.tobytes(zone, "RGB"), dtype=np.uint8).reshape(
            sy1 - sy0, sx1 - sx0, 3)
        rgb = rgb[sy - sy0][:, sx - sx0]
        v16 = (((rgb[..., 0].astype(np.uint16) >> 3) << 11)
               | ((rgb[..., 1].astype(np.uint16) >> 2) << 5)
               | (rgb[..., 2].astype(np.uint16) >> 3))
        fb = np.frombuffer(self.fb_mm, dtype="<u2").reshape(BASE.H, BASE.W)
        fb[rect.y:rect.bottom, rect.x:rect.right] = v16.astype("<u2")

    def capturer_png(self, chemin):
        if isinstance(self.ecran, _ScaledSurface):
            _PG.image.save(_PG.transform.scale(self.ecran.real, (BASE.W, BASE.H)), chemin)
        else:
            _PG.image.save(self.ecran, chemin)

    def _callback_mpk(self, msg):
        # Joystick coupé : le pitch bend est ignoré. Le CC1 du joystick est le même
        # que K1 ; il repart vers le mixeur, donc K1 peut piloter l'envoi de la tranche A.
        if msg.type in ("note_on", "note_off"):
            self.file_mpk_notes.put(msg)
        elif msg.type == "pitchwheel":
            return
        else:
            self.file_mpk.put(msg)

    def envoyer_init_ipads(self, slots=None):
        """Réinitialise l'ancien EQ et la modulation du joystick à chaque initialisation."""
        self._eq_reset = [False] * BASE.MIX_N
        r = super().envoyer_init_ipads(slots)
        for i in range(BASE.MIX_N):
            if self.ipad_du_slot(i) is not None:
                self.nrpn_piste(i, "mpkax:mw", 0.0)
                self.nrpn_piste(i, "mpkax:pb", 0.5)
        return r

    def envoyer_tone(self, i, valeur):
        """K1–K4 : niveau d'envoi global (0..1) des 8 pistes de l'iPad vers l'ENVOI FX.

        L'ENVOI FX est le bus existant de TAMBOUR qui alimente le BBD et la réverb.
        Au premier envoi de chaque iPad, l'ancien EQ (fx.lo / fx.hi) est remis à plat.
        """
        if self.ipad_du_slot(i) is None:
            return
        v = max(0.0, min(1.0, float(valeur)))
        if not hasattr(self, "_eq_reset"):
            self._eq_reset = [False] * BASE.MIX_N
        if not self._eq_reset[i]:
            for t in range(8):
                self.nrpn_piste(i, "p:%d:fx.lo" % t, 0.5)   # ancien EQ neutre
                self.nrpn_piste(i, "p:%d:fx.hi" % t, 0.5)
            self._eq_reset[i] = True
        for t in range(8):
            self.nrpn_piste(i, "send:%d" % t, v)

    @staticmethod
    def _format_mix(cle, v):
        if cle == "tone":
            return "%d %%" % int(round(float(v) * 100))
        return _BASE_PUPITRE._format_mix(cle, v)

    def envoyer_bp(self, i, valeur):
        """Filtre bipolaire de console DJ : gauche = passe-bas, droite = passe-haut,
        centre = neutre (zone morte ±0,02). Le knob BP FILTER (K5–K8) pilote le
        filtre d'insert bipolaire des 8 pistes de l'iPad : fx.flt, SVF TPT 12 dB/oct,
        négatif = passe-bas, positif = passe-haut. La résonance reste fx.res,
        réglable sur l'iPad ou par le PAD XY du pupitre.

        L'ancien forçage ftype/filt en PASSE-BANDE n'est plus envoyé : au premier
        envoi de la session, les filtres internes des pistes sont remis en
        passe-bas ouvert (LP + coupure 1.0) pour effacer l'état laissé par l'ancien
        réglage.
        """
        if self.ipad_du_slot(i) is None:
            return
        v = max(0.0, min(1.0, float(valeur)))
        if self.bp_mode[i] != "bip":
            for t in range(8):
                self.nrpn_piste(i, "p:%d:ftype" % t, 0.0)   # synthés : retour LP
                self.nrpn_piste(i, "p:%d:filt" % t, 0.0)    # batterie : retour passe-bas
            self.envoyer_cut(i, 1.0)                        # coupure ouverte
            self.bp_mode[i] = "bip"
        d = v - 0.5
        if abs(d) <= 0.02:
            pos = 0.5                                      # neutre
        else:
            pos = 0.5 + (0.5 if d > 0 else -0.5) * (abs(d) - 0.02) / 0.48
        for t in range(8):
            self.nrpn_piste(i, "p:%d:fx.flt" % t, pos)

    # --- écran CALIBRATION et filtres du tactile -----------------------------
    def _tactile_preparer(self):
        if not hasattr(self, "_tactile_reglages"):
            self._tactile_reglages = charger_tactile()
        if not hasattr(self, "_tactile_attente"):
            self._tactile_attente = {}
        if not hasattr(self, "_tactile_ignores"):
            self._tactile_ignores = set()
        if not hasattr(self, "_tactile_blocage"):
            self._tactile_blocage = 0.0

    def _tactile_xy(self, d):
        """Convertit les coordonnées brutes du contrôleur en pixels écran, avec calibration."""
        c = self._tactile_reglages
        xmin = float(c["x_min"]); xmax = float(c["x_max"])
        ymin = float(c["y_min"]); ymax = float(c["y_max"])
        if xmax <= xmin:
            xmax = xmin + 1.0
        if ymax <= ymin:
            ymax = ymin + 1.0
        x = int(round((float(d.get("x", 0)) - xmin) * BASE.W / (xmax - xmin + 1.0)))
        y = int(round((float(d.get("y", 0)) - ymin) * BASE.H / (ymax - ymin + 1.0)))
        return max(0, min(BASE.W - 1, x)), max(0, min(BASE.H - 1, y))

    def _tactile_attente_traiter(self):
        """Active les contacts qui ont tenu assez longtemps (délai d'appui)."""
        if not getattr(self, "_tactile_attente", None):
            return False
        c = self._tactile_reglages
        maintenant = time.monotonic()
        changed = False
        for s, att in list(self._tactile_attente.items()):
            d = self.slots_bruts.get(s)
            if not d or d.get("id", -1) != att.get("id") or "x" not in d or "y" not in d:
                self._tactile_attente.pop(s, None)
                continue
            x, y = self._tactile_xy(d)
            att["x"] = x
            att["y"] = y
            if abs(x - att["x0"]) > 40 or abs(y - att["y0"]) > 40:
                self._tactile_attente.pop(s, None)
                self._tactile_ignores.add(s)
                continue
            if maintenant - att["t0"] >= c["delai_appui"] / 1000.0:
                self._tactile_attente.pop(s, None)
                self.pressed[s] = {"id": d.get("id"), "x": x, "y": y,
                                   "rawx": d.get("x"), "rawy": d.get("y")}
                print("TAP %d,%d (slot %s, brut %s,%s)" %
                      (x, y, s, d.get("x"), d.get("y")), flush=True)
                if self.appui(x, y, s):
                    changed = True
        return changed

    def appliquer_slots(self):
        """Gestion des contacts avec délai d'appui, anti-rebond, seuil, lissage et calibration."""
        self._tactile_preparer()
        c = self._tactile_reglages
        maintenant = time.monotonic()
        changed = False
        actifs = {s: d for s, d in self.slots_bruts.items()
                  if d.get("id", -1) >= 0 and "x" in d and "y" in d}
        for s, d in actifs.items():
            if s in self._tactile_ignores:
                continue
            x, y = self._tactile_xy(d)
            idn = d.get("id")
            att = self._tactile_attente.get(s)
            if att is not None:
                if att.get("id") != idn:
                    self._tactile_attente.pop(s, None)
                    att = None
                else:
                    att["x"] = x; att["y"] = y
                    att["rawx"] = d.get("x"); att["rawy"] = d.get("y")
                    if abs(x - att["x0"]) > 40 or abs(y - att["y0"]) > 40:
                        self._tactile_attente.pop(s, None)
                        self._tactile_ignores.add(s)
                    continue
            ancien = self.pressed.get(s)
            if ancien is None or ancien.get("id") != idn:
                if maintenant < self._tactile_blocage:
                    self._tactile_ignores.add(s)
                    continue
                if c["delai_appui"] > 0:
                    self._tactile_attente[s] = {
                        "id": idn, "t0": maintenant, "x0": x, "y0": y, "x": x, "y": y,
                        "rawx": d.get("x"), "rawy": d.get("y"),
                    }
                    continue
                self.pressed[s] = {"id": idn, "x": x, "y": y,
                                   "rawx": d.get("x"), "rawy": d.get("y")}
                print("TAP %d,%d (slot %s, brut %s,%s)" %
                      (x, y, s, d.get("x"), d.get("y")), flush=True)
                if self.appui(x, y, s):
                    changed = True
            else:
                if x == ancien.get("x") and y == ancien.get("y"):
                    continue
                dx = x - ancien.get("x", x)
                dy = y - ancien.get("y", y)
                if max(abs(dx), abs(dy)) < c["seuil_mouvement"]:
                    continue
                if c["lissage"] > 0:
                    a = 1.0 - max(0.0, min(0.9, c["lissage"] / 100.0))
                    nx = ancien["x"] + dx * a
                    ny = ancien["y"] + dy * a
                else:
                    nx, ny = x, y
                ancien["x"] = nx; ancien["y"] = ny
                ancien["rawx"] = d.get("x"); ancien["rawy"] = d.get("y")
                if self.glisser(s, nx, ny):
                    changed = True
        # contacts actifs relachés
        for s in list(self.pressed.keys()):
            if s not in actifs:
                del self.pressed[s]
                self.drags.pop(s, None)
                if s in getattr(self, "padxy_slots", ()):
                    self.padxy_slots.discard(s)
                    if not self.padxy_slots:
                        self.fin_pad_xy()
                self._tactile_blocage = maintenant + c["anti_rebond"] / 1000.0
        # contacts en attente relachés avant activation
        for s in list(self._tactile_attente.keys()):
            if s not in actifs:
                del self._tactile_attente[s]
                self._tactile_blocage = maintenant + c["anti_rebond"] / 1000.0
        for s in list(self._tactile_ignores):
            if s not in actifs:
                self._tactile_ignores.discard(s)
        return changed

    def lire_tactile(self):
        """Lit le tactile puis fait expirer les délais d'appui en attente."""
        self._tactile_preparer()
        changed = super().lire_tactile()
        if self._tactile_attente:
            changed = self._tactile_attente_traiter() or changed
        return changed

    def regler_tactile(self, cle, delta):
        c = self._tactile_reglages
        for k, _lib, mn, mx, _pas, _suf in TACTILE_CHAMPS:
            if k == cle:
                c[k] = max(mn, min(mx, int(round(float(c.get(k, 0)) + delta))))
                break
        borner_tactile(c)
        sauver_tactile(c)
        self.marquer_module("calibration")

    def reinitialiser_tactile(self):
        self._tactile_reglages = dict(TACTILE_DEFAUT)
        borner_tactile(self._tactile_reglages)
        self._tactile_attente = {}
        self._tactile_ignores = set()
        sauver_tactile(self._tactile_reglages)
        print("Calibration tactile réinitialisée", flush=True)
        self.marquer_module("calibration")

    def dessiner_calibration(self, surface, z):
        x0 = BASE.XS[z]
        c = self._tactile_reglages
        self.panneau(surface, x0, BASE.CYAN, "CALIBRATION")
        self.bouton_module(surface, z)
        y0 = BASE.TOP + 64
        for i, (cle, lib, _mn, _mx, pas, suf) in enumerate(TACTILE_CHAMPS):
            y = y0 + i * 52
            BASE.texte(surface, lib, 16, BASE.TXT, (x0 + 30, y + 10), "topleft", True)
            rm = BASE.pygame.Rect(x0 + BASE.PANEL_W - 206, y, 54, 42)
            rp = BASE.pygame.Rect(x0 + BASE.PANEL_W - 84, y, 54, 42)
            self.bouton(surface, rm, "−", 25, BASE.BTN, BASE.TXT, BASE.BTN_BORDER,
                        lambda k=cle, p=-pas: self.regler_tactile(k, p), radius=12)
            self.bouton(surface, rp, "+", 25, BASE.BTN, BASE.TXT, BASE.BTN_BORDER,
                        lambda k=cle, p=pas: self.regler_tactile(k, p), radius=12)
            v = c.get(cle, 0)
            BASE.texte(surface, ("%d %s" % (v, suf)).strip(), 16, BASE.TXT,
                       (x0 + BASE.PANEL_W - 118, y + 21), "center", False)
        note_y = y0 + len(TACTILE_CHAMPS) * 52 + 4
        BASE.texte(surface, "PRESSION NON DISPONIBLE · X 0..16383 · Y 0..9599",
                   13, BASE.MUTED, (x0 + BASE.PANEL_W // 2, note_y), "midtop", False)
        BASE.texte(surface, "VALEURS NEUTRES = COMPORTEMENT D'ORIGINE",
                   12, BASE.MUTED, (x0 + BASE.PANEL_W // 2, note_y + 22), "midtop", False)
        rr = BASE.pygame.Rect(x0 + BASE.PANEL_W // 2 - 130, BASE.TOP + BASE.PANEL_H - 82, 260, 46)
        self.bouton(surface, rr, "RÉINITIALISER", 18, BASE.BTN, BASE.TXT, BASE.BTN_BORDER,
                    self.reinitialiser_tactile, radius=14)

    # --- MIDI CLOCK SEND : horloge maître RTP-MIDI dans le module TRANSPORT ---
    @staticmethod
    def _clk_port_valide(nom):
        """Ports des iPad présents en RTP-MIDI (un port par iPad)."""
        n = str(nom).lower()
        return (str(nom).startswith("rtpmidid:")
                and "network export" not in n
                and "announcement" not in n)

    def _clk_preparer(self):
        if not hasattr(self, "_clk_running"):
            self._clk_running = False
        if not hasattr(self, "_clk_proc"):
            self._clk_proc = None
        if not hasattr(self, "_clk_arret_voulu"):
            self._clk_arret_voulu = False
        if not hasattr(self, "_clk_cibles"):
            self._clk_cibles = []
        if not hasattr(self, "_clk_erreur"):
            self._clk_erreur = ""
        if not hasattr(self, "_clk_nb_ipads"):
            self._clk_nb_ipads = 0
        if not hasattr(self, "_clk_maitre"):
            self._clk_maitre = False

    def _clk_lire_erreur(self):
        """Erreur écrite par le processus d'horloge (fichier d'état)."""
        try:
            with open(CLK_ETAT_PATH, "r", encoding="utf-8") as f:
                d = json.load(f)
            return str(d.get("erreur") or "")
        except Exception:
            return ""

    def _clk_surveiller(self, proc):
        """Surveille le processus d'horloge et met l'écran à jour s'il s'arrête."""
        try:
            code = proc.wait()
        except Exception:
            code = None
        if self._clk_proc is not proc:
            return
        voulu = self._clk_arret_voulu
        self._clk_proc = None
        self._clk_running = False
        self._clk_nb_ipads = 0
        if not voulu:
            erreur = self._clk_lire_erreur()
            self._clk_erreur = erreur or "HORLOGE INTERROMPUE"
            print("MIDI clock send : arrêt inattendu (code %s) : %s" % (code, self._clk_erreur), flush=True)
        try:
            self.marquer_module("transport")
        except Exception:
            pass

    def _clk_start(self):
        """Lance le processus dédié qui émet START/F8/STOP vers tous les iPad RTP-MIDI."""
        self._clk_preparer()
        if not (self._clk_maitre and self.etat.get("playing")):
            return
        if self._clk_running:
            return
        self._clk_cibles = []
        self._clk_erreur = ""
        self._clk_nb_ipads = 0
        try:
            import mido
            tous = list(mido.get_output_names())
        except Exception as e:
            self._clk_erreur = "MIDI INDISPONIBLE"
            print("MIDI clock :", e, flush=True)
            self.marquer_module("transport")
            return
        ipads = [n for n in tous if self._clk_port_valide(n)]
        if not ipads:
            self._clk_erreur = "AUCUN iPAD RTP-MIDI"
            print("MIDI clock : aucun iPad RTP-MIDI disponible", flush=True)
            self.marquer_module("transport")
            return
        try:
            os.unlink(CLK_ETAT_PATH)
        except OSError:
            pass
        commande = [sys.executable, HORLOGE_RTP_SCRIPT, BASE.ETAT_PATH, CLK_ETAT_PATH] + ipads
        try:
            proc = BASE.subprocess.Popen(commande, stdin=BASE.subprocess.DEVNULL,
                                         stdout=None, stderr=None, close_fds=True)
        except Exception as e:
            self._clk_erreur = "HORLOGE INDISPONIBLE"
            print("MIDI clock : lancement impossible : %s" % e, flush=True)
            self.marquer_module("transport")
            return
        self._clk_proc = proc
        self._clk_arret_voulu = False
        self._clk_running = True
        self._clk_cibles = list(ipads)
        self._clk_nb_ipads = len(ipads)
        threading.Thread(target=self._clk_surveiller, args=(proc,),
                         name="midi-clock-watch", daemon=True).start()
        print("MIDI clock send : START -> %d iPad(s) : %s (pid %s)" % (
            len(ipads), ", ".join(ipads), getattr(proc, "pid", "?")), flush=True)
        self.marquer_module("transport")

    def _clk_stop(self):
        """Demande au processus d'horloge d'envoyer STOP (FC) et de fermer les sorties."""
        self._clk_preparer()
        proc = self._clk_proc
        self._clk_arret_voulu = True
        self._clk_running = False
        self._clk_nb_ipads = 0
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass
            try:
                proc.wait(timeout=1.5)
            except Exception:
                try:
                    proc.kill()
                    proc.wait(timeout=0.5)
                except Exception:
                    pass
        self._clk_proc = None
        self._clk_cibles = []
        self._clk_erreur = ""
        print("MIDI clock send : STOP", flush=True)
        self.marquer_module("transport")

    def _boucle_horloge(self):
        """Surveille la lecture : l'horloge est coupée dès qu'elle s'arrête."""
        while True:
            time.sleep(0.05)
            try:
                self._clk_preparer()
                if self._clk_running and not (self._clk_maitre and self.etat.get("playing")):
                    self._clk_stop()
            except Exception as e:
                print("MIDI clock : surveillance de la lecture : %s" % e, flush=True)

    def controle_miroir_recu(self, source, nom, v):
        """Quand le Pi est maître de l'horloge, les iPad (esclaves) ne réécrivent
        ni son tempo ni sa LECTURE par le miroir NRPN. Sans cela, le BPM renvoyé
        par les esclaves faisait osciller l'horloge (177/178/179/180/181) et la
        LECTURE du Pi repartait seule à chaque START reçu des iPad."""
        self._clk_preparer()
        if self._clk_maitre and nom in ("etat:lecture", "bpm"):
            return
        return super().controle_miroir_recu(source, nom, v)

    def basculer_lecture(self):
        """LECTURE possible seulement si CLOCK ENVOI est rouge (Pi maître).
        STOP reste toujours possible. LECTURE démarre aussi l'envoi d'horloge."""
        self._clk_preparer()
        if not self._clk_maitre and not self.etat.get("playing"):
            print("LECTURE désactivée : Pi non maître (CLOCK ENVOI vert)", flush=True)
            return
        super().basculer_lecture()
        if self.etat.get("playing"):
            self._clk_start()
        else:
            self._clk_stop()

    def demander_transport(self):
        """N'interroge la sonde de transport que pendant la lecture.

        À l'arrêt, le pupitre envoyait « sonde:transport » toutes les 1,5 s,
        et l'iPad répondait par ses NRPN de miroir : des messages réguliers
        sans aucun rapport avec le tempo, reçus en permanence par l'iPad.
        """
        if not self.etat.get("playing"):
            return
        return super().demander_transport()

    def demander_songs(self, force=False):
        """Garde le miroir SONG sans relancer le sondage permanent à l'arrêt.

        Pendant la lecture, la base relit la carte en boucle (1,5 s) pour le
        miroir en direct. À l'arrêt, la carte n'est demandée que si elle manque
        ou si un geste l'a marquée à rafraîchir (démarrage, changement de module
        ou d'iPad, bascule vers SONG), avec une nouvelle tentative toutes les 3 s
        tant que l'iPad n'a pas répondu. Une fois la carte connue, le Pi
        n'envoie plus de demande périodique.
        """
        if self.etat.get("playing"):
            return super().demander_songs(force)
        maintenant = time.monotonic()
        for slot in sorted(self.slots_song_visibles()):
            if self.ipad_du_slot(slot) is None:
                continue
            d = self.song_data[slot]
            if not force and not d["a_demander"]:
                if d["map"] is not None or maintenant - d["demande_t"] < 3.0:
                    continue
            d["a_demander"] = False
            d["demande_t"] = maintenant
            self.nrpn_piste(slot, "miroir:songs", 1.0)

    def _clk_toggle_maitre(self):
        """CLOCK ENVOI est le réglage maître : vert = non maître (LECTURE
        verrouillée), rouge = maître (LECTURE et horloge autorisées).
        Repasser non maître arrête la lecture et l'horloge en cours."""
        self._clk_preparer()
        self._clk_maitre = not self._clk_maitre
        sauver_maitre(self._clk_maitre)
        if self._clk_maitre:
            if self.etat.get("playing") and not self._clk_running:
                self._clk_start()
        else:
            if self.etat.get("playing"):
                super().basculer_lecture()
            if self._clk_running or self._clk_erreur:
                self._clk_stop()
        print("MIDI clock : Pi maître = %s" % ("OUI" if self._clk_maitre else "NON"), flush=True)
        self.marquer_module("transport")

    def dessiner_transport(self, surface, z):
        """Écran TRANSPORT d'origine, avec TAP TEMPO et MIDI CLOCK SEND côte à côte."""
        super().dessiner_transport(surface, z)
        self._clk_preparer()
        x0 = BASE.XS[z]
        xc = x0 + BASE.PANEL_W // 2
        # Retire le bouton TAP TEMPO d'origine (centré, 192 px) de la rangée.
        ancien = BASE.pygame.Rect(xc - 96, BASE.TOP + 272, 192, 48)
        self.hit = [h for h in self.hit if h[0] != ancien]
        # Efface l'ancien bouton et redessine la rangée en deux boutons.
        BASE.pygame.draw.rect(surface, BASE.PANEL,
                              (x0 + 22, BASE.TOP + 268, BASE.PANEL_W - 44, 56))
        bw = (BASE.PANEL_W - 56 - 14) // 2
        y = BASE.TOP + 272
        rt = BASE.pygame.Rect(x0 + 28, y, bw, 48)
        rc = BASE.pygame.Rect(x0 + 28 + bw + 14, y, bw, 48)
        self.bouton(surface, rt, "TAP TEMPO", 20, (26, 40, 58), (185, 207, 232),
                    (49, 70, 94), self.tap_tempo, radius=14)
        if self._clk_maitre:
            self.bouton(surface, rc, "CLOCK ENVOI", 20, BASE.RED, (43, 8, 15),
                        None, self._clk_toggle_maitre, radius=14)
        else:
            self.bouton(surface, rc, "CLOCK ENVOI", 20, BASE.GREEN, (9, 21, 18),
                        None, self._clk_toggle_maitre, radius=14)
        # CLOCK ENVOI vert = Pi non maître : le grand bouton LECTURE est verrouillé.
        if not self._clk_maitre:
            pr = BASE.pygame.Rect(x0 + 28, BASE.TOP + 354, BASE.PANEL_W - 56, 132)
            self.hit = [h for h in self.hit if h[0] != pr]
            BASE.pastille(surface, pr, BASE.BTN, BASE.BTN_BORDER, 24)
            BASE.texte(surface, "LECTURE", 46, BASE.MUTED,
                       (pr.centerx, pr.centery - 12), "center", True)
            BASE.texte(surface, "ACTIVER CLOCK ENVOI", 16, BASE.MUTED,
                       (pr.centerx, pr.centery + 36), "center", False)
        # Pied de panneau : état de l'horloge à la place de l'ancienne mention NRPN.
        BASE.pygame.draw.rect(surface, BASE.PANEL,
                              (x0 + 30, BASE.TOP + BASE.PANEL_H - 42, BASE.PANEL_W - 60, 34))
        if self._clk_running:
            etat = "PI = MAÎTRE · ENVOI F8 · %d iPAD(S) · %d BPM" % (
                self._clk_nb_ipads, int(self.etat.get("bpm", 120)))
            couleur = BASE.RED
        elif self._clk_erreur:
            etat = "MIDI CLOCK · " + self._clk_erreur
            couleur = BASE.RED
        elif self._clk_maitre:
            etat = "PI = MAÎTRE · LECTURE POUR ENVOYER"
            couleur = BASE.RED
        else:
            etat = "PI NON MAÎTRE · LECTURE DÉSACTIVÉE"
            couleur = BASE.MUTED
        BASE.texte(surface, etat, 15, couleur,
                   (xc, BASE.TOP + BASE.PANEL_H - 26), "center", True)

    def rendre_zone(self, z):
        if 0 <= z < BASE.NB_SLOTS and self.modules[z] == "calibration" and self.choix_slot != z:
            self.hit = []
            self.curseurs = []
            self.dessiner_calibration(self.ecran, z)
            self.hits[z] = self.hit
            self.curseurs_par_zone[z] = self.curseurs
            self.publier_rect(BASE.pygame.Rect(BASE.XS[z], BASE.TOP, BASE.PANEL_W, BASE.PANEL_H))
            self.sale.discard(z)
            return
        return super().rendre_zone(z)

    def dessiner_choix_module(self, surface, z):
        x0 = BASE.XS[z]
        r = BASE.pygame.Rect(x0, BASE.TOP, BASE.PANEL_W, BASE.PANEL_H)
        BASE.pastille(surface, r, BASE.PANEL, BASE.BORDER, 26)
        BASE.pygame.draw.rect(surface, BASE.AMBER, (x0 + 25, BASE.TOP + 19, 5, 29), border_radius=2)
        BASE.texte(surface, "CHOISIR UN MODULE", 25, BASE.TXT, (x0 + 40, BASE.TOP + 16), "topleft")
        entrees = [
            ("padxy", "PAD XY", "Pad tactile · filtre × réso de la piste", BASE.CYAN),
            ("transport", "TRANSPORT", "Tempo, lecture, métro, rec", BASE.AMBER),
            ("matrice", "MATRICE", "Grille 8 × 8 des 64 pas", (255, 64, 64)),
            ("pistes", "PISTES", "T1 à T8 · mute / solo", BASE.VIOLET),
            ("mixeur", "MIXEUR", "4 iPad · volume, ENVOI BBD, FILTRE, A/B", BASE.GREEN),
            ("calibration", "CALIBRATION", "Tactile · délai, anti-rebond, seuil, lissage, bords", BASE.CYAN),
        ]
        compact = len(entrees) > 5
        y = BASE.TOP + (62 if compact else 76)
        h_item = 66 if compact else 82
        pas_y = 74 if compact else 92
        for ident, libelle, description, accent in entrees:
            rr = BASE.pygame.Rect(x0 + 24, y, BASE.PANEL_W - 48, h_item)
            actif = (self.modules[z] == ident)
            if actif:
                BASE.pastille(surface, rr, BASE.melange(BASE.PANEL, accent, 0.22), accent, 17)
            else:
                BASE.pastille(surface, rr, BASE.BTN, BASE.BTN_BORDER, 17)
            BASE.pygame.draw.rect(surface, accent, (rr.x + 16, rr.y + 13, 5, h_item - 26), border_radius=2)
            BASE.texte(surface, libelle, 25 if compact else 28, BASE.TXT,
                       (rr.x + 34, rr.y + (6 if compact else 9)), "topleft")
            BASE.texte(surface, description, 14 if compact else 15, BASE.MUTED,
                       (rr.x + 34, rr.y + (35 if compact else 47)), "topleft", False)
            if actif:
                BASE.texte(surface, "ACTUEL", 12, accent, (rr.right - 16, rr.centery), "midright", False)
            self.hit.append((rr.copy(), lambda m=ident, z=z: self.choisir_module(z, m)))
            y += pas_y
        annuler = BASE.pygame.Rect(x0 + 150, y + 4, BASE.PANEL_W - 300, 50 if compact else 56)
        self.bouton(surface, annuler, "ANNULER", 21, BASE.BTN, BASE.TXT, BASE.BTN_BORDER,
                    self.fermer_choix, radius=16)

    def _boucle_mpk_notes(self):
        while True:
            msg = self.file_mpk_notes.get()
            try:
                if msg.type == "pitchwheel":
                    self.jouer_axe_mpk("pb", msg.pitch)
                elif msg.type == "control_change":
                    self.jouer_axe_mpk("mw", msg.value)
                elif getattr(msg, "channel", -1) == self.CANAL_PADS_MPK:
                    self.jouer_pad_mpk(msg)
                elif getattr(msg, "channel", -1) == self.CANAL_EFFETS_MPK:
                    self.jouer_pad_effet_mpk(msg)
                else:
                    self.jouer_note_mpk(msg)
            except Exception as e:
                print("MPK jeu :", e, flush=True)

    def jouer_axe_mpk(self, nom, brut):
        """Joystick MPK : en mode effets, le haut/bas règle l'intensité de l'effet
        joué par le pad tenu ; sinon X = pitch bend, Y = molette de la piste.

        Le CC 1 du joystick est le même que celui du potentiomètre K1 : il n'est
        plus envoyé à l'EQ de la piste 1. En attendant la nouvelle IPA (commande
        mpkax), l'ancienne application ignore ces deux commandes.
        """
        self.verifier_cible_mpk()
        if self.mpk_mode_fx and self.mpk_effet_actif is not None:
            if nom == "pb":
                return                         # mode effets : le gauche/droite ne sert pas
            if self.ipad_du_slot(self.ipad_sel) is not None:
                v = max(0.0, min(1.0, int(brut) / 127.0))
                self.nrpn_piste(self.ipad_sel, "pfxx:%d" % self.mpk_effet_actif, v)
            return
        if self.mpk_axe_cible is not None and self.mpk_axe_cible != self.ipad_sel:
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:pb", 0.5)
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:mw", 0.0)
        self.mpk_axe_cible = self.ipad_sel
        if self.ipad_du_slot(self.ipad_sel) is None:
            return
        if nom == "pb":
            v = (int(brut) + 8192) / 16383.0
        else:
            v = int(brut) / 127.0
        v = max(0.0, min(1.0, v))
        self.nrpn_piste(self.ipad_sel, "mpkax:" + nom, v)

    def verifier_cible_mpk(self):
        """Si le sélecteur CLAVIER MPK A/B/C/D change, relâcher les pads tenus
        (pistes et effets) sur l'ancien iPad et repartir sur le nouveau."""
        if self.mpk_pad_slot is not None and self.mpk_pad_slot != self.ipad_sel:
            for track, slot in list(self.mpk_pads_tenus.values()):
                self.nrpn_piste(slot, "trig:%d" % track, 0.0)
            self.mpk_pads_tenus.clear()
            self.mpk_pad_slot = None
        if self.mpk_effet_slot is not None and self.mpk_effet_slot != self.ipad_sel:
            for k, slot in list(self.mpk_effets_tenus.values()):
                self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
            self.mpk_effets_tenus.clear()
            self.mpk_effets_ordre.clear()
            self.mpk_effet_slot = None
            self.mpk_effet_actif = None
            self.mpk_mode_fx = False

    def jouer_pad_mpk(self, msg):
        """Pads MPK (canal 10) : Banque A, notes 44–51 -> pistes 1–8, note de base.
        Le pad déclenche le son de sa piste sur l'iPad choisi (CLAVIER MPK A/B/C/D)."""
        self.verifier_cible_mpk()
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            self.mpk_mode_fx = False
        note = int(msg.note)
        track = self.PADS_PISTES_MPK.get(note)
        if track is None:
            return
        ch = int(getattr(msg, "channel", 0))
        cle = (ch, note)
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            if self.ipad_du_slot(self.ipad_sel) is None:
                return
            if cle in self.mpk_pads_tenus:
                old_track, old_slot = self.mpk_pads_tenus.pop(cle)
                self.nrpn_piste(old_slot, "trig:%d" % old_track, 0.0)
            slot = self.ipad_sel
            self.nrpn_piste(slot, "trig:%d" % track, max(0.01, min(1.0, msg.velocity / 127.0)))
            self.mpk_pads_tenus[cle] = (track, slot)
            self.mpk_pad_slot = slot
        else:
            entree = self.mpk_pads_tenus.pop(cle, None)
            if entree is None:
                return
            track, slot = entree
            self.nrpn_piste(slot, "trig:%d" % track, 0.0)

    def jouer_pad_effet_mpk(self, msg):
        """Pads MPK du Programme 2 (canal 11) : Banque A -> STRAWBERRY 0–7,
        Banque B -> VANILLA 8–15. Le joystick haut/bas règle l'intensité."""
        self.verifier_cible_mpk()
        note = int(msg.note)
        k = self.EFFETS_PADS_MPK.get(note)
        if k is None:
            return
        ch = int(getattr(msg, "channel", 0))
        cle = (ch, note)
        if msg.type == "note_on" and getattr(msg, "velocity", 0) > 0:
            if self.ipad_du_slot(self.ipad_sel) is None:
                return
            if not self.mpk_mode_fx:
                self.nrpn_piste(self.ipad_sel, "mpkax:pb", 0.5)
                self.nrpn_piste(self.ipad_sel, "mpkax:mw", 0.0)
            if cle in self.mpk_effets_tenus:
                old_k, old_slot = self.mpk_effets_tenus.pop(cle)
                self.nrpn_piste(old_slot, "pfx:%d" % old_k, 0.0)
                self.mpk_effets_ordre = [x for x in self.mpk_effets_ordre if x != (old_k, old_slot)]
            slot = self.ipad_sel
            # La page EFFETS suit la banque jouée : A -> STRAWBERRY (0),
            # B -> VANILLA (1), pour que la barre de l'effet soit visible.
            self.nrpn_piste(slot, "pfxpage:%d" % (0 if k < 8 else 1), 1.0)
            if k in (1, 4, 12):
                # PITCH, FILTER et VIBROFLANGE sont bipolaires : neutre = 0,5.
                # Ils repartent du centre à chaque appui, puis le joystick les règle.
                self.nrpn_piste(slot, "pfxx:%d" % k, 0.5)
            self.nrpn_piste(slot, "pfx:%d" % k, 1.0)
            self.mpk_effets_tenus[cle] = (k, slot)
            self.mpk_effets_ordre.append((k, slot))
            self.mpk_effet_actif = k
            self.mpk_effet_slot = slot
            self.mpk_mode_fx = True
        else:
            entree = self.mpk_effets_tenus.pop(cle, None)
            if entree is None:
                return
            k, slot = entree
            self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
            self.mpk_effets_ordre = [x for x in self.mpk_effets_ordre if x != (k, slot)]
            if self.mpk_effets_ordre:
                self.mpk_effet_actif, self.mpk_effet_slot = self.mpk_effets_ordre[-1]
            else:
                self.mpk_effet_actif = k
                self.mpk_effet_slot = slot

    def jouer_note_mpk(self, msg):
        self.verifier_cible_mpk()
        if (msg.type == "note_on" and getattr(msg, "velocity", 0) > 0
                and not self.mpk_effets_tenus):
            self.mpk_mode_fx = False
        return super().jouer_note_mpk(msg)

    def relacher_mpk(self):
        """Le MPK a disparu : relâcher pistes et effets tenus, ne pas laisser
        de note ou d'effet bloqué."""
        for track, slot in list(self.mpk_pads_tenus.values()):
            self.nrpn_piste(slot, "trig:%d" % track, 0.0)
        self.mpk_pads_tenus.clear()
        self.mpk_pad_slot = None
        for k, slot in list(self.mpk_effets_tenus.values()):
            self.nrpn_piste(slot, "pfx:%d" % k, 0.0)
        self.mpk_effets_tenus.clear()
        self.mpk_effets_ordre.clear()
        self.mpk_effet_slot = None
        self.mpk_effet_actif = None
        self.mpk_mode_fx = False
        if self.mpk_axe_cible is not None:
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:pb", 0.5)
            self.nrpn_piste(self.mpk_axe_cible, "mpkax:mw", 0.0)
            self.mpk_axe_cible = None

    def lire_mpk(self):
        """Surveille la présence du MPK pour se reconnecter seul après un débranchement."""
        maintenant = time.monotonic()
        if maintenant - self._mpk_verif > 2.0:
            self._mpk_verif = maintenant
            try:
                import mido
                present = any(n.startswith("MPK Mini Mk II:") for n in mido.get_input_names())
                if not present and self.mpk is not None:
                    self.relacher_mpk()
                    try:
                        self.mpk.close()
                    except Exception:
                        pass
                    self.mpk = None
                    self.mpk_essai = 0.0
                    print("MPK débranché", flush=True)
            except Exception:
                pass
        return super().lire_mpk()

    def ouvrir_sorties_pistes(self):
        if self.sorties_pistes:
            return
        try:
            import mido
            for i in range(BASE.MIX_N):
                try:
                    port = mido.open_output("%s P%d" % (PREFIXE, i + 1), virtual=True)
                    self.sorties_pistes.append(port)
                except Exception as e:
                    print("Sortie Mackie piste %d impossible : %s" % (i + 1, e), flush=True)
            self.midi.sorties = self.sorties_pistes
            if self.sorties_pistes:
                print("Sorties Mackie étendu ouvertes :", len(self.sorties_pistes), flush=True)
        except Exception as e:
            print("Sorties Mackie indisponibles :", e, flush=True)

    def relier_sorties_ipad(self):
        """Copie du routage ALSA de l'ancien, avec le préfixe PUPITRE MC à la place de PUPITRE."""
        if not self.sorties_pistes:
            return set()
        changees = set()
        try:
            cl = self.midi._clients()
            liens_alsa = self._liens_alsa()
            sources = {}
            for cid, c in cl.items():
                if not c["nom"].startswith("RtMidiOut Client"):
                    continue
                for pid, pnom in c["ports"]:
                    for slot in range(BASE.MIX_N):
                        if pnom.strip() == "%s P%d" % (PREFIXE, slot + 1):
                            sources[slot] = (str(cid), str(pid))
            for slot in range(BASE.MIX_N):
                src = sources.get(slot)
                if src is None:
                    continue
                cle_src = "%s:%s" % src
                d = self.ipad_du_slot(slot)
                cible = "%d:%d" % (d["cid"], d["pid"]) if d else None
                actuels = set(liens_alsa.get(cle_src, set()))
                if cible is not None and cible in actuels:
                    for dst in sorted(actuels - {cible}):
                        self._deconnecter(cle_src, dst)
                    self.liens_pistes[slot] = {"src": src, "dst": cible, "nom": d["nom"]}
                    continue
                self.liens_pistes.pop(slot, None)
                for dst in sorted(actuels):
                    self._deconnecter(cle_src, dst)
                if cible is None:
                    if actuels:
                        changees.add(slot)
                    continue
                r = BASE.subprocess.run(["aconnect", cle_src, cible], capture_output=True, text=True, timeout=1.5)
                if r.returncode == 0:
                    self.liens_pistes[slot] = {"src": src, "dst": cible, "nom": d["nom"]}
                    changees.add(slot)
                    print("Sortie MC %s -> %s (%s)" % ("ABCD"[slot], d["nom"], cible), flush=True)
                else:
                    print("Lien MC %s -> %s : %s" % ("ABCD"[slot], d["nom"], (r.stderr or r.stdout).strip()), flush=True)
            self.midi.route_ok = bool(self.liens_pistes)
        except Exception as e:
            print("Connexion des sorties Mackie impossible :", e, flush=True)
            self.midi.route_ok = bool(self.liens_pistes)
        return changees

    @staticmethod
    def _deconnecter(src, dst):
        BASE.subprocess.run(["aconnect", "-d", src, dst], capture_output=True, text=True, timeout=1.5)

    def _cc_piste(self, i, controle, valeur):
        # Plus aucun Control Change brut (donc plus aucun NRPN) : tout passe par le codec Mackie étendu.
        return False

    def nrpn_piste(self, i, nom, valeur01):
        if i < 0 or i >= len(self.sorties_pistes) or self.ipad_du_slot(i) is None:
            return False
        try:
            with self.midi.verrou:
                self.sorties_pistes[i].send(self.midi.mido.Message("sysex", data=list(encoder(nom, valeur01))))
            return True
        except Exception as e:
            print("Envoi Mackie %s vers iPad %s : %s" % (nom, "ABCD"[i], e), flush=True)
            return False

    def cc_fixe_piste(self, i, controle, valeur):
        """La table fixe canal 16 de l'ancien (cut:0..7 = CC 9..16) devient des commandes nommées Mackie."""
        t = int(controle) - 9
        if 0 <= t < 8:
            return self.nrpn_piste(i, "cut:%d" % t, max(0.0, min(1.0, float(valeur) / 127.0)))
        return False


# Injection dans le module original chargé en mémoire : même un simple import du nouveau
# module n'instancie jamais l'ancienne SortieMIDI (aucun port NRPN, aucune route BLE).
BASE.SortieMIDI = SortieMackie
BASE.Pupitre = PupitreMackie


if __name__ == "__main__":
    empreinte = hashlib.sha256(open(ORIGINAL, "rb").read()).hexdigest()
    print("Pupitre Mackie étendu · original intact SHA-256", empreinte, flush=True)
    BASE.main()
