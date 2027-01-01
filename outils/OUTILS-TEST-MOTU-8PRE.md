# MOTU 8pre FireWire — branchement et mesure multicanal

Document de préparation pour la suite de la campagne **Synchro & MIDI** (branche
`upgrade/synchro-midi`). Il décrit le branchement du MOTU 8pre FireWire sur le PC de
mesure et l'usage de ses **8 entrées mono** pour remplacer le micro unique.

---

## 1. Pourquoi changer d'interface de mesure

Avec le micro unique actuel (entrée « Microphone (High Definition Audio Device) »,
WASAPI 44,1 kHz), la mesure croise deux horloges et deux chaînes :

- l'horloge du **PC** (`debut_unix`, `time.time()`) et celle du **Pi** (horodatage
  des F8 par tcpdump) : le PC n'est pas synchronisé NTP et dérive de ~30–50 ppm
  (écart mesuré de +0,079 s à +0,144 s en une session) ;
- la **latence d'entrée** du micro : `inputBufferAdcTime` = `currentTime`
  (âge de tampon 0,00 ms mesuré), soit ~25,8 ms de latence d'entrée non retirée.

Avec le 8pre, clic maître et sortie(s) iPad sont enregistrés **sur la même carte,
la même horloge ADC et le même flux** : leur écart relatif ne dépend plus ni de
l'horloge du PC, ni de la latence d'entrée (elle s'annule entre canaux).

---

## 2. Fiche MOTU 8pre FireWire (génération 2006)

- **8 entrées** combo XLR/TRS (micro / ligne / instrument), **8 préamplis micro**.
- Par entrée, sur la façade : **alimentation fantôme 48 V**, **pad −20 dB**,
  **trim** (≈ 40 dB de gain), témoins de niveau.
- Conversion **24 bits**, fréquences **44,1 / 48 / 88,2 / 96 kHz**.
- **FireWire 400** (chaînage possible), **2 sorties principales** TRS, sortie
  casque, **optique ADAT** (8 canaux), **mixeur interne 8 bus** (CueMix).
- Pas d'USB : c'est bien la version **FireWire** (ne pas confondre avec le
  *8pre USB* ultérieur, ni avec le *8pre-es*).

Sources : [dossier de presse MOTU 8pre](https://motu.com/other/press/8pre-pr.pdf),
[MOTU 8pre — inSync Sweetwater](https://www.sweetwater.com/insync/motu-new-firewire-interface/),
[essai Thomann 8pre](https://www.thomann.de/se/prod_pdfreview_17357-fmu187rev_motu.pdf).

---

## 3. Prérequis côté PC

État relevé sur le PC de mesure (2027-01-01) :

- **Windows 10 Pro**, build **19045**.
- **Aucun contrôleur FireWire / IEEE 1394** détecté (`Win32_PnPEntity`).
- Périphériques audio présents : AMD High Definition Audio, High Definition Audio
  Device (pas de MOTU).

À prévoir :

1. **Carte FireWire** PCIe (ou ExpressCard) avec **chipset Texas Instruments**
   (XIO2213 / TSB) de préférence ; les chipsets VIA/Ali sont déconseillés pour
   l'audio FireWire. Câble **FireWire 400 6 broches** (ou 9→6 si le contrôleur
   est 800).
2. **Pilote 1394** : sur Windows 8.1/10, le pilote par défaut peut ne pas
   convenir ; installer le **« 1394 OHCI Compliant Host Controller (Legacy) »**
   (voir la note Microsoft KB 2970191 et les retours d'utilisateurs FireWire).
   Vérifier dans le Gestionnaire de périphériques que le contrôleur est bien un
   **Texas Instruments** et qu'il ne passe pas en veille (désactiver la gestion
   d'alimentation du port).
3. **Pilote MOTU** : page produit
   [8pre — Downloads](https://motu.com/en-us/download/product/191/) :
   - *8pre FireWire Firmware* PC **v1.0.3 (2 juin 2008)** : plateformes listées
     **Windows 10 64/32 bits**, 8.1, 8, 7 ;
   - *MOTU Audio Installer* Windows listé jusqu'à **Windows 8 / 7 / Vista** ;
   - pas de support officiel **Windows 11** ni **Apple Silicon** pour les
     variantes FireWire-only (note MOTU « Apple Silicon » : *FireWire only
     variants are not supported*).
4. **Alimentation secteur** du 8pre, branchement sur un port FireWire dédié
   (éviter les hubs).

> Si le 8pre n'apparaît pas : contrôler d'abord le contrôleur 1394 + pilote
> legacy, puis le câble et l'alimentation, avant de chercher côté MOTU.

---

## 4. Réglages de la carte pour la mesure

- **Fréquence** : 48 000 Hz (le graphe TAMBOUR est à 48 000 Hz ; 44 100 Hz reste
  possible si le reste de la chaîne l'impose).
- **Horloge (Clock Source)** : **Internal**.
- **Entrées ligne/casque** : **pad −20 dB** enclenché au départ, **trim bas**,
  puis ajuster pour viser ≈ −12 dBFS de crête (jamais d'écrêtage, niveau max
  < 0,98). **Phantom 48 V sur OFF** pour des sorties ligne/casque.
- **Mixeur interne / CueMix** : ne pas traiter les entrées (pas de gate, de
  compression ni de renvoi entrée → sortie) ; le direct monitoring ne sert pas à
  la mesure.

---

## 5. Câblage proposé (8 entrées mono)

| Entrée | Signal | Remarque |
|---|---|---|
| 1 | **Clic de référence du maître** | sortie audio du maître (PC/MOTU ou Pi s'il a une sortie audio audible) |
| 2 | **Sortie casque de l'iPad 8** | métronome ou son du Note On |
| 3 | Sortie casque de l'iPad 6 (si présent) | comparaison iPads sur la même horloge |
| 4–8 | autres iPad / appareils / réserve | même carte, même horloge |

Les entrées 3–8 permettent désormais de comparer **plusieurs iPads en
simultané** sans horloge croisée. Pour la mesure d'un seul iPad, l'entrée 1
(clic maître) et l'entrée 2 (iPad) suffisent et donnent l'écart **relatif** exact.

---

## 6. Adaptation des outils de mesure (à faire après branchement)

- Ouvrir le flux `sounddevice` en **8 canaux** (`channels=8`, `samplerate=48000`,
  `device` = MOTU 8pre) et enregistrer les 8 pistes d'un seul tenant.
- Détecter les attaques **par canal** (même seuil, même debounce) et écrire un
  JSON par canal (`debut_unix`, `onsets_s`, `samplerate`, `device`).
- Comparer directement `onset_canal[i] − onset_canal[1]` : la latence de capture
  et l'horloge PC s'annulent. Plus besoin de l'offset PC→Pi ni du biais de
  25,8 ms pour cet écart.
- Calibration : envoyer le même clic sur deux entrées (ou un split) et vérifier
  que l'écart entre canaux est < 1 échantillon.
- Garder la sonde Pi (F8/NOTE horodatés) pour la référence absolue quand le
  maître est le Pi ; le 8pre fournit la référence **relative** fiable.

---

## 7. Checklist au branchement

1. Contrôleur 1394 visible (Texas Instruments), pilote legacy installé.
2. 8pre alimenté, FireWire branché, MOTU reconnu (Gestionnaire de périphériques
   + `sounddevice.query_devices()` : 8 entrées, 48 kHz).
3. Fréquence 48 kHz, horloge Internal, entrées sans phantom, pad/trim réglés.
4. Clic de référence sur l'entrée 1, iPad 8 sur l'entrée 2 ; test de niveau sans
   écrêtage.
5. Première capture 8 canaux : vérifier que chaque canal attendu porte bien son
   signal, mesurer la latence relative entrée 2 − entrée 1.
6. Consigner : interface, fréquence, tampon, version du pilote MOTU, date,
   commit testé.

---

## 8. Sources

- [MOTU 8pre — Downloads (firmware, manuels, historiques d'installeurs)](https://motu.com/en-us/download/product/191/)
- [MOTU 8pre — dossier de presse](https://motu.com/other/press/8pre-pr.pdf)
- [MOTU — Apple Silicon driver instructions (FireWire-only non supporté)](https://motu.com/techsupport/technotes/apple-silicon-motu-audio-inst/view)
- [MOTU — Windows Wave RT support](https://motu.com/en-us/news/windows-wave-rt-support-is-now-shipping/)
- [Microsoft KB 2970191 — FireWire legacy driver (Windows 8.1/10)](https://support.microsoft.com/en-us/help/2970191)
- [Steinberg forums — retour d'expérience pilote 1394 legacy](https://forums.steinberg.net/t/does-anyone-know-of-a-workaround-to-get-firewire-drivers-working-with-windows-10/955132)
- [Sweetwater inSync — MOTU 8pre](https://www.sweetwater.com/insync/motu-new-firewire-interface/)
- [Thomann — essai MOTU 8pre](https://www.thomann.de/se/prod_pdfreview_17357-fmu187rev_motu.pdf)

---

## 9. État après branchement (2027-01-01, ~20:00 locale)

- **FireWire** : `Texas Instruments 1394 OHCI Compliant Host Controller` OK.
- **MOTU** : `MOTU Audio`, `MOTU Audio Wave for 64 bit`, `MOTU Audio MIDI for 64 bit`,
  `MOTU Audio MIDI Extension` OK ; `MOTU Audio Console` et `MOTU SMPTE Console`
  installés ; `MFWAASIO.DRV` présent.
- **PortAudio / sounddevice** : pas d'API ASIO (MME, DirectSound, WASAPI,
  WDM-KS seulement) → pas de périphérique 8 canaux unique.
- **Entrées retenues** : le PC n'expose que **4 entrées mono** (5, 6, 7, 8), en
  2 paires stéréo WASAPI (`Analog 5-6`, `Analog 7-8`) ; les paires 1-2/3-4 ne
  sont plus exposées (elles restent visibles en WDM-KS). C'est voulu : seules
  les entrées utiles sont gardées.
- **Câblage** : **iPad 6 → entrées 5/6**, **iPad 8 → entrées 7/8**.
- **Base de temps** : les flux WASAPI partagent la même base ADC
  (`inputBufferAdcTime` commun, écart mesuré ≈ 30 µs) ; la comparaison entre
  canaux est donc exacte, sans horloge croisée PC/Pi.
- **Fréquence** : 44 100 Hz (48 000 refusé en WASAPI partagé tant que le point de
  terminaison reste à 44,1 kHz). Résolution 22,7 µs, suffisante.
- **Deux iPads en USB** : iPad 8 = `00008020-000971DA1461402E` (iPad11,6,
  iPadOS 26.7.4) ; iPad 6 = `15ea7430b7772febabee5b1d5d7154e22ef608d3` (iPad7,5,
  iPadOS 17.7.11). `ipad-diag.py --udid <serial>` interroge chaque iPad.

### 9.1 Le dossier `doc upgrade code/motusb-cd`

C'est l'archive Internet Archive **« MOTU USB CD » (1999)** : l'ISO
(`MOTUSB_CD.ISO`) est le CD d'installation des interfaces **MIDI USB** de
l'époque (FastLane, Micro Express, Express XT, MIDI Timepiece AV), compatible
Windows 98/ME. **Ce n'est pas le pilote du 8pre** ; le pilote 8pre FireWire est
celui déjà installé (`MOTU Audio Wave for 64 bit`). L'archive contient en plus,
hors ISO, le **manuel du 8pre USB** et les layouts TouchOSC CueMix FX : utiles
pour les réglages, mais ils concernent le **8pre USB**, pas le FireWire.

---

## 10. Outil multicanal et premiers résultats (iPad 6 vs iPad 8)

Outil : [`outils/mesure-multicanal.py`](mesure-multicanal.py) — ouvre les paires
WASAPI actives, détecte les attaques par canal, sauvegarde un WAV 4 canaux
(`--wav`), compare la phase de deux canaux modulo un temps (`--comparer 5,7`,
fenêtre `--fenetre`).

Prise de 30 s (seuil 0,03, `min-gap` 0,3) :

| Canal | Source | Onsets | Intervalle moyen | Jitter | Remarque |
|---|---|---|---|---|---|
| 5/6 | iPad 6 | 60 | 499,94 ms | **135,5 ms** | intervalles 301–758 ms (glitches) |
| 7/8 | iPad 8 | 60 | 500,03 ms | **7,9 ms** | régulier |

- Écart des clics iPad 6 par rapport à la grille iPad 8 (mod 500 ms) :
  **médiane +3,8 ms**, moyenne −36,4 ms, écart-type **74,6 ms** ;
  18 clics sur 60 à plus de 50 ms, **17 sur 60 à plus de 100 ms** (clics
  précoces de 100 à 213 ms).
- Conclusion : l'alignement moyen est bon (~4 ms), mais **l'instabilité vient de
  l'iPad 6** (clics précoces intermittents), pas de la chaîne de mesure.
- Fichiers : `.dsh-tmp-mesures/motu-30s.{json,wav}`,
  analyse `.dsh-tmp-tools/_analyse-motu.py`.

Prochaine étape : refaire la comparaison avec **le même projet et les mêmes
réglages** sur les deux iPads, puis regarder si les glitches de l'iPad 6
persistent (et s'ils disparaissent en allégeant la charge / le rendu).

### 10.1 Latence « système » 1 ms (iPad 6) vs 2 ms (iPad 8)

- **iPad 8** (iPadOS 26, Safari 18.4+) : `AudioContext.outputLatency` = **2,13 ms**
  (`sourceLatence=api`) ; sa valeur native `AVAudioSession.outputLatency`
  (`nativeMs`) est 2,15 ms.
- **iPad 6** (iPadOS 17) : `AudioContext.outputLatency` n'existe pas (ajoutée dans
  Safari 18.4) → repli `AVAudioSession.outputLatency` = **1,11 ms**
  (`sourceLatence=natif`).
- Ce ne sont donc pas les mêmes API : la valeur n'est pas comparable d'un iPad à
  l'autre et ne mesure pas la puissance du SoC. `latenceRetenue` = 4,8 ms
  (iPad 8) vs 3,78 ms (iPad 6), soit ~1 ms d'écart, négligeable devant les
  ~100 ms mesurés.
- Les deux iPads sont désormais à 44 100 Hz matériel / graphe 48 000 Hz.

### 10.2 Seconde prise (réglages identiques)

- iPad 8 : 60 clics, 499,93 ms, jitter **9,03 ms**.
- iPad 6 : 60 clics, 495,86 ms, jitter **133,15 ms** ; motif court/long
  (ex. 338 ms puis 665 ms). Un onset supplémentaire apparaît ~330 ms après
  certains temps, puis le vrai clic (à 500 ms) est sauté par le `min-gap` de
  0,3 s. À départager : son parasite (toucher/UI), motif non muet, ou glitch
  réel de l'app.
- Relevé USB iPad 6 : `ConnectionTerminatedError` (l'app continue de jouer) —
  rebrancher le câble USB pour relire la sonde.

### 10.3 Contenu réel : l'iPad 6 joue un motif en plus du métronome

- Analyse du WAV (`motu-30s-c.wav`, min-gap 0,1 s) : l'iPad 6 émet, en plus des
  clics de métronome à 500 ms, un **motif de 7 frappes par mesure de 2 s**
  (onsets supplémentaires à ~0,545 s, 1,698 s, 1,807 s… qui se répètent toutes
  les 2 s ; niveaux 0,04–0,08, pics 0,117). L'iPad 8 n'émet que le métronome
  (clics à 500 ms, accent toutes les 4 noires).
- Ce n'est donc pas un glitch : les deux iPads n'ont pas le **même contenu**
  (motif/pistes non muets ou morceau différent), même si les écrans de réglages
  sont identiques. La comparaison « métronome seul » exige de muter les
  pistes/le motif sur l'iPad 6 (ou de charger le même morceau avec les mêmes
  pistes muettes).
- Écart métronome ↔ métronome (iPad 8 − iPad 6) sur les clics réguliers à
  500 ms : ≈ **−76 ms** (0,370 s vs 0,446 s) ; à remesurer une fois le contenu
  égalisé.

### 10.4 Prise après remise du mute (métronome seul, 30 s)

- iPad 6 : 60 clics, 499,74 ms, jitter **11,17 ms** ; iPad 8 : 60 clics,
  500,67 ms, jitter **6,28 ms**.
- Écart iPad 6 − iPad 8 : de **+13,6 à +68,5 ms** selon les clics (médiane
  +31 ms en appariant sur le canal 5, mais −54 ms dans l'autre sens : quand
  l'écart varie, l'appariement « onset le plus proche » n'est pas symétrique).
  En clair : **iPad 6 est environ 30 à 50 ms après iPad 8**, avec ~55 ms de
  variation sur 30 s — l'écart n'est pas parfaitement constant.
- **Confirmé** : le jitter de 133 ms venait du motif dont un mute était retiré,
  pas d'un glitch de l'iPad 6. Mute remis, les deux iPads sont stables.
- Fichiers : `.dsh-tmp-mesures/motu-30s-d.{json,wav}`,
  dérive `.dsh-tmp-tools/_drift-motu.py`.

---

## 11. Constat de configuration (2027-01-01, ~20:30) — « tout est identique »

- Les deux iPads ont des réglages **strictement identiques** (rôle, audio,
  synchro, MIDI, développeur ; fréquence matérielle 44 100 Hz, graphe 48 000 Hz,
  tampon 128 éch., décalage MIDI 0), à une seule exception affichée :
  **« SYSTÈME » 1 ms (iPad 6) vs 2 ms (iPad 8)**. Cette différence vient de
  l'API utilisée (§10.1), pas d'un réglage.
- Latences RTP-MIDI négociées (journal `rtpmidid` du Pi) : **3–7 ms** (petites,
  pas la cause de l'écart de 30–50 ms).
- **Anomalie interne à vérifier** : la sonde `beatAudible − beat` donne
  ≈ **−3,5 ms** sur iPad 8 mais **+77 ms sur iPad 6** : l'audible y est annoncé
  en **avance** sur le rendu, physiquement impossible. Cela pointe le calcul de
  correspondance `perf ↔ currentTime` (`off`, minimum glissant) sur l'iPad 6
  (iOS 17), ou un saut de `currentTime` non purgé. Le même mécanisme `off` sert
  à `extPulse` pour la correction de phase MIDI : piste sérieuse pour l'écart
  de 30–50 ms de l'iPad 6.

### 11.1 Check-list des réglages iPadOS (à vérifier sur les deux iPads)

| # | Réglage (menu iPad) | Valeur attendue |
|---|---|---|
| 1 | Réglages › Son › **Réduction des sons forts** | **OFF** (compression en temps réel sur la sortie casque) |
| 2 | Réglages › Son › **Sortie audio** | Casque filaire sur les deux (pas de Bluetooth/AirPlay) |
| 3 | Réglages › Accessibilité › Audio et visuel › **Audio mono** | **OFF** |
| 4 | Réglages › Accessibilité › Audio et visuel › **Adaptations des écouteurs** | **OFF** (EQ/compression/DSP) |
| 5 | Réglages › Accessibilité › Audio et visuel › **VoiceOver** | **OFF** |
| 6 | Réglages › Musique › **Audio spatial** (Dolby Atmos) | OFF / Automatique (pas « Toujours activé ») |
| 7 | Réglages › Musique › **Égaliseur** | **OFF** |
| 8 | Réglages › Musique › **Vérification du volume** | **OFF** |
| 9 | Réglages › Batterie › **Mode économie d'énergie** | **OFF** |
| 10 | Réglages › Général › AirPlay et Handoff › Handoff › **Connecter à Mac** (IDAM USB) | **OFF** (sinon route audio/MIDI USB possible) |
| 11 | Réglages › Général › Arrière-plan › Actualisation en arrière-plan | Identique (l'app doit rester au premier plan) |
| 12 | Réglages › Surface et luminosité › **Verrouillage auto** | **Jamais** pendant les tests (évite suspension/coupure USB) |
| 13 | Réglages › Confidentialité › Microphone › **TAMBOUR BATTERIE** | Permission identique ; module DJ/micro **OFF** |
| 14 | Réglages › Son › Annonce des appels | **OFF** |
| 15 | Réglages › Général › Informations › (modèle / version) | iPad7,5 / 17.7.11 et iPad11,6 / 26.7.4 (connus) |

Côté **app TAMBOUR** (déjà revu, pour mémoire) : RÔLE fullbundle, SYNCHRO
MIDI · ESCLAVE, MIDI CLOCK RÉCEPTION OUI, DÉCALAGE MIDI 0, MIDI RÉSEAU source
Pi unique, PILOTER PAR PERSONNE, MODULE DJ NON, qualité/audio/tampon 128,
DÉVELOPPEUR profil AUTO · variante AUTO.

Contrôle direct de l'anomalie : sur chaque iPad, la sonde `tambour5.dev.synchro`
doit avoir `beatAudible − beat ≈ −(latenceRetenue)`. Sur l'iPad 8 : −3,5 ms
(pour 4,8 ms annoncés) ; sur l'iPad 6 : **+77 ms** (pour 3,78 ms annoncés) → à
creuser.

---

## 12. Outils et sondes ajoutés pour la session suivante (2027-01-01 soir)

- **App · DÉVELOPPEUR** : nouvelle ligne **MAPPING AUDIBLE** (beatAudible−beat,
  `EXT.off`, ancrage, `n`, `p0`, erreur de phase, `SORTIE.off`/mode/fenêtre) avec
  le bouton **RE-CALER** (`TB.transport.resetAudioMapping()`). La sonde
  `tambour5.dev.synchro` est étendue (`ext` : EXT, master, sortie).
- **App · RÉGLAGES › MIDI** : **ON/OFF** et **IN/OUT** (`IN`, `OUT`, `IN+OUT`)
  par appareil ; boutons **COUPER LES APPAREILS** / **TOUT RÉACTIVER** ; les
  appareils « sortie seule » figurent aussi dans la liste. Un appareil OFF ne
  reçoit ni n'émet plus (horloge comprise) ; `IN` filtre ses sorties, `OUT` ses
  entrées. Réglages gardés dans `ST.ctrls`.
- **Outils** :
  - `outils/sonde-synchro-usb.py` — moniteur USB des sonde des deux iPads
    (beatAudible−beat, EXT.off, anc, n, p0, erreur, SORTIE.off/mode, source) ;
    `--seconds`, `--interval`, `--udid`, `--json` (JSON par ligne) ;
  - `outils/mesure-multicanal.py` — 8 entrées MOTU, WAV, comparaison ;
  - `outils/tester-mapping-audio.js` — non-régression `extDiag` /
    `resetAudioMapping` (inscrit dans `outils/tester.js`) ;
  - analyses : `.dsh-tmp-tools/_analyse-motu.py`, `_drift-motu.py`,
    `_wav-onsets.py`.
- **Vérifications** : 48 suites, `assembler --check`, `fichier-unique.py`,
  `verifier.js` OK.
- **Usage recommandé** : lancer `sonde-synchro-usb.py --seconds 60 --json …`
  pendant une lecture Pi maître ; sur l'iPad 6, appuyer sur **RE-CALER** et
  comparer avant/après ; l'écart iPad 6 − iPad 8 doit se réduire.
