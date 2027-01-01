# TAMBOUR BATTERIE

Synthétiseur **8 pistes assignables** pour iPad — interface **TAMBOUR·5**, moteur audio
isolé à briques, compilé en **IPA** par GitHub Actions.

TAMBOUR BATTERIE est une variante de **TAMBOUR·5** (licence **GPL-3.0**) : même interface,
mêmes écrans, mais huit pistes synthé assignables recâblées sur un moteur audio isolé.

## Fonctions

- **8 pistes librement assignables** aux modules : FM, VOIX, 303, BASSLINE, NAPPES,
  ANIMAUX, TTS, échantillons.
- **Moteur audio isolé** (`moteur/engine/`) : worklet AudioWorklet + paquet `moteur-audio`,
  plan de routage complet branché sous l'interface.
- **Mode FACEPLATE PORTRAIT**, écran **DUO** (platine A + matrice 8×8) et contrôles SMC.
- **Module natif iPad** (`plugins/tambour-natif`) : Ableton Link, MIDI réseau CoreMIDI,
  platine USB / timecode, Mixfader, tampon audio, écran allumé, manettes.
- **IPA signée ad hoc** avec l'entitlement multicast (Ableton Link), fabriquée par la CI.

## Structure du dépôt

| Emplacement | Rôle |
|---|---|
| `index.html`, `audiotester.html`, `midi-ios.js` | pages et pont MIDI de l'application web (racine exigée par le build) |
| `interface/`, `moteur/`, `assets/`, `fonts/`, `mod/` | application embarquée dans l'IPA |
| `sources/` | fragments sources assemblés ; le manifeste est `sources/assemblage.json` |
| `outils/` | assembleur, vérificateur et suites de tests |
| `scripts/` | fabrication de l'IPA et serveur local |
| `plugins/` | modules natifs Capacitor (`tambour-natif`, `capacitor-midi-device`) |
| `plateformes/` | programmes compagnons : `pupitre-mackie/` (pupitre Raspberry Pi) et `PontMini/` (passerelle iPad mini) |
| `.github/` | intégration continue |

Voir [LISEZMOI.md](LISEZMOI.md) pour la chaîne d'assemblage et les règles de découpage,
et [CREDITS.md](CREDITS.md) pour les crédits et licences.

## Prérequis

- **Node.js ≥ 22**
- **npm**
- **Python 3** (pour `npm run unique`, le fichier unique requis par certains tests)
- Pour fabriquer l'IPA : macOS + Xcode (la CI utilise `macos-26`).

## Installation

```sh
npm ci
```

## Commandes

| Commande | Rôle |
|---|---|
| `npm run assembler` | écrit les sorties assemblées depuis `sources/` |
| `npm run assembler:verifier` | contrôle l'assemblage sans écrire (code 1 si écart) |
| `npm run verifier` | vérifie que l'application est complète (références, syntaxe, config) |
| `npm test` | lance toutes les suites de tests |
| `npm run tout-verifier` | tous les contrôles avant commit/push (assemblage, app, MIDI natif, tests, style) |
| `npm run lint` | ESLint sur tout le dépôt |
| `npm run ipa` | fabrique l'IPA (`scripts/build-ipa.sh`, sur macOS) |
| `npm run servir` | serveur local sur le port 8080 |
| `npm run unique` | génère le livrable `tambour-batterie.html` (fichier unique) |

## Chaîne d'assemblage

Les sorties suivantes **ne s'éditent pas à la main** : elles sont concaténées depuis
`sources/` par `outils/assembler.js` (voir le manifeste `sources/assemblage.json`).

| Sortie assemblée | Sources |
|---|---|
| `moteur/moteur.js` | `sources/moteur/` |
| `moteur/engine/tambour-audio.js` | `sources/moteur-audio/` |
| `moteur/engine/worklet.js` | `sources/worklet/` |
| `moteur/tb-synth-module.js` | `sources/tb-synth/` |
| `moteur/synthe-worklet.js` | `sources/synthe-worklet/` |
| `moteur/modules/module-echantillons.js` | `sources/modules/module-echantillons/` |
| `interface/ui-pistes.js` | `sources/ui/ui-pistes/` |
| `interface/ui-fredonne.js` | `sources/ui/ui-fredonne/` |

Modifier directement une sortie assemblée fait échouer `--check` : corrigez la source
correspondante puis relancez l'assembleur.

## Intégration continue

- **`assemblage.yml`** — régénère les sorties `moteur/` et `interface/` depuis `sources/`
  à chaque push et commite le résultat.
- **`ipa-complet.yml`** — vérifie les sources (`outils/verifier-tout.js`) puis compile
  l'IPA **FULL BUNDLE** sur `macos-26` : sur push vers `main`, sur tag `v*`, ou à la
  demande. L'IPA est signée **ad hoc** avec l'entitlement multicast.

## Licence

**GPL-3.0-only** — voir [CREDITS.md](CREDITS.md).

> ⚠️ La licence de **LinkKit** (Ableton) doit être vérifiée avant toute diffusion de
> l'IPA ; le binaire est fourni tel quel dans
> `plugins/tambour-natif/vendor/LinkKit.xcframework`.
