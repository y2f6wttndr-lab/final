#!/usr/bin/env python3
"""Tests hors service du pupitre : affectation A–D, routage, init ciblee, rendu."""
import importlib.util
import os
import sys
import types

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")

PATH = sys.argv[1] if len(sys.argv) > 1 else "/tmp/pupitre_new.py"
spec = importlib.util.spec_from_file_location("pupitre_new", PATH)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)

import pygame
pygame.font.init()


class Sortie:
    def __init__(self):
        self.msgs = []

    def send(self, msg):
        self.msgs.append(msg.copy())


SLOTS = ["iPad", "iPad (2)", "Drumcomputer 2", "azerty’s iPad"]


def devices(avec_drum=True, pid_ipad=4):
    d = [
        {"nom": "azerty’s iPad", "cid": 128, "pid": 3},
        {"nom": "iPad", "cid": 128, "pid": pid_ipad},
        {"nom": "iPad (2)", "cid": 128, "pid": 2},
    ]
    if avec_drum:
        d.append({"nom": "Drumcomputer 2", "cid": 128, "pid": 5})
    return sorted(d, key=lambda x: (x["nom"].lower(), x["cid"], x["pid"]))


def base(avec_drum=True, mix=None):
    p = m.Pupitre.__new__(m.Pupitre)
    p.slots_noms = list(SLOTS)
    p.ipads = devices(avec_drum)
    p.sorties_pistes = [Sortie() for _ in range(4)]
    p.numeros_pistes = {}
    p.prochain_numero_pistes = 1
    p.annonces_pistes = {}
    p.bp_mode = [None] * 4
    p.slots_initialises = set()
    p.slots_hors_ligne_depuis = [None] * 4
    p.slots_a_resynchroniser = set()
    p.mix = mix or m.mix_neuf()
    p.mix_dirty = set()
    p.mix_modifie = False
    p.mix_dernier_changement = 0.0
    p.ipad_sel = 3
    p.mpk_notes = {}
    p.matrix_song = False
    p.song_map = None
    p.song_slot = -1
    p.song_pend = -1
    p.song_demande_t = 0.0
    p.song_a_demander = True
    p.miroir_transport_t = 0.0
    p.etat = {"track": 0, "playing": False}
    p.liens_pistes = {}
    p.modules = list(m.PRESETS["mixeur"])
    p.sale = set()
    p.choix_slot = None
    p.hit = []
    p.curseurs = []
    return p


def nombres(p):
    return [len(s.msgs) for s in p.sorties_pistes]


# 1. La lettre A–D désigne le nom stable, pas le rang dans self.ipads.
p = base()
assert [p.ipad_du_slot(i)["pid"] for i in range(4)] == [4, 2, 5, 3]
assert p.source_ipad_selectionne() == ("azerty’s iPad", 128, 3)

# 2. Un NRPN vers la lettre A part sur la sortie A seulement, même si l'ordre RTP change.
assert p.nrpn_piste(0, "fx:mst.vol", 0.75) is True
assert nombres(p) == [17, 0, 0, 0]
assert p.sorties_pistes[0].msgs[0].channel == 14
p.ipads.reverse()                                  # nouvel ordre alphabetique
p.sorties_pistes = [Sortie() for _ in range(4)]
p.annonces_pistes.clear()
assert p.nrpn_piste(3, "fx:mst.vol", 0.25) is True
assert nombres(p) == [0, 0, 0, 17], nombres(p)

# 3. Lettre hors ligne : aucun envoi, et le retour miroir de cette lettre est refuse.
p = base(avec_drum=False)
assert p.ipad_du_slot(2) is None
assert p.nrpn_piste(2, "x", 1) is False
assert nombres(p) == [0, 0, 0, 0]
p.sources_vues = []
assert p.source_ipad_selectionne(2) is None

# 4. Le MPK vise la lettre choisie (D) et le note-off reste sur la D apres changement de lettre.
from mido import Message
p = base()
p.jouer_note_mpk(Message("note_on", note=60, velocity=100, channel=0, time=0))
assert nombres(p)[3] > 0 and sum(nombres(p)[:3]) == 0
p.ipad_sel = 0
for s in p.sorties_pistes:
    s.msgs.clear()
p.jouer_note_mpk(Message("note_off", note=60, velocity=0, channel=0, time=0))
assert nombres(p)[3] > 0 and sum(nombres(p)[:3]) == 0, nombres(p)

# 4b. Le switch du bas du MIXEUR ne change que la cible du clavier MPK.
p = base()
orig_sauver_etat = m.sauver_etat
m.sauver_etat = lambda e: None
try:
    p.choisir_ipad(1)                               # D -> B
finally:
    m.sauver_etat = orig_sauver_etat
assert p.ipad_sel == 1 and p.etat["ipadsel"] == 1
assert 0 in p.sale and 1 in p.sale                # MATRICE (0) et MIXEUR (1) redessines
p.sorties_pistes = [Sortie() for _ in range(4)]
p.regler_mix(0, "tone", 0.65)                     # le mixeur reste sur ses 4 tranches
assert nombres(p)[0] > 0 and sum(nombres(p)[1:]) == 0, nombres(p)
for s in p.sorties_pistes:
    s.msgs.clear()
p.jouer_note_mpk(Message("note_on", note=64, velocity=90, channel=0, time=0))
assert nombres(p)[1] > 0 and nombres(p)[0] == nombres(p)[2] == nombres(p)[3] == 0, nombres(p)

# 5. Chaque reglage du mixeur vise la tranche stable de la lettre.
p = base(avec_drum=False)
p.regler_mix(1, "tone", 0.70)
assert nombres(p)[1] > 0 and sum(nombres(p)[i] for i in (0, 2, 3)) == 0
p.regler_mix(2, "tone", 0.60)                       # C hors ligne : memorise, pas envoye
assert nombres(p)[2] == 0
p.regler_mix(0, "bp", 0.65)
assert nombres(p)[0] > 0

# 6. Liens ALSA : une seule (de)connexion change a la fois, jamais les autres lettres.
p = base()
clients = {"128": {"nom": "rtpmidid", "ports": []}}
for k in range(4):
    clients[str(132 + k)] = {"nom": "RtMidiOut Client", "ports": [(0, "PUPITRE P%d" % (k + 1))]}
p.midi = types.SimpleNamespace(_clients=lambda: clients)
appels = []


def faux_run(args, **kw):
    appels.append(args)
    return types.SimpleNamespace(returncode=0, stdout="", stderr="")


orig_run = m.subprocess.run
m.subprocess.run = faux_run
try:
    ch = p.relier_sorties_ipad()
    assert ch == {0, 1, 2, 3}, ch
    assert appels == [
        ["aconnect", "132:0", "128:4"],
        ["aconnect", "133:0", "128:2"],
        ["aconnect", "134:0", "128:5"],
        ["aconnect", "135:0", "128:3"],
    ], appels
    # Drumcomputer 2 disparait : seule la sortie C est coupee.
    appels.clear(); p.ipads = devices(False)
    ch = p.relier_sorties_ipad()
    assert ch == {2}, ch
    assert appels == [["aconnect", "-d", "134:0", "128:5"]], appels
    # Il revient : seule la sortie C est reliee ; A, B et D ne bougent pas.
    appels.clear(); p.ipads = devices(True)
    ch = p.relier_sorties_ipad()
    assert ch == {2}, ch
    assert appels == [["aconnect", "134:0", "128:5"]], appels
    # Un tri different ne declenche aucun aconnect.
    appels.clear(); p.ipads.reverse()
    assert p.relier_sorties_ipad() == set()
    assert appels == []
    # L'iPad A revient sur un autre port RTP : seule sa liaison est refaite.
    appels.clear(); p.ipads = devices(True, pid_ipad=7); p.ipads.reverse()
    ch = p.relier_sorties_ipad()
    assert ch == {0}, ch
    assert appels == [["aconnect", "-d", "132:0", "128:4"], ["aconnect", "132:0", "128:7"]], appels
finally:
    m.subprocess.run = orig_run

# 7. Initialisation ciblee : une seule tranche, cache des autres intact.
p = base()
p.annonces_pistes[(0, "fx:mst.vol")] = 123.0
p.annonces_pistes[(3, "fx:mst.vol")] = 123.0
p.envoyer_init_ipads({2})
assert nombres(p)[2] > 0
assert nombres(p)[0] == nombres(p)[1] == nombres(p)[3] == 0, nombres(p)
assert (0, "fx:mst.vol") in p.annonces_pistes and (3, "fx:mst.vol") in p.annonces_pistes
assert (2, "fx:mst.vol") in p.annonces_pistes
print("init ciblee C :", nombres(p)[2], "CC")
p2 = base()
p2.envoyer_init_ipads()
print("init complete :", nombres(p2), "CC")

# 8. Reconnexion : une breve coupure non modifiee ne renvoie pas tout le mixeur.
p = base()
assert p.preparer_reconnexions({0, 1, 2, 3}, 100.0) == {0, 1, 2, 3}
assert p.preparer_reconnexions(set(), 101.0) == set()
p.ipads = devices(False)
assert p.preparer_reconnexions({2}, 102.0) == set()
assert p.slots_hors_ligne_depuis[2] == 102.0
p.ipads = devices(True)
assert p.preparer_reconnexions({2}, 104.0) == set()       # retour en 2 s : pas de rafale
assert p.slots_hors_ligne_depuis[2] is None
p.ipads = devices(False)
p.preparer_reconnexions({2}, 105.0)
p.ipads = devices(True)
assert p.preparer_reconnexions({2}, 114.0) == set()       # 9 s : toujours pas de rafale
p.ipads = devices(False)
p.preparer_reconnexions({2}, 115.0)
p.ipads = devices(True)
assert p.preparer_reconnexions({2}, 146.0) == {2}         # absence > 30 s : resynchronisation

p = base()
p.preparer_reconnexions({0, 1, 2, 3}, 200.0)
p.ipads = devices(False)
p.preparer_reconnexions({2}, 201.0)
p.regler_mix(2, "tone", 0.7)                              # geste pendant la coupure
assert 2 in p.slots_a_resynchroniser and nombres(p)[2] == 0
p.ipads = devices(True)
assert p.preparer_reconnexions({2}, 202.0) == {2}         # le geste sera rejoue a la reconnexion
assert 2 not in p.slots_a_resynchroniser

# 9. Rendu : les 4 noms d'iPad remplacent PISTE 1..4, meme hors ligne.
p = base(avec_drum=False)
p.ipad_sel = 3
surface = pygame.Surface((m.W, m.H))
vus = []
orig_texte = m.texte
def espion(surface_, s, *a, **kw):
    vus.append(str(s))
    return orig_texte(surface_, s, *a, **kw)
m.texte = espion
try:
    p.dessiner_mixeur(surface, 1)
    pygame.image.save(surface, "/tmp/pupitre_rendu_test.png")
finally:
    m.texte = orig_texte
for nom in SLOTS:
    assert nom in vus, (nom, vus)
assert not any("PISTE" in t.upper() for t in vus), vus
assert "C · HORS LIGNE" in vus and "D · EN LIGNE" in vus, vus
assert "CLAVIER MPK → iPAD D : azerty’s iPad" in vus, vus
# Les quatre tranches gardent un contour neutre, meme pour l'iPad selectionne.
cadres = []
orig_pastille = m.pastille
def espion_pastille(surface_, rect, fill, border=None, radius=17):
    cadres.append((rect.copy(), fill, border))
    return orig_pastille(surface_, rect, fill, border, radius)
m.pastille = espion_pastille
try:
    p.etat["track"] = 0
    p.dessiner_mixeur(surface, 1)
finally:
    m.pastille = orig_pastille
for i in range(m.MIX_N):
    rect_tranche = pygame.Rect(
        m.XS[1] + 10 + i * (m.MIX_MICRO_W + m.MIX_MICRO_GAP),
        m.TOP + 56, m.MIX_MICRO_W, m.MIX_MICRO_H)
    bordures = [bord for rect, fond, bord in cadres
                if rect == rect_tranche and fond == m.PANEL2]
    assert bordures == [m.BORDER], (i, bordures)
print("Contours des tranches :", [b for r, f, b in cadres if f == m.PANEL2][:4])
# Le bouton B de la rangée CLAVIER MPK est bien cliquable et ne vise que le clavier.
r_switch = pygame.Rect(m.XS[1] + 14, m.TOP + 56 + m.MIX_MICRO_H + 8, m.PANEL_W - 28, 38)
p.hits = {1: p.hit}
orig_sauver_etat = m.sauver_etat
m.sauver_etat = lambda e: None
try:
    assert p.traiter_tap(r_switch.right - 14 - (4 * 40 + 3 * 6) + 40 + 6 + 20, r_switch.centery)
finally:
    m.sauver_etat = orig_sauver_etat
assert p.ipad_sel == 1
print("Textes du mixeur :", [t for t in vus if any(k in t for k in ("iPad", "iPAD", "LIGNE", "LIBRE"))])
print("TOUS LES TESTS DU PUPITRE PASSENT")
