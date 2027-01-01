#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Profil Mackie étendu TAMBOUR — codec du nouveau pupitre Pi.

Trame SysEx (les octets renvoyés par encoder() vont dans mido.Message('sysex', data=...) ;
mido ajoute F0/F7) :

    7D 54 4D 43 31  <nom ASCII> 3D <valeur 0..16383 en décimal ASCII>

0x7D est l'identifiant SysEx universel non commercial, suivi de la signature ASCII
« TMC1 ». Le nom est la commande TAMBOUR habituelle (p:0:fx.lo, fx:mst.vol, miroir:songs,
mpk:60, sel:3, seqslot:12, playstop, mute:0…). Le nom et la valeur sont réannoncés à
chaque trame : aucun état de numérotation n'est nécessaire et un Pi relancé ne peut
pas écraser le mapping d'un autre appareil.

Ce n'est pas le protocole d'un SMC-Mixer standard : c'est le profil étendu du pupitre
Mackie TAMBOUR (interface/ui-mackie-ext.js le décode dans l'application).
"""

ID_BYTES = (0x7D, 0x54, 0x4D, 0x43, 0x31)   # 0x7D · « TMC1 »
SEPARATEUR = 0x3D                            # « = »


def encoder(nom, valeur01):
    """Commande nommée + valeur normalisée 0..1 -> données SysEx (sans F0/F7)."""
    nom = str(nom)
    if not nom or len(nom) > 96:
        raise ValueError("nom Mackie étendu vide ou trop long")
    for ch in nom:
        if not (0x20 <= ord(ch) <= 0x7C) or ch == "=":
            raise ValueError("caractère interdit dans le nom Mackie étendu : %r" % ch)
    v = int(round(max(0.0, min(1.0, float(valeur01))) * 16383.0))
    return bytes(ID_BYTES) + nom.encode("ascii") + bytes((SEPARATEUR,)) + str(v).encode("ascii")


def decoder(donnees):
    """Données SysEx sans F0/F7 -> (nom, valeur 14 bits), ou None si ce n'est pas notre profil."""
    try:
        b = bytes(donnees)
    except Exception:
        return None
    if len(b) < len(ID_BYTES) + 3 or b[:len(ID_BYTES)] != bytes(ID_BYTES):
        return None
    reste = b[len(ID_BYTES):]
    if SEPARATEUR not in reste or any(x >= 128 for x in reste):
        return None
    nom_b, _, val_b = reste.partition(bytes((SEPARATEUR,)))
    if not nom_b or len(nom_b) > 96:
        return None
    try:
        nom = nom_b.decode("ascii")
        if any(not (0x20 <= ord(ch) <= 0x7C) for ch in nom):
            return None
        if not val_b.isdigit() or len(val_b) > 5:
            return None
        v = int(val_b)
    except Exception:
        return None
    if not 0 <= v <= 16383:
        return None
    return nom, v


if __name__ == "__main__":
    # Auto-essai rapide : python3 plateformes/pupitre-mackie/mackie_ext.py
    for nom, x in (("miroir:songs", 1.0), ("mpk:60", 100 / 127.0), ("fx:mst.vol", 0.8), ("playstop", 0.0)):
        t = encoder(nom, x)
        assert decoder(t) == (nom, int(round(x * 16383.0)))
        assert max(t) < 128
        print(t.hex(), nom, decoder(t)[1])
    print("codec Mackie étendu OK")
