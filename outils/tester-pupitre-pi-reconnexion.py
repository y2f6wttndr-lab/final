#!/usr/bin/env python3
"""Vérifie qu'un redémarrage de rtpmidid est réparé sans redémarrer le pupitre."""
import importlib.util
import os
import subprocess
import sys
import types

os.environ.setdefault("SDL_VIDEODRIVER", "dummy")
os.environ.setdefault("SDL_AUDIODRIVER", "dummy")

PATH = sys.argv[1] if len(sys.argv) > 1 else "/tmp/pupitre_tambour_new.py"
spec = importlib.util.spec_from_file_location("pupitre_new", PATH)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Sortie:
    def __init__(self):
        self.msgs = []

    def send(self, msg):
        self.msgs.append(msg.copy())


def clients(pids=(3, 2, 5, 4)):
    c = {
        128: {"nom": "rtpmidid", "ports": []},
        132: {"nom": "RtMidiOut Client", "ports": [(0, "PUPITRE P1")]},
        133: {"nom": "RtMidiOut Client", "ports": [(0, "PUPITRE P2")]},
        134: {"nom": "RtMidiOut Client", "ports": [(0, "PUPITRE P3")]},
        135: {"nom": "RtMidiOut Client", "ports": [(0, "PUPITRE P4")]},
        137: {"nom": "RtMidiIn Client", "ports": [(0, "RtMidi input")]},
    }
    for k, pid in enumerate(pids):
        c[128]["ports"].append((pid, ("iPad", "iPad (2)", "Drumcomputer 2", "azerty’s iPad")[k]))
    return c


def base():
    p = m.Pupitre.__new__(m.Pupitre)
    p.slots_noms = ["iPad", "iPad (2)", "Drumcomputer 2", "azerty’s iPad"]
    p.sorties_pistes = [Sortie() for _ in range(4)]
    p.liens_pistes = {}
    p.ipads = [
        {"nom": "iPad", "cid": 128, "pid": 3},
        {"nom": "iPad (2)", "cid": 128, "pid": 2},
    ]
    p.ipads_sig = [("iPad", 128, 3), ("iPad (2)", 128, 2)]
    p.ipads_t = 0.0
    p.entrees_ipads = {}
    p.file_ipads = __import__("queue").Queue()
    p.numeros_pistes = {}
    p.prochain_numero_pistes = 1
    p.annonces_pistes = {}
    p.bp_mode = [None] * 4
    p.slots_initialises = {0, 1}
    p.slots_hors_ligne_depuis = [None] * 4
    p.slots_a_resynchroniser = set()
    p.sale = set()
    p.modules = list(m.PRESETS["mixeur"])
    p.choix_slot = None
    p.mix = m.mix_neuf()
    p.midi = types.SimpleNamespace(_clients=lambda: clients())
    p.envoyes = []
    p.envoyer_init_ipads = lambda slots=None: p.envoyes.append(slots)
    p.marquer_module = lambda *noms: None
    p.sauver = lambda: None
    p.reinitialiser_songs = lambda: None
    return p


# 1. Le parseur lit les liens source -> destinations, pas les « Connected From ».
texte = """client 128: 'rtpmidid' [type=user,pid=3924]
    0 'Network Export  '
        Connecting To: 128:0, 128:3, 128:2
        Connected From: 128:0, 128:3, 128:2
    3 'iPad            '
        Connecting To: 128:0
        Connected From: 128:0
client 132: 'RtMidiOut Client' [type=user,pid=578]
    0 'PUPITRE P1      '
client 137: 'RtMidiIn Client' [type=user,pid=578]
    0 'RtMidi input    '
        Connected From: 128:3
"""
orig_run = subprocess.run
m.subprocess.run = lambda *a, **k: types.SimpleNamespace(stdout=texte, returncode=0, stderr="")
try:
    liens = base()._liens_alsa()
finally:
    m.subprocess.run = orig_run
assert liens["128:0"] == {"128:0", "128:3", "128:2"}, liens
assert liens["128:3"] == {"128:0"}, liens
assert liens.get("132:0", set()) == set(), liens
assert "137:0" in liens, liens
assert liens["137:0"] == set(), "Connected From ne doit pas devenir un lien sortant"

print("Parseur ALSA OK")

# 2. rtpmidid redémarre avec les mêmes noms et les mêmes numéros de port.
p = base()
liens = {}
appels = []


def faux_run(args, **kw):
    appels.append(list(args))
    if args == ["aconnect", "-l"]:
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    if len(args) == 4 and args[1] == "-d":
        src, dst = args[2], args[3]
        liens.get(src, set()).discard(dst)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    if len(args) == 3:
        src, dst = args[1], args[2]
        liens.setdefault(src, set()).add(dst)
        return types.SimpleNamespace(returncode=0, stdout="", stderr="")
    raise AssertionError(args)


m.subprocess.run = faux_run
p._liens_alsa = lambda: {k: set(v) for k, v in liens.items()}
try:
    ch = p.relier_sorties_ipad()
    assert ch == {0, 1}, ch
    assert liens == {"132:0": {"128:3"}, "133:0": {"128:2"}}, liens
    assert appels == [
        ["aconnect", "132:0", "128:3"],
        ["aconnect", "133:0", "128:2"],
    ], appels
    appels.clear()
    r2 = p.relier_sorties_ipad()
    assert r2 == set(), (r2, liens, appels, p.liens_pistes)
    assert appels == [], appels
    # Coupure brutale : les ports reviennent identiques mais les liens sont nuls.
    liens.clear()
    appels.clear()
    ch = p.relier_sorties_ipad()
    assert ch == {0, 1}, ch
    assert liens == {"132:0": {"128:3"}, "133:0": {"128:2"}}, liens
    assert appels == [
        ["aconnect", "132:0", "128:3"],
        ["aconnect", "133:0", "128:2"],
    ], appels
    # Une entrée mido n'est plus reliée pendant que la sortie l'est.
    liens.setdefault("128:3", set()).add("137:0")
    cl = clients()
    p.midi = types.SimpleNamespace(_clients=lambda: cl)
    p.file_ipads = __import__("queue").Queue()
    p.id_ouvert = 0
    p.fermes = []
    p.ouverts = []

    class FauxPort:
        def __init__(self, nom):
            self.nom = nom

        def close(self):
            p.fermes.append(self.nom)

    faux_mido = types.SimpleNamespace(
        open_input=lambda nom, callback=None: (p.ouverts.append(nom) or FauxPort(nom)))
    old_mido = sys.modules.get("mido")
    sys.modules["mido"] = faux_mido
    try:
        p.entrees_ipads = {
            ("iPad", 128, 3): FauxPort("ancien 137"),
            ("iPad (2)", 128, 2): FauxPort("ancien 138"),
        }
        p.ouvrir_entrees_ipads()
        # iPad A a 128:3 -> 137:0 encore vivant : conservé. iPad B est rouvert.
        assert p.fermes == ["ancien 138"], p.fermes
        assert p.ouverts == ["rtpmidid:iPad (2) 128:2"], p.ouverts
        assert ("iPad", 128, 3) in p.entrees_ipads
        assert ("iPad (2)", 128, 2) in p.entrees_ipads
        # Les deux flux sont coupés : les deux entrées sont recréées.
        liens.clear()
        p.fermes.clear()
        p.ouverts.clear()
        p.ouvrir_entrees_ipads()
        assert p.fermes == ["ancien 137", "rtpmidid:iPad (2) 128:2"], p.fermes
        assert p.ouverts == ["rtpmidid:iPad 128:3", "rtpmidid:iPad (2) 128:2"], p.ouverts
    finally:
        if old_mido is None:
            sys.modules.pop("mido", None)
        else:
            sys.modules["mido"] = old_mido
finally:
    m.subprocess.run = orig_run

print("Reconnexion rtpmidid (mêmes ports) : OK")
print("TOUS LES TESTS DE RECONNEXION PASSENT")
