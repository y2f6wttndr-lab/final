# Outils de test — Synchro MIDI et stabilité TAMBOUR

Document de référence des outils de mesure utilisés pendant la session de mise au point
**Synchro & MIDI** (branche `upgrade/synchro-midi`). Le montage type est :

- **Raspberry Pi TAMBOUR** : maître de l'horloge RTP-MIDI (processus `horloge_rtp.py`) ;
- **iPad TAMBOUR** : esclave MIDI, transport et métronome pilotés par l'horloge reçue ;
- **PC de mesure** : entrée micro/son branchée sur la sortie casque de l'iPad, et accès USB
  à l'iPad pour lire sa sonde et son journal.

Les deux outils principaux (`sonde-midi-pi.py`, `mesure-envoi-reception.py`) sont dans
`outils/`. Le lecteur USB et l'émetteur AppleMIDI minimal sont dans `.dsh-tmp-tools/`
(fichiers temporaires, non versionnés).

> **Modèle SYNC & MIDI v4 (branche `upgrade/sync-midi-v4`)** : la page RÉGLAGES › SYNC & MIDI
> remplace les anciennes pages SYNCHRO et MIDI. Une entrée d'horloge n'est suivie que si sa case
> SYNC est cochée **et** si elle est choisie comme SOURCE ; après migration d'un ancien esclave
> MIDI, EXT est armé mais la source reste à choisir une fois. Les sorties SYNC sont des cases par
> port (`out.sync`), indépendantes de l'autorité de tempo. Les clés de sonde `mode`, `role`,
> `clockIn`, `clockOut` restent exposées en valeurs dérivées pour les outils ci-dessous.

---

## Vue d'ensemble

| Outil | Emplacement | Rôle | Prérequis | Statut |
|---|---|---|---|---|
| Sonde RTP-MIDI du Pi | `outils/sonde-midi-pi.py` | Capture le trafic Pi ↔ iPad, compte les messages, mesure les F8 et les commandes TMC1 | `tcpdump`, `sudo`, accès SSH au Pi | Versionné, modifications locales en cours |
| Mesure audio PC | `outils/mesure-envoi-reception.py` | Envoi AppleMIDI (PC maître) ou écoute seule ; détection des clics, écart envoi/réception, jitter, dérive, comparaison JSON | `numpy`, `sounddevice`, entrée micro | Versionné, modifications locales en cours |
| Diagnostic iPad par USB | `.dsh-tmp-tools/ipad-diag.py` | Lit la sonde de synchro et le journal de l'app dans le `localStorage` de l'iPad | `pymobiledevice3`, câble USB, app installée | Temporaire, non versionné |
| Émetteur AppleMIDI minimal | `.dsh-tmp-tools/midi-clock.py` | Envoie FA/F8/FC à un iPad (PC maître) pour un test rapide | Python standard, réseau | Temporaire, non versionné |
| Sonde embarquée dans l'app | `interface/ui-dev.js`, `ui-reseau.js`, `surveillance-tactile.js` (clés `tambour5.dev.*`) | Alimente le diagnostic USB (état de synchro, journal, latences) | App à jour, WebView non inspectable | Instrumentation existante, pas un outil séparé |

Ce document couvre l'outillage de mesure ajouté pour la synchro/MIDI. Les scripts
`outils/tester-*` déjà présents dans le dépôt (tests fonctionnels JS/Python du projet)
ne sont pas détaillés ici.

### Repères de la session

| Élément | Valeur |
|---|---|
| Pi TAMBOUR | `192.168.1.45`, alias SSH `tambour-pi` |
| iPad 8 | `ipad8.local` / `192.168.1.93` |
| iPad 6 | `ipad6.local` / `192.168.1.43` |
| Script Pi | `/home/azerty/sonde-midi-pi.py` (copie de `outils/sonde-midi-pi.py`) |
| Bundle iPad | `com.symphonikla.tambourbatterie.6DQNMR4T5T` |
| Entrée micro PC | `Microphone (High Definition Audio Device)`, WASAPI, 44,1 kHz |
| Bibliothèques audio PC | `C:\Users\azerty\AppData\Local\tambour-tools\pylibs` |
| `pymobiledevice3` | `C:\Users\azerty\AppData\Local\pymd3` |

Les adresses et chemins sont ceux de la session ; à adapter sur une autre installation.

---

## 1. Sonde RTP-MIDI du Pi — `outils/sonde-midi-pi.py`

### Rôle

Sonde sur le Pi elle-même. Elle capture le trafic **AppleMIDI/RTP-MIDI** entre le Pi et un
iPad avec `tcpdump`, décode les messages MIDI dans les deux sens, et calcule :

- le nombre de paquets et de messages par sens ;
- les **F8** (horloge MIDI) avec leurs intervalles et leur dispersion ;
- les commandes **SysEx TMC1** par nom (`p:<piste>:fx.flt`, `miroir:songs`, etc.).

Elle ne modifie rien sur le Pi ni sur l'iPad. Le point de mesure est la carte réseau du Pi,
donc **après** `rtpmidid` et la pile Wi-Fi : la gigue mesurée inclut la couche réseau.

### Commande type

```bash
sudo python3 /home/azerty/sonde-midi-pi.py --seconds 30 --summary --bpm 120 --ipad 192.168.1.43 --json /tmp/sonde.json
```

Exemple pour l'iPad 8 : `--ipad 192.168.1.93`. Sans `--ipad`, la sonde utilise
`192.168.1.93`.

### Options

| Option | Rôle |
|---|---|
| `--seconds N` | Durée de capture (défaut 15 s) |
| `--ipad ADRESSE` | Adresse/hôte de l'iPad à surveiller (défaut `192.168.1.93`) |
| `--iface IFACE` | Interface réseau (défaut : celle de la route vers l'iPad) |
| `--all` | Affiche tous les messages (sinon 200 max par sens) |
| `--summary` | N'affiche que le résumé |
| `--bpm N` | Tempo de référence pour l'idéal F8 (défaut 120) |
| `--json FICHIER` | Enregistre le résumé, les compteurs et les instants F8 |

### Sortie et JSON

La sortie contient un résumé des paquets/messages, une section **HORLOGE F8** et une
section **COMMANDES TMC1**. Un JSON est écrit si `--json` est fourni :

```json
{
  "debut_unix": 1798808008.674,
  "fin_unix": 1798808045.154,
  "duree_s": 35,
  "bpm_reference": 120.0,
  "paquets": {"OUT": 1653, "IN": 173},
  "controle": {"OUT": 2, "IN": 33},
  "messages": {"OUT": {"CLOCK": 1630, "SYSEX": 21}, "IN": {"NRPN": 1834}},
  "commandes": {"OUT": {"miroir:songs": 21}, "IN": {}},
  "horloge": {
    "OUT": {
      "n_f8": 1630,
      "n_paquets_f8": 1630,
      "f8_par_paquet": 1.0,
      "paquets_multiples": 0,
      "duree_s": 33.94,
      "bpm": 120.001,
      "ideal_ms": 20.833,
      "n": 1629,
      "mean_ms": 20.833,
      "jitter_ms": 0.346,
      "min_ms": 11.673,
      "max_ms": 30.086,
      "gros_ecarts": [],
      "paquets": [[1798808027.03, 1]]
    }
  }
}
```

### Interprétation

- À 120 BPM, l'intervalle idéal entre deux F8 est `60000 / 120 / 24 = 20,833 ms`
  (24 impulsions par noire).
- `jitter_ms` est l'écart-type des écarts à l'idéal ; `min_ms`/`max_ms` sont les extrêmes.
- Un écart isolé de type `30 ms` suivi d'un `11 ms` peut être **un seul F8 en retard** puis
  recalé : la somme des deux intervalles vaut environ `2 × 20,833 ms`. Cela n'est pas
  forcément une impulsion perdue ; croiser avec la sonde iPad (`clockFollow = clock`) et
  le journal.
- `gros_ecarts` signale les intervalles hors de `[0,5×, 1,5×]` l'idéal (divisé par le
  nombre de F8 du paquet).
- Les commandes `miroir:songs` apparaissent périodiquement pendant la lecture (miroir SONG).
- Pendant un test PAD XY, la présence de `p:<piste>:fx.flt` et `p:<piste>:fx.res` confirme
  que le pad a réellement envoyé des commandes ; leur absence signifie que le pad n'a pas
  été manipulé ou que le module n'était pas affiché.
- La sonde ne voit qu'un iPad ciblé par `--ipad`. Si plusieurs iPads sont connectés au Pi,
  faire une capture par iPad, ou se fier aux compteurs du Pi.

### Limites

- Nécessite `tcpdump` et les droits root.
- Ne décode pas tous les types MIDI au-delà des compteurs et des messages affichables.
- Un port RTP-MIDI **fantôme** peut rester listé par `rtpmidid` après la coupure d'un iPad
  (par exemple `128:2` pour l'iPad 8 hors Wi-Fi) et rester ciblé par `horloge_rtp.py` ;
  cela doit être purgé (redémarrage de `rtpmidid`/du Pi) pour un test mono-iPad propre.
- Le JSON contient les **instants absolus** des paquets F8 (`horloge.*.paquets`), ce qui
  permet de recouper avec la capture audio ou le journal iPad.

---

## 2. Mesure audio PC — `outils/mesure-envoi-reception.py`

### Rôle

Mesure ce qui sort réellement du casque de l'iPad. Deux modes :

1. **`--listen` (écoute seule)** : le PC n'envoie pas d'horloge ; il enregistre l'entrée
   micro et détecte les clics. Mode utilisé quand le **Pi est maître**.
2. **Mode par défaut (PC maître)** : le PC devient maître AppleMIDI, envoie
   `FA`/`F8`/`FC` à l'iPad et mesure le délai entre chaque F8 envoyé et l'attaque audio.

### Entrée audio

L'outil sélectionne automatiquement une **entrée micro** (WASAPI en priorité), et exclut
les entrées de type ligne, loopback, casque, interface ou USB audio. Il peut être forcé
avec `--device` vers une entrée dont le nom contient `micro`/`mic`.

### Options

| Option | Rôle |
|---|---|
| `--listen` | Écoute seule (l'horloge vient du Pi) |
| `--ipad HOTE` | Hôte AppleMIDI en mode PC maître (défaut `ipad8.local`) |
| `--port N` | Port contrôle AppleMIDI (défaut 5004) |
| `--bpm N` | Tempo de référence (défaut 120) |
| `--seconds N` | Durée de capture (défaut 15 s) |
| `--label NOM` | Nom de l'iPad dans les résultats |
| `--scenario NOM` | Nom du scénario (`vide`, `ipad`, `pi`, etc.) |
| `--device NOM_OU_NUM` | Entrée micro imposée |
| `--samplerate N` | Fréquence d'échantillonnage (défaut : appareil) |
| `--threshold N` | Seuil de détection du clic (0..1, défaut 0.02) |
| `--max-level N` | Met à zéro les échantillons plus forts que N (0 = désactivé) |
| `--min-gap S` | Délai minimal entre deux clics (défaut 0,15 s) |
| `--search-ms N` | Fenêtre de recherche du clic après un temps (mode PC maître) |
| `--outlier-ms N` | Seuil de comptage des outliers (défaut 5 ms) |
| `--json FICHIER` | Enregistre le résultat complet |
| `--compare JSON...` | Compare plusieurs résultats et sort |

### Mesures produites

- **Clics audio** (mode écoute et mode maître) : nombre d'intervalles, moyenne, jitter
  (écart-type des écarts à l'idéal), min, max, BPM déduit.
- **Horloge envoyée par le PC** (`clock_send`) : statistiques des F8 émis (mode maître).
- **Décalage envoi → attaque audio** (`offset`) : médiane, moyenne, écart-type, min/max,
  amplitude (mode maître uniquement).
- **Dérive** (`drift`) : pente en ms/min, dérive totale sur la fenêtre, durée.
- **Outliers** : écarts à la médiane supérieurs à `--outlier-ms`.
- **`debut_unix`** : horodatage absolu du premier échantillon capturé, pour recouper avec
  la sonde Pi ou le journal iPad.

### JSON

Champs principaux : `label`, `scenario`, `ipad`, `bpm`, `mode`,
`debut_unix`, `capture_s`, `samplerate`, `clicks`, `clock_send`, `click`, `offset`,
`drift`, `outlier_ms`, `outliers`, `beats`, `onsets_s`.

En mode écoute, `offset`, `drift` et `clock_send` sont vides ; `click` et `onsets_s`
contiennent les mesures des clics. En mode maître, `beats` contient le détail
temps/F8/attaque par temps.

### Exemples

```powershell
# Pi maître : écoute seule, 30 s, métronome seul
python outils/mesure-envoi-reception.py --listen --bpm 120 --seconds 30 `
  --label ipad6 --scenario vide --min-gap 0.4 `
  --threshold 0.05 --max-level 0.95 `
  --json .dsh-tmp-mesures/ipad6-vide-1.json

# Comparer des mesures
python outils/mesure-envoi-reception.py --compare `
  .dsh-tmp-mesures/ipad6-vide-1.json .dsh-tmp-mesures/ipad6-ipad-1.json

# PC maître : décalage absolu envoi → réception
python outils/mesure-envoi-reception.py --ipad ipad8.local --bpm 120 --seconds 15 `
  --label ipad8 --scenario reference --json .dsh-tmp-mesures/ipad8-reference.json
```

### Réglage du seuil (important)

Le détecteur est un détecteur d'amplitude, sans filtre passe-bande :

- Si `--threshold` est **sous le bruit de fond**, le signal continu déclenche le détecteur
  tous les `--min-gap` : on voit alors une fausse période de 300 ms ou 400 ms, qui n'est
  qu'un artefact du debounce.
- Faire d'abord une capture de **2–3 s**, mesurer le plancher de bruit et le niveau des
  clics, puis choisir un seuil au-dessus du bruit et sous les clics.
- `--max-level` met à zéro les échantillons trop forts (utile pour écarter d'autres sons
  que le métronome) ; attention : si les clics du métronome eux-mêmes dépassent ce niveau,
  ils sont tronqués. Vérifier le « niveau max » et le message d'écrêtage.
- Niveaux typiques de la session après réglage : bruit ~0,008, clics autour de 0,05–0,08
  au premier dépassement du seuil ; seuil 0,05, `max-level` 0,95. À vérifier avant chaque
  changement de gain ou de câble.
- Pour la mesure de jitter, garder un **tempo fixe**, le métronome seul, les pistes
  mutées, un clic par temps. Ne pas changer tempo/transport/song pendant la fenêtre.
- Ne pas utiliser un seuil trop bas pour « voir » un signal faible sans contrôler le bruit.

### Entrée audio : limites matérielles du PC de la session

- L'entrée `Microphone (High Definition Audio Device)` expose 2 canaux, mais ils sont
  **identiques** (corrélation 1,000) : c'est un seul micro mono dupliqué.
- L'entrée **Line In** existe côté pilote mais est vue **débranchée** : elle n'apparaît pas
  dans la liste des périphériques et n'est pas utilisable en l'état.
- L'outil n'enregistre qu'une seule entrée à la fois ; pour comparer deux iPads en
  simultané, il faut une carte/interface avec deux entrées indépendantes (ou deux
  instances synchronisées, avec les précautions d'horodatage).
- Le mode `--listen` ne calcule pas le décalage absolu envoi→réception : il faut le mode
  PC maître pour cela.

---

## 3. Lecture USB de l'iPad — `.dsh-tmp-tools/ipad-diag.py`

### Rôle

Le WebView de l'app n'est pas inspectable (build Release), mais l'app expose dans son
`localStorage` une **sonde de synchro** et un **journal**. Cet outil récupère le conteneur
House Arrest par USB avec `pymobiledevice3`, copie `localstorage.sqlite3` dans un dossier
temporaire et relit les clés.

### Usage

```powershell
# Sonde + 15 dernières lignes du journal
python .dsh-tmp-tools/ipad-diag.py

# Sonde seule
python .dsh-tmp-tools/ipad-diag.py --sonde

# 40 dernières lignes du journal
python .dsh-tmp-tools/ipad-diag.py --journal 40

# Journal filtré sur les événements de type « synchro »
python .dsh-tmp-tools/ipad-diag.py --synchro --journal 80

# Contenu brut d'une clé
python .dsh-tmp-tools/ipad-diag.py --key tambour5.dev.synchro
python .dsh-tmp-tools/ipad-diag.py --key tambour5.v1
```

Variables d'environnement : `TAMBOUR_PYMD3`, `TAMBOUR_BID`, `TAMBOUR_TMP`.
Bundle par défaut : `com.symphonikla.tambourbatterie.6DQNMR4T5T`.

### Clés et contenu

| Clé | Contenu |
|---|---|
| `tambour5.dev.synchro` | Sonde instantanée : `mode`, `role`, `clockIn`, `clockOut`, `bpm`, `playing`, latences audio, état MIDI (`actif`, source, `ageMs`, `clockFollow`, `clock`) |
| `tambour5.dev.journal` | Journal de diagnostic : entrées `app`, `retard`, `tactile`, `synchro` |
| `tambour5.audio.profil` | Profil audio/sync détecté : `choix` (auto/ios17/ios18), `variante` effective, `version` native (ex. iPadOS 26.7.4), `modele`, `graphe`, `materiel`, `baseMs`, `sortieMs`, `nativeMs`, `retenueMs`, `sourceLatence`, `bluetooth`, `thermique`, `economieEnergie` |
| `tambour5.v1` | État sauvegardé de l'app (dont `metro`, `syncMode`, `syncRole`, `clockIn`, `clockOut`, `userMute`, etc.) |

Exemple de sonde lue :

```text
SONDE  2027-01-01T13:41:18.889Z
  mode=midi role=slave clockIn=1 clockOut=0 bpm=119.95 playing=True
  audio mode=filtre base=2.67 ms output=1.11 ms native=1.11 ms retenue=3.78 ms
  profil choix=auto variante=ios17 version=iPadOS 17.7.11 modele=...
  midi  actif=True source='...' nom='Réseau Session 1' ageMs=4 clockFollow=57627 clock=57627
```

### Interprétation

- **Verrouillage** : `mode=midi`, `role=slave`, `clockIn=1`, `ageMs` faible,
  `clockFollow` égal à `clock` → l'iPad suit l'horloge. Un `bpm` très proche du BPM maître
  confirme le suivi.
- **Journal** : les entrées `retard` et `tactile` sont des diagnostics du fil audio et de
  l'interface, pas des pertes d'horloge MIDI. Les `trous` sont les réveils tardifs du
  worklet audio (par 10 s) ; `tactile` indique les appuis, mouvements, âge max des
  événements et durée d'image max.
- Une entrée `synchro` peut être absente : l'app ne journalise pas chaque perte de verrou.
  La sonde `clockFollow`/`clock` et `ageMs` restent la référence de l'état de synchro.
- `metro.mode` (dans `tambour5.v1`) : `0` = éteint, `1` = allumé, `2` = seulement pendant
  l'enregistrement. Utile pour vérifier qu'un métronome est réellement actif.
- Les horodatages du journal sont en UTC (`Z` dans la sonde) ; les logs du Pi sont en heure
  locale. Attention au décalage lors des recoupements.
- La lecture USB exige un accès fichier temporaire qui peut être refusé par le bac à sable
  ou demander une élévation ; en cas de refus, ne pas contourner l'accès : demander
  l'autorisation.
- L'outil lit un **instantané** : pour voir l'effet d'une action, relire après la capture.

---

## 4. Émetteur AppleMIDI minimal — `.dsh-tmp-tools/midi-clock.py`

Client AppleMIDI/RTP-MIDI élémentaire, sans dépendance :

- invitation contrôle puis données ;
- `FA` (départ) ;
- `F8` à `24 × BPM / 60` par seconde ;
- `FC` (arrêt) puis bye.

Il sert à injecter rapidement une horloge PC. Pour les mesures complètes (offset
envoi→réception, JSON, comparaison), préférer le mode maître de
`outils/mesure-envoi-reception.py`, qui embarque le même principe et la capture audio.

```powershell
python .dsh-tmp-tools/midi-clock.py --host ipad8.local --bpm 120 --seconds 10
python .dsh-tmp-tools/midi-clock.py --host 192.168.1.93 --bpm 100 --seconds 30 --start-delay 2
```

Options : `--host`, `--port`, `--bpm`, `--seconds`, `--name`, `--no-start`, `--no-stop`,
`--start-delay`.

Limite : boucle d'attente serrée, pas de rapport de jitter, pas de JSON. Temporaire.

---

## 5. Scripts d'appui (non versionnés)

- **`.dsh-tmp-pi-*.sh`** : vérifications d'état, lecture des services, sauvegardes et
  déploiement sur le Pi, inspection de ports ALSA. Exemples : `.dsh-tmp-pi-etat-test.sh`,
  `.dsh-tmp-pi-ipad6.sh`, `.dsh-tmp-pi-check-ui.sh`.
- **`.dsh-tmp-conv-fb.py`** : convertit une copie brute de `/dev/fb0` (RGB565, 1920×720)
  en PNG pour contrôler visuellement ce que le pupitre affiche.

  ```bash
  sudo cp /dev/fb0 /tmp/fb.raw
  sudo chmod 644 /tmp/fb.raw
  python .dsh-tmp-conv-fb.py .dsh-tmp-mesures/fb.raw .dsh-tmp-mesures/fb.png
  ```

- **`.dsh-tmp-mesures/`** : JSON de mesures, sorties texte de la sonde, captures d'écran
  et fichiers temporaires de session. Ce dossier est ignoré par Git.
- **`.dsh-tmp-tools/ipa-build.ps1`** : construction/installation d'un IPA de test, hors
  mesure de synchro.
- Les fichiers `.dsh-tmp-*` sont temporaires et ignorés ; si un outil doit rester (par
  exemple `ipad-diag.py`), le déplacer dans `outils/` et le versionner.

---

## 6. Protocole de test recommandé

### Conditions

- Pi **maître** RTP-MIDI, iPad **esclave MIDI ON**, source réseau connectée.
- Tempo **fixe** (120 BPM en référence), **métronome seul**, pistes mutées, un clic par
  temps.
- Attendre le verrouillage de l'iPad avant de démarrer la fenêtre.
- Ne pas changer tempo, transport ni song pendant la mesure.
- Vérifier le niveau d'entrée, éviter l'écrêtage, garder le bruit de fond sous le seuil.
- Le lancement d'une commande depuis le chat ne donne pas un top précis à l'opérateur :
  annoncer un signal clair (bip PC, horloge visuelle ou heure de départ convenue) avant
  les phases avec actions.

### Phases (ordre validé)

| Phase | Manipulation | Ce qu'on compare |
|---|---|---|
| 1. À vide | Aucune | Référence : clics, F8, jitter, réception iPad |
| 2. iPad | Uniquement l'écran/les contrôles de l'iPad | Effet des actions iPad sur la réception et l'audio |
| 3. Pi | Uniquement le pupitre Pi (écran, boutons, PAD XY) | Effet des actions Pi sur l'horloge et l'audio |

### Déroulé pratique

1. Vérifier l'état Pi : `playing=True`, `horloge_rtp.py` actif, cibles d'horloge.
2. Lancer en parallèle :
   - la sonde Pi (`--seconds 35 --summary --bpm 120 --ipad <IP>`) ;
   - la capture audio PC (`--listen --seconds 30 ...`).
3. Donner le top de départ à l'opérateur et laisser la fenêtre se dérouler.
4. Relire les JSON et, si l'accès USB est autorisé, la sonde/journal iPad.
5. Comparer les phases avec `--compare`.

La sonde SSH démarre parfois plusieurs secondes après la capture audio ; démarrer la
sonde en premier et attendre sa ligne de démarrage si l'on veut une couverture F8 complète.

---

## 7. Limites et pièges connus

- **Une seule entrée utilisable sur le PC** : le micro du PC (2 canaux identiques). La
  Line In est débranchée. Pour deux iPads en simultané, prévoir une carte/interface avec
  deux entrées indépendantes.
- **Détection par amplitude** : un bruit continu au-dessus du seuil déclenche le détecteur
  à chaque `--min-gap` et fabrique une fausse période. Toujours vérifier le niveau sur
  2–3 s avant une capture de 30 s.
- **Écrêtage** : niveau max ≥ 0,98 signalé par l'outil ; baisser le volume d'entrée ou de
  l'iPad, ou ajuster `--max-level` avec précaution.
- **Changements de tempo/stop/song** : les moyennes, le BPM déduit et le jitter global
  perdent leur sens. Segmenter ou refaire un test à tempo fixe.
- **Latence réseau** : la sonde Pi voit les F8 après la pile réseau ; un F8 en retard de
  quelques ms n'est pas nécessairement une instabilité du générateur ALSA. Croiser avec
  la sonde iPad (`clockFollow=clock`, `ageMs`).
- **Ports fantômes** : un iPad déconnecté peut laisser un port RTP-MIDI dans `rtpmidid`
  et dans les cibles d'`horloge_rtp.py` ; purger par redémarrage de `rtpmidid` (ou du Pi)
  pour un test mono-iPad propre.
- **Journal iPad** : les `trous` du fil audio sont présents même à vide ; ce n'est pas une
  perte de synchro MIDI. L'accès USB peut être refusé ; l'outil lit un instantané, pas un
  flux temps réel.
- **Comparaison iPad/iPad** : vérifier que les réglages audio et la latence retenue sont
  identiques ; la sonde iPad peut afficher des modes/latences différents.
- **Outils temporaires** : `.dsh-tmp-tools/` n'est pas versionné ; le contenu de
  `.dsh-tmp-mesures/` est ignoré. Les deux outils `outils/*.py` sont versionnés mais leurs
  ajouts de session peuvent être en attente de commit.

---

## 8. État au moment de la rédaction (2027-01-01, 18:25 heure locale)

- Branche `upgrade/synchro-midi`, **HEAD `e743ae2` poussé sur `origin`** (branche à jour).
- Derniers commits : `e743ae2` (variante par génération d'iOS et profil audio/sync),
  `16d4993` (bloc pupitre Pi), `18b8229` (bloc synchro-midi, outils de mesure),
  `de32c28` (sonde de synchro lisible par USB). Le tag `avant-upgrade` existe.
- **Modifications gardées en local, non commitées (décision explicite)** :
  `outils/sonde-midi-pi.py` (stats F8, commandes TMC1),
  `outils/mesure-envoi-reception.py` (horodatage absolu `debut_unix`),
  `plateformes/pupitre-mackie/pupitre_mackie.py` (PAD XY allégé),
  `outils/OUTILS-TEST-SYNCHRO-MIDI.md` (ce document, non suivi),
  ainsi que le dossier non suivi `doc upgrade code/` (à ne pas committer).
- `.dsh-tmp-tools/ipad-diag.py` et `.dsh-tmp-tools/midi-clock.py` : temporaires, non
  versionnés ; `ipad-diag.py --sonde` affiche désormais `profil choix/variante/version/modele`.
- `tambour-batterie.html` régénéré localement (ignoré par Git).
- Les résultats de mesure sont dans `.dsh-tmp-mesures/` (ignoré).

---

## 9. Mémo des options de réglage

| Réglage | Valeur de départ conseillée |
|---|---|
| BPM de référence | 120 (fixe) |
| Durée d'une phase | 30 s |
| Durée sonde Pi | 35 s (marge) |
| F8 idéal à 120 BPM | 20,833 ms |
| Seuil de clic | Au-dessus du bruit de fond (dans la session : 0,05) |
| `--max-level` | 0,95 dans la session ; 0 pour désactiver |
| `--min-gap` | 0,4 s pour un métronome à 500 ms |
| Niveau max brut | Viser < 0,98 (idéalement 0,05–0,5) |
| Métronome | Seul son audible, pistes mutées |
| Actions | Aucune en phase 1 ; iPad seul en phase 2 ; Pi seul en phase 3 |

---

## 10. Progression de la session (2027-01-01) — pour la reprise

### 10.1 Appareils

| | iPad 6 | iPad 8 |
|---|---|---|
| Modèle | `MRJP2TY/A` | `MYL92FD/A` |
| Puce / RAM | A10 Fusion / 2 Go | A12 / 3 Go |
| iPadOS | **17.7.11** (plafond) | **26.7.4** |
| User-agent OS | `17_7_11` | `18_7` (figé par iOS 26) |
| Graphe / sortie matérielle | 48 000 / 22 050 Hz | 48 000 / 8 000 Hz |
| `outputLatencyMs` | 2,22 (repli natif) | 2,13 (API) |
| `nativeLatencyMs` | 2,22 | 9,38 |
| `latenceRetenueMs` | 4,89 | 4,80 |
| Comportement | lag à fond | marche parfaitement |

Sources : sonde USB `tambour5.dev.synchro`, écran DÉVELOPPEUR. La version de
l'iPad 8 ne se lit pas dans l'user-agent (jeton figé à `18_7`) ; utiliser
`natif.info().systeme`.

### 10.2 Prises et constats importants

- `ipad6-ipad-2.json` (17:57:30 locale = 13:57:30 UTC, 30 s) : 63 clics,
  moyenne 485,93 ms, jitter 110,58 ms, max 1049 ms, niveau max 0,992 (écrêtage).
  Intervalles propres 27/62 : moyenne 499,86 ms, jitter 5,79 ms. Sonde Pi sur
  la fenêtre : F8 jitter 0,117 ms, aucun gros écart. Journal : 21 appuis puis
  46 déclenchements (T4), image max 189 ms (15 lentes), âge max 629 ms.
- `ipad6-ipad-3.json` (18:01:36 locale = 14:01:36 UTC, 30 s) : 58 clics,
  moyenne 522,02 ms, jitter 79,56 ms, max 970 ms, niveau max 0,805 (pas
  d'écrêtage). Intervalles propres 38/57 : moyenne 502,03 ms, jitter 8,01 ms.
  Sonde Pi fenêtre : F8 jitter 0,829 ms + paire 39,18/2,45 ms à 14:02:04.891
  UTC (un F8 en retard puis rattrapé). Journal : 17/26/34 appuis par fenêtre,
  0 déclenchement sauf 7 T4, image max 856 ms (2 lentes), âge max 445 ms,
  écart audio max 36 ms.
- Après la prise 2 : interruption audio à 13:58:37 UTC (`suspended`,
  `interrupted`), reprise à 22 050 Hz, `outputLatencyMs` 1,11 → 2,22,
  `latenceRetenueMs` 3,78 → 4,89 ; `écart max` 989,3 ms (13:58:44) puis
  406,5 ms (13:59:14).
- MIDI : les deux prises restent verrouillées (`clockFollow = clock`,
  bpm ≈ 119,95) ; pas de perte de synchro. La détection des clics est polluée
  par la manipulation (boucle de debounce ~400 ms, sons T4/UI) ; l'outil
  n'enregistre pas le brut, donc les grands écarts ne sont pas attribuables
  avec certitude à une dérive de l'horloge.
- Variante implémentée et poussée : `e743ae2` — détail dans
  `doc upgrade code/PLAN-INTEGRATION-REVISE.md` §9.
- Vérifications : 47 suites de tests, `assembler --check`, `fichier-unique.py`,
  `verifier.js`, ESLint sur les fichiers modifiés. En local,
  `verifier-tout.js` échoue seulement sur ESLint qui scanne `.dsh-tmp-*` ;
  avec `--ignore-pattern '.dsh-tmp-*'`, 0 erreur (14 avertissements dans
  `doc upgrade code/`, non suivi).

### 10.3 Prochaines actions

1. Construire l'IPA depuis `e743ae2` (Actions → IPA — TAMBOUR BATTERIE
   COMPLÈTE · FULL BUNDLE → `workflow_dispatch` sur `upgrade/synchro-midi`) et
   vérifier sur les deux iPads : écran DÉVELOPPEUR › PROFIL AUDIO/SYNC, clé
   `tambour5.audio.profil` (`choix=auto`, `variante=ios17` sur l'iPad 6,
   `ios18` sur l'iPad 8), `audioTiming().profil` et mode (`filtre` attendu
   sur l'iPad 6).
2. Trancher le « lag » de l'iPad 6 : son audible (clics en retard / à-coups)
   ou interface (toucher) ; comparer à projet et sortie identiques. Le journal
   montre les deux types d'à-coup ; la latence affichée n'explique pas un lag
   audible.
3. Reprendre le plan : §3.2 (offset absolu, deux pistes) puis §4 (référence
   de performance : TESTS 30 s, 30 s en touchant, montée en charge), avant
   toute correction de la latence MIDI.
4. Ne pas committer les modifications locales listées au §8 sans nouvelle
   décision ; `doc upgrade code/` reste hors dépôt.

### 10.4 Repères de commandes

```powershell
cd "C:\Users\azerty\Downloads\demasquage\TAMBOUR-BATTERIE\final"
node outils/assembler.js
node outils/assembler.js --check
python outils/fichier-unique.py
node outils/verifier.js
node outils/tester.js
node outils/verifier-tout.js
python .dsh-tmp-tools/ipad-diag.py --sonde
python .dsh-tmp-tools/ipad-diag.py --key tambour5.audio.profil
```

Après un push touchant `sources/` : attendre `Assemblage moteur` puis
`git pull --rebase` avant de continuer.
