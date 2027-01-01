#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""TAMBOUR — message de démarrage sur le Pi : CLASSIQUE ou MACKIE.

Dessine le choix sur /dev/fb0 (1920×720) et lit l'écran tactile. Après le choix
(ou le compte à rebours), mémorise l'interface et démarre le service correspondant
par `systemctl start --no-block`. L'ancien programme et le nouveau restent séparés.
"""
import argparse
import math
import mmap
import os
import select
import subprocess
import sys
import time

import pygame
import numpy as np

W, H = 1920, 720
FBDEV = os.environ.get("TAMBOUR_CHOIX_FB", "/dev/fb0")
CHOIX_PATH = os.environ.get("TAMBOUR_CHOIX_ETAT", "/home/azerty/.tambour_interface_choisie")
DELAI_DEFAUT = float(os.environ.get("TAMBOUR_CHOIX_DELAI", "20"))
SERVICES = {"classique": "tambour-pupitre.service", "mackie": "tambour-pupitre-mackie.service"}
FONT_BOLD = "/usr/share/fonts/truetype/freefont/FreeSansBold.ttf"
FONT_REG = "/usr/share/fonts/truetype/freefont/FreeSans.ttf"

BG = (8, 12, 22)
PANEL = (16, 25, 41)
TXT = (238, 244, 255)
MUTED = (139, 158, 184)
AMBER = (255, 177, 46)
CYAN = (82, 200, 255)
GREEN = (41, 211, 139)
RECT_CLASSIQUE = pygame.Rect(120, 270, 800, 250)
RECT_MACKIE = pygame.Rect(1000, 270, 800, 250)

_FONTS = {}


def _font(size, bold=True):
    key = (int(size), bool(bold))
    if key not in _FONTS:
        _FONTS[key] = pygame.font.Font(FONT_BOLD if bold else FONT_REG, int(size))
    return _FONTS[key]


def _texte(surface, s, size, color, pos, anchor="center", bold=True):
    img = _font(size, bold).render(str(s), True, color)
    r = img.get_rect(**{anchor: pos})
    surface.blit(img, r)
    return r


def _arrondi(surface, rect, fill, border, width=3, radius=26):
    pygame.draw.rect(surface, fill, rect, border_radius=radius)
    pygame.draw.rect(surface, border, rect, width=width, border_radius=radius)


def dessiner(surface, restant, defaut):
    """Rend l'écran de choix. restant = secondes avant choix automatique."""
    surface.fill(BG)
    pygame.draw.rect(surface, (11, 17, 29), (0, 0, W, 86))
    pygame.draw.rect(surface, AMBER, (64, 26, 6, 34), border_radius=2)
    _texte(surface, "TAMBOUR", 42, AMBER, (88, 43), "midleft")
    _texte(surface, "PUPITRE PI · DÉMARRAGE", 26, MUTED, (W - 64, 43), "midright", False)

    _texte(surface, "CHOISISSEZ L’INTERFACE", 58, TXT, (W // 2, 150))
    _texte(surface, "Touchez l’écran pour démarrer le pupitre CLASSIQUE ou MACKIE", 28, MUTED, (W // 2, 213), bold=False)

    _arrondi(surface, RECT_CLASSIQUE, (36, 28, 14), AMBER)
    _texte(surface, "CLASSIQUE", 78, AMBER, (RECT_CLASSIQUE.centerx, RECT_CLASSIQUE.y + 86))
    _texte(surface, "PUPITRE TAMBOUR ACTUEL", 29, (244, 210, 150), (RECT_CLASSIQUE.centerx, RECT_CLASSIQUE.y + 165))
    _texte(surface, "TOUCHER · MPK · SÉQUENCES · MIROIRS", 23, MUTED, (RECT_CLASSIQUE.centerx, RECT_CLASSIQUE.y + 207), bold=False)

    _arrondi(surface, RECT_MACKIE, (11, 30, 48), CYAN)
    _texte(surface, "MACKIE", 78, CYAN, (RECT_MACKIE.centerx, RECT_MACKIE.y + 86))
    _texte(surface, "NOUVEAU PUPITRE · MACKIE ÉTENDU", 29, (167, 225, 255), (RECT_MACKIE.centerx, RECT_MACKIE.y + 165))
    _texte(surface, "NÉCESSITE L’APP TAMBOUR À JOUR SUR LES iPad", 23, MUTED, (RECT_MACKIE.centerx, RECT_MACKIE.y + 207), bold=False)

    _texte(surface, "SANS CHOIX : %s DANS %d s" % (defaut.upper(), max(0, int(restant))), 36, AMBER, (W // 2, 584))
    # barre de temps restant
    largeur = 760
    x0 = (W - largeur) // 2
    f = max(0.0, min(1.0, float(restant) / max(1.0, float(DELAI_DEFAUT))))
    pygame.draw.rect(surface, (31, 50, 73), (x0, 626, largeur, 8), border_radius=4)
    if f > 0:
        pygame.draw.rect(surface, AMBER, (x0, 626, max(8, int(largeur * f)), 8), border_radius=4)
    _texte(surface, "Le choix est mémorisé pour le prochain démarrage.", 23, MUTED, (W // 2, 676), bold=False)


def lire_dernier_choix():
    try:
        with open(CHOIX_PATH, "r", encoding="utf-8") as f:
            c = f.read().strip().lower()
        if c in SERVICES:
            return c
    except Exception:
        pass
    # Le pupitre MACKIE est l'interface par défaut au démarrage.
    return "mackie"


def ecrire_choix(choix):
    try:
        os.makedirs(os.path.dirname(CHOIX_PATH) or ".", exist_ok=True)
        tmp = CHOIX_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(choix + "\n")
        os.replace(tmp, CHOIX_PATH)
    except Exception as e:
        print("Mémorisation du choix impossible :", e, flush=True)


def ecrire_fb(surface):
    """Écrit une image RGB565 dans /dev/fb0 (même format que le pupitre)."""
    rgb = np.frombuffer(pygame.image.tobytes(surface, "RGB"), dtype=np.uint8).reshape(H, W, 3)
    v16 = (((rgb[..., 0].astype(np.uint16) >> 3) << 11)
           | ((rgb[..., 1].astype(np.uint16) >> 2) << 5)
           | (rgb[..., 2].astype(np.uint16) >> 3)).astype("<u2")
    fd = os.open(FBDEV, os.O_RDWR)
    try:
        mm = mmap.mmap(fd, W * H * 2)
        try:
            fb = np.frombuffer(mm, dtype="<u2").reshape(H, W)
            fb[:] = v16
            del fb
            mm.flush()
        finally:
            mm.close()
    finally:
        os.close(fd)


def zone_choix(x, y):
    if RECT_CLASSIQUE.collidepoint(x, y):
        return "classique"
    if RECT_MACKIE.collidepoint(x, y):
        return "mackie"
    return None


class Tactile:
    """Lecture minimale multitouch + pointeur absolu, sans pygame.display."""

    def __init__(self):
        self.mt = None
        self.ptr = None
        self.slot = 0
        self.slots = {}
        self.xmax = 16383
        self.ymax = 9599
        self.pxmax = 16383
        self.pymax = 9599
        self.px = self.py = None
        self.pdown = False

    def ouvrir(self):
        if self.mt is not None or self.ptr is not None:
            return True
        try:
            from evdev import InputDevice, list_devices, ecodes
            for p in list_devices():
                try:
                    d = InputDevice(p)
                    caps = d.capabilities()
                    abs_codes = [c for c, _ in caps.get(ecodes.EV_ABS, [])]
                    if "TouchScreen" in d.name and self.mt is None and ecodes.ABS_MT_POSITION_X in abs_codes:
                        d.grab()
                        self.mt = d
                        self.xmax = d.absinfo(ecodes.ABS_MT_POSITION_X).max or 16383
                        self.ymax = d.absinfo(ecodes.ABS_MT_POSITION_Y).max or 9599
                    elif "TouchScreen" in d.name and self.ptr is None and ecodes.ABS_X in abs_codes and ecodes.ABS_Y in abs_codes:
                        d.grab()
                        self.ptr = d
                        self.pxmax = d.absinfo(ecodes.ABS_X).max or 16383
                        self.pymax = d.absinfo(ecodes.ABS_Y).max or 9599
                    else:
                        d.close()
                except Exception:
                    pass
        except Exception as e:
            print("Tactile du menu indisponible :", e, flush=True)
        return self.mt is not None or self.ptr is not None

    def _coord(self, x, y, xmax, ymax):
        return (max(0, min(W - 1, int(round(x * W / (xmax + 1))))),
                max(0, min(H - 1, int(round(y * H / (ymax + 1))))))

    def lire(self):
        from evdev import ecodes
        if self.mt is not None:
            try:
                events = list(self.mt.read())
            except BlockingIOError:
                events = []
            except OSError:
                self.fermer()
                events = []
            for ev in events:
                if ev.type == ecodes.EV_ABS:
                    if ev.code == ecodes.ABS_MT_SLOT:
                        self.slot = ev.value
                    elif ev.code == ecodes.ABS_MT_TRACKING_ID:
                        if ev.value < 0:
                            self.slots.pop(self.slot, None)
                        else:
                            self.slots.setdefault(self.slot, {})["id"] = ev.value
                    elif ev.code == ecodes.ABS_MT_POSITION_X:
                        self.slots.setdefault(self.slot, {})["x"] = ev.value
                    elif ev.code == ecodes.ABS_MT_POSITION_Y:
                        self.slots.setdefault(self.slot, {})["y"] = ev.value
                elif ev.type == ecodes.EV_SYN and ev.code == ecodes.SYN_REPORT:
                    for d in list(self.slots.values()):
                        if d.get("id", -1) >= 0 and "x" in d and "y" in d:
                            c = zone_choix(*self._coord(d["x"], d["y"], self.xmax, self.ymax))
                            if c:
                                return c
        if self.ptr is not None:
            try:
                events = list(self.ptr.read())
            except BlockingIOError:
                events = []
            except OSError:
                self.fermer()
                events = []
            for ev in events:
                if ev.type == ecodes.EV_ABS:
                    if ev.code == ecodes.ABS_X:
                        self.px = ev.value
                    elif ev.code == ecodes.ABS_Y:
                        self.py = ev.value
                elif ev.type == ecodes.EV_KEY and ev.code in (ecodes.BTN_TOUCH, ecodes.BTN_MOUSE):
                    self.pdown = bool(ev.value)
                elif ev.type == ecodes.EV_SYN and ev.code == ecodes.SYN_REPORT:
                    if self.pdown and self.px is not None and self.py is not None:
                        c = zone_choix(*self._coord(self.px, self.py, self.pxmax, self.pymax))
                        if c:
                            return c
        return None

    def fermer(self):
        for nom in ("mt", "ptr"):
            d = getattr(self, nom, None)
            if d is not None:
                try:
                    d.ungrab()
                    d.close()
                except Exception:
                    pass
                setattr(self, nom, None)

    def fd(self):
        return [d.fd for d in (self.mt, self.ptr) if d is not None]


def main(argv=None):
    parser = argparse.ArgumentParser(description="Choix de l'interface au démarrage du Pi TAMBOUR")
    parser.add_argument("--choix", choices=sorted(SERVICES), help="choix direct sans menu")
    parser.add_argument("--timeout", type=float, default=None, help="secondes avant le choix automatique")
    parser.add_argument("--sans-demarrer", action="store_true", help="ne pas lancer le service choisi (essai)")
    parser.add_argument("--apercu", help="écrit une image PNG du menu et quitte")
    args = parser.parse_args(argv)
    pygame.font.init()
    delai = DELAI_DEFAUT if args.timeout is None else max(0.0, float(args.timeout))
    dernier = lire_dernier_choix()

    if args.apercu:
        surface = pygame.Surface((W, H))
        dessiner(surface, delai, dernier)
        pygame.image.save(surface, args.apercu)
        print("aperçu du menu :", args.apercu, flush=True)
        return 0

    if args.choix:
        choix = args.choix
        print("Choix interface (direct) :", choix, flush=True)
    else:
        surface = pygame.Surface((W, H))
        tactile = Tactile()
        fin = time.monotonic() + delai
        affiche = None
        choix = None
        try:
            while True:
                maintenant = time.monotonic()
                restant = max(0, int(math.ceil(fin - maintenant)))
                if restant != affiche:
                    affiche = restant
                    dessiner(surface, restant, dernier)
                    ecrire_fb(surface)
                if maintenant >= fin:
                    choix = dernier
                    break
                tactile.ouvrir()
                c = tactile.lire()
                if c:
                    choix = c
                    break
                fds = tactile.fd()
                if fds:
                    try:
                        select.select(fds, [], [], min(0.05, max(0.0, fin - time.monotonic())))
                    except Exception:
                        time.sleep(0.05)
                else:
                    time.sleep(0.05)
        finally:
            tactile.fermer()
        print("Interface choisie :", choix, flush=True)

    ecrire_choix(choix)
    if args.sans_demarrer:
        print("Essai : service non démarré :", SERVICES[choix], flush=True)
        return 0
    try:
        subprocess.run(["systemctl", "start", "--no-block", SERVICES[choix]], check=True)
    except Exception as e:
        print("Démarrage impossible de %s : %s" % (SERVICES[choix], e), flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
