# Correctif TAMBOUR — paquets CoreMIDI

Ce dossier est la copie locale du paquet npm
`@eugabrielsilva/capacitor-midi-device` **8.0.1**, et non une nouvelle version
publiée du module amont.

- Paquet amont : https://registry.npmjs.org/@eugabrielsilva/capacitor-midi-device/-/capacitor-midi-device-8.0.1.tgz
- SHA-1 du paquet npm vérifié avant extraction : `2a221fc533ab3a95c74fbe21cf26b8a8762c68b7`
- Commit amont correspondant : `fa9fb1195e6ed65241af8401b5dd6b3066c85699`
- Licence : MIT, conservée dans `LICENSE`.
- Marqueur dans `package.json` : `tambourCorrectif: "paquets-midi-2"`.

## Modification

`ios/Plugin/CapacitorMIDIDevicePlugin.swift` utilise désormais
`ios/Plugin/MIDIPacketListReader.swift` pour traiter `MIDIPacketList`.
Le plugin lit la liste avec `readTimed` afin de conserver l'horodatage CoreMIDI
de chaque paquet ; `read` reste disponible et renvoie les mêmes octets. Le
contrôle de construction exige `readTimed`, car la synchro MIDI dépend de ces
horodatages d'origine.

La version 8.0.1 copiait le premier paquet dans une variable locale, puis
appelait `MIDIPacketNext` sur cette copie : les paquets suivants d'une même
liste étaient lus hors de la mémoire d'origine. La lecture des données était
de plus limitée au tuple fixe de 256 octets.

Le lecteur local :

- part du pointeur de la liste CoreMIDI d'origine ;
- avance avec `MIDIPacketNext` sur le paquet réellement placé dans cette liste ;
- lit `packet.length` octets à l'adresse réelle des données, y compris pour un
  SysEx de plus de 256 octets ;
- conserve l'horodatage d'origine de chaque paquet avec `readTimed` (et `read`
  renvoie les mêmes octets via ce même parcours).

Le plugin iOS local étend aussi la gestion des entrées et des sorties :

- toutes les sources connectées restent actives, et chaque paquet porte
  l'identifiant de sa source ;
- les catalogues d'entrées et de sorties sont séparés et identifiables de façon
  stable (`listMIDIPorts`, `sourceId`, `destinationId`), avec repli sur
  `deviceNumber` ;
- si deux endpoints annoncent le même `uniqueID` (deux SMC-Mixer identiques), le
  second reçoit le suffixe `#2` : les deux appareils restent distincts au lieu
  de s'écraser dans le pont. L'identifiant est attribué une fois par endpoint
  et conservé pendant la connexion : l'ordre d'énumération de CoreMIDI ne peut
  plus échanger le Pi et un SMC après un rebranchement ;
- les horodatages CoreMIDI sont convertis en millisecondes pour le pont
  JavaScript.
- [réception] le callback CoreMIDI lit le contexte dans `srcConnRefCon`
  (troisième paramètre de `MIDIReadProc`, celui de `MIDIPortConnectSource`) et
  non dans `readProcRefCon` (créé avec `nil`). Lire le mauvais pointeur
  abandonnait chaque paquet entrant : TAMBOUR pilotait le SMC (pages, lecture,
  voyants) mais ne recevait plus aucune commande du boîtier. Le test
  `outils/tester-midi-natif-reception.js` verrouille ce point.

Les parties Android et web, le pont JavaScript du paquet et la limite d'envoi
de 256 octets restent inchangés.

## Tests

- `scripts/tester-midi-natif.sh` compile et exécute, sur macOS, le lecteur et
  `tests/MIDIPacketListReader/main.swift` ; les tests vérifient les octets et
  les horodatages CoreMIDI renvoyés par `readTimed`.
- `scripts/build-ipa.sh` appelle ce test avant la compilation et vérifie le
  module réellement installé avec `outils/verifier-midi-natif.js`.
- `outils/tester-midi-natif-reception.js` (lancé par `outils/tester.js`)
  contrôle que le callback d'entrée utilise bien le refCon de la connexion.
