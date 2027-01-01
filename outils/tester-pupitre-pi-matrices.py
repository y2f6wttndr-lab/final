#!/usr/bin/env python3
"""Contrôle hors service : MATRICE duplicable, sélection A-D et mode SONG par tiers."""
import importlib.util
import json
import os
import sys
import tempfile

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")

PATH = sys.argv[1] if len(sys.argv) > 1 else "/tmp/pupitre_matrices.py"
spec = importlib.util.spec_from_file_location("pupitre_new", PATH)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
import pygame
pygame.font.init()


def base(avec_c=True):
    p = m.Pupitre.__new__(m.Pupitre)
    p.slots_noms = ["iPad", "iPad (2)", "Drumcomputer 2", "azerty’s iPad"]
    p.ipads = [
        {"nom": "iPad", "cid": 128, "pid": 3, "hote": "ipad8.local"},
        {"nom": "iPad (2)", "cid": 128, "pid": 2, "hote": "Ipad6.local"},
    ]
    if avec_c:
        p.ipads.append({"nom": "Drumcomputer 2", "cid": 128, "pid": 5})
        p.ipads.append({"nom": "azerty’s iPad", "cid": 128, "pid": 4})
    p.ipad_sel = 0                 # cible du clavier MPK, distincte des sélections MATRICE
    p.sorties_pistes = [object() for _ in range(4)]
    p.modules = ["matrice", "mixeur", "matrice"]
    p.choix_slot = None
    p.sale = set()
    p.hit = []
    p.hits = {i: [] for i in range(10)}
    p.curseurs = []
    p.curseurs_par_zone = {i: [] for i in range(10)}
    p.etat = {
        "track": 0, "playing": False, "bpm": 120,
        "cases": [[0] * 64 for _ in range(8)],
        "mute": [False] * 8, "solo": [False] * 8,
    }
    p.matrice_ipads = [0, 2, 1]      # gauche A, centre C (prêt), droite B
    p.matrice_modes = ["song", "song", "song"]
    p.song_data = [m.song_neuf() for _ in range(4)]
    p.miroir_transport_t = 0.0
    p.miroir_transport_vu = False
    p.dernier_pas = None
    p.play_start = 0.0
    p.sauvers = 0
    p.sauver = lambda: setattr(p, "sauvers", p.sauvers + 1)
    return p


def envoyer_carte(p, slot, indices):
    """Comme dumpSongs() : six morceaux de 12 bits, valeur (bits + 1) / 16384."""
    bits = [0] * 6
    for k in indices:
        bits[k // 12] |= 1 << (k % 12)
    src = p.source_ipad_selectionne(slot)
    for c in range(6):
        p.controle_miroir_recu(src, "songmap:%d" % c, (bits[c] + 1) / 16384.0)
    return src


# 1. Les modules miroir1/miroir2 et l'onglet SONGS ont disparu.
assert "miroir1" not in m.MODULES_DISPO and "miroir2" not in m.MODULES_DISPO
assert "matrice" in m.MODULES_DISPO
assert "matrices" not in m.PRESETS
assert m.MODES_MATRICE == ("motif", "song")
assert m.etat_neuf()["matrice_modes"] == ["song", "song", "song"]
assert m.nom_ipad_lisible("ipad8.local") == "ipad 8"
assert m.nom_ipad_lisible("Ipad6.local") == "ipad 6"
print("Modules d'origine et modes par tiers OK")

# 2. Migration de l'ancienne disposition enregistrée.
orig_layout = m.LAYOUT_PATH
with tempfile.TemporaryDirectory() as td:
    m.LAYOUT_PATH = os.path.join(td, "disposition.json")
    with open(m.LAYOUT_PATH, "w") as f:
        json.dump(["miroir1", "mixeur", "miroir2"], f)
    assert m.charger_modules() == ["matrice", "mixeur", "matrice"]
    with open(m.LAYOUT_PATH, "w") as f:
        json.dump(["matrice", "matrice", "matrice"], f)
    assert m.charger_modules() == ["matrice", "matrice", "matrice"]
m.LAYOUT_PATH = orig_layout
print("Migration de disposition OK")

# 3. Demandes SONG : une par iPad affiché par une MATRICE en mode SONG.
p = base()
appels = []
p.nrpn_piste = lambda i, nom, v: appels.append((i, nom, round(v, 3))) or True
assert p.slots_song_visibles() == {0, 1}      # tiers gauche A + tiers droit B
p.demander_songs()
assert appels == [(0, "miroir:songs", 1.0), (1, "miroir:songs", 1.0)], appels
appels.clear()
p.demander_songs()
assert appels == [], appels
p.song_data[0]["a_demander"] = True
p.demander_songs()
assert appels == [(0, "miroir:songs", 1.0)], appels
appels.clear()
# 3 MATRICE = 3 iPad, chacune sa sélection; une demande par slot distinct.
p.modules = ["matrice", "matrice", "matrice"]
p.matrice_ipads = [0, 1, 2]
for d in p.song_data:
    d["a_demander"] = True
appels.clear()
p.demander_songs()
assert appels == [(0, "miroir:songs", 1.0), (1, "miroir:songs", 1.0),
                  (2, "miroir:songs", 1.0)], appels
appels.clear()
# le tiers gauche passe en MOTIF : seuls B et C restent demandés
p.matrice_modes[0] = "motif"
p.song_data = [m.song_neuf() for _ in range(4)]
p.matrice_modes[0] = "motif"
appels.clear()
# reset les "a_demander" des seuls slots visibles (B/C)
p.demander_songs()
assert appels == [(1, "miroir:songs", 1.0), (2, "miroir:songs", 1.0)], appels
print("Demandes SONG des instances MATRICE OK")

# 4. Chaque MATRICE a sa sélection : changer le tiers droit ne touche pas le gauche.
p = base()
appels = []
p.nrpn_piste = lambda i, nom, v: appels.append((i, nom, round(v, 3))) or True
p.demander_songs()                           # première demande normale des slots visibles
appels.clear()
assert p.matrice_ipads == [0, 2, 1]
assert p.ipad_sel == 0
p.choisir_ipad_matrice(2, 2)                 # droite -> iPad C
assert p.matrice_ipads == [0, 2, 2], p.matrice_ipads
assert p.etat["matrice_ipads"] == [0, 2, 2]
assert p.ipad_sel == 0, "le clavier MPK ne doit pas suivre les A-D de la MATRICE"
assert p.matrice_modes == ["song", "song", "song"]
assert appels == [(2, "miroir:songs", 1.0)], appels    # demande pour le nouveau C
assert p.sauvers >= 1
appels.clear()
p.choisir_ipad_matrice(0, 3)                 # gauche -> iPad D
assert p.matrice_ipads == [3, 2, 2]
assert p.ipad_sel == 0
assert appels == [(3, "miroir:songs", 1.0)], appels
print("Sélection A-D indépendante par MATRICE OK")

# 5. Le bouton SONG est propre à chaque tiers; on peut basculer chaque mode séparément.
p = base()
appels = []
p.nrpn_piste = lambda i, nom, v: appels.append((i, nom, round(v, 3))) or True
p.matrice_modes = ["song", "song", "song"]
p.demander_songs()
appels.clear()
p.basculer_mode_matrice(0)                    # gauche -> motif
assert p.matrice_modes == ["motif", "song", "song"]
assert p.etat["matrice_modes"] == ["motif", "song", "song"]
assert p.slots_song_visibles() == {1}         # seule la droite B demande ses songs
p.basculer_mode_matrice(0)                    # retour SONG sur le gauche uniquement
assert p.matrice_modes == ["song", "song", "song"]
assert appels == [(0, "miroir:songs", 1.0)], appels
appels.clear()
p.basculer_mode_matrice(2, "motif")
assert p.matrice_modes == ["song", "song", "motif"]
assert p.slots_song_visibles() == {0}
p.basculer_mode_matrice(2, "inconnu")
assert p.matrice_modes == ["song", "song", "motif"]
print("Bouton SONG indépendant par MATRICE OK")

# 6. Cartes SONG séparées par iPad + appui = charger sur le bon iPad.
p = base()
envoyer_carte(p, 0, [0, 5, 63])
envoyer_carte(p, 1, [1, 20, 21])
envoyer_carte(p, 2, [2, 33])
assert [i for i, v in enumerate(p.song_data[0]["map"]) if v] == [0, 5, 63]
assert [i for i, v in enumerate(p.song_data[1]["map"]) if v] == [1, 20, 21]
assert [i for i, v in enumerate(p.song_data[2]["map"]) if v] == [2, 33]
assert p.song_data[3]["map"] is None
src_b = p.source_ipad_selectionne(1)
p.controle_miroir_recu(src_b, "songcur", 12 / 64.0)
p.controle_miroir_recu(src_b, "songpend", 15 / 64.0)
assert p.song_data[1]["cur"] == 11 and p.song_data[1]["pend"] == 14
assert p.song_data[0]["cur"] == -1
p.controle_miroir_recu(src_b, "songcur", 15 / 64.0)
assert p.song_data[1]["cur"] == 14 and p.song_data[1]["pend"] == -1
appels = []
p.nrpn_piste = lambda i, nom, v: appels.append((i, nom, round(v, 3))) or True
p.charger_song(33, 2)
assert appels == [(2, "seqslot:33", 1.0)], appels
assert p.song_data[2]["pend"] == 33
appels.clear()
p.charger_song(33, 1); p.charger_song(99, 2); p.charger_song(5)
assert appels == [(0, "seqslot:5", 1.0)], appels
# le transport reste celui de l'iPad choisi au clavier (A), pas de B/C
appels.clear(); p.controle_miroir_recu(src_b, "etat:lecture", 1.0)
assert p.etat["playing"] is False
p.controle_miroir_recu(p.source_ipad_selectionne(0), "etat:lecture", 1.0)
assert p.etat["playing"] is True
print("Cartes SONG et chargement par iPad OK")

# 7. Rendu : 3 MATRICE côte à côte, chacune sa sélection A/B/C et son bouton SONG.
p = base()
p.modules = ["matrice", "matrice", "matrice"]
p.matrice_ipads = [0, 1, 2]
p.matrice_modes = ["song", "song", "song"]
envoyer_carte(p, 0, [0, 5, 63])
envoyer_carte(p, 1, [1, 20, 21])
envoyer_carte(p, 2, [2, 33, 34])
p.song_data[0]["cur"] = 5
p.song_data[1]["cur"] = 20
p.song_data[2]["pend"] = 33
surface = pygame.Surface((m.W, m.H))
surface.fill(m.BG)
vus = []
orig_texte = m.texte


def espion(surface_, s, *a, **kw):
    vus.append(str(s))
    return orig_texte(surface_, s, *a, **kw)


m.texte = espion
try:
    for z in range(3):
        p.hit = []
        p.dessiner_matrice(surface, z)
        # 4 boutons A-D + bouton SONG + bouton MODULE + 3 cases pleines
        assert len(p.hit) == 9, (z, len(p.hit))
    assert vus.count("MATRICE") == 3, vus.count("MATRICE")
    assert vus.count("SONG") == 3, vus.count("SONG")
    for t in ("SONG · iPAD A : ipad 8 · 3/64 · APPUI = CHARGER",
              "SONG · iPAD B : ipad 6 · 3/64 · APPUI = CHARGER",
              "SONG · iPAD C : Drumcomputer 2 · 3/64 · APPUI = CHARGER"):
        assert t in vus, (t, [v for v in vus if "SONG ·" in v])
finally:
    m.texte = orig_texte
pygame.image.save(surface, "/tmp/pupitre_trois_matrices_song.png")
print("Rendu des 3 MATRICE SONG (A/B/C) OK")

# 8. Le mode MOTIF existe toujours pour une instance, indépendamment des autres.
p = base()
p.modules = ["matrice", "matrice", "matrice"]
p.matrice_ipads = [0, 1, 2]
p.matrice_modes = ["motif", "song", "song"]
p.song_data[1]["map"] = [False] * 64
p.song_data[2]["map"] = [False] * 64
vus.clear()
m.texte = espion
try:
    p.dessiner_matrice(surface, 0)
    assert any("T1 · MOTIF · iPAD A : ipad 8 · APPUI" in t for t in vus), vus[-4:]
    assert "SONG" in vus
    p.dessiner_matrice(surface, 1)
    assert any(t.startswith("SONG · iPAD B") for t in vus)
finally:
    m.texte = orig_texte
print("Mode MOTIF conservé par instance OK")

# 9. Le choix de module liste exactement les 5 modules d'origine.
p = base()
p.modules = ["matrice", "mixeur", "matrice"]
vus.clear()
m.texte = espion
try:
    p.dessiner_choix_module(surface, 0)
finally:
    m.texte = orig_texte
assert len(p.hit) == 6, len(p.hit)  # 5 modules + ANNULER
libelles = [t for t in vus if t in ("PAD XY", "TRANSPORT", "MATRICE", "PISTES", "MIXEUR")]
assert libelles, "les libellés des modules doivent être dessinés"
assert not any("SONG iPAD" in t or "miroir" in t.lower() for t in vus)
print("Choix des modules d'origine OK")

# 10. Pads MPK (banques A et B) : aucun mapping actif, aucun envoi, aucune note jouee.
from mido import Message
p = base()
p.mpk_notes = {}
appels = []
p.nrpn_piste = lambda i, nom, v: appels.append((i, nom, round(v, 3))) or True
assert m.MPK_PADS_BANQUE_A == tuple(range(44, 52))
assert m.MPK_PADS_BANQUE_B == tuple(range(32, 40))
for k in range(8):
    p.jouer_note_mpk(Message("note_on", note=44 + k, velocity=100, channel=0, time=0))
    p.jouer_note_mpk(Message("note_on", note=32 + k, velocity=100, channel=0, time=0))
assert appels == [], "les pads ne doivent plus rien envoyer (plus de selection de piste)"
assert p.mpk_notes == {}, "les pads ne doivent pas etre mémorisés comme notes tenues"
appels.clear()
for k in range(8):
    p.jouer_note_mpk(Message("note_off", note=44 + k, velocity=0, channel=0, time=0))
    p.jouer_note_mpk(Message("note_off", note=32 + k, velocity=0, channel=0, time=0))
assert appels == [], "les note-off des pads ne doivent rien envoyer"
# Un vrai clavier (note 60) joue toujours normalement.
p.jouer_note_mpk(Message("note_on", note=60, velocity=100, channel=0, time=0))
assert appels == [(0, "mpk:60", 0.787)], appels
appels.clear()
p.jouer_note_mpk(Message("note_off", note=60, velocity=0, channel=0, time=0))
assert appels == [(0, "mpk:60", 0.0)], appels
p.ipad_sel = 1
appels.clear()
p.jouer_note_mpk(Message("note_on", note=51, velocity=90, channel=0, time=0))
assert appels == [], appels
print("Pads MPK A et B -> notes reservees, aucun mapping actif OK")

print("TOUS LES TESTS DES MATRICES MULTIPLES PASSENT")
