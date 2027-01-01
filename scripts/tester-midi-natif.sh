#!/usr/bin/env bash
# TAMBOUR BATTERIE — test du lecteur de paquets CoreMIDI du module natif MIDI.
#
# Lit une vraie MIDIPacketList : plusieurs paquets dans une liste, messages
# système entremêlés, SysEx long suivi de notes. Ce test ne crée aucun appareil
# MIDI. Il s'exécute sur macOS, où CoreMIDI et swiftc sont disponibles.
set -euo pipefail

cd "$(dirname "$0")/.."

die() { echo "✗ $*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "le test Swift CoreMIDI demande macOS (système détecté : $(uname -s))."
command -v swiftc >/dev/null 2>&1 || die "swiftc introuvable : installez Xcode."

PLUGIN="plugins/capacitor-midi-device"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

swiftc \
  "$PLUGIN/ios/Plugin/MIDIPacketListReader.swift" \
  "$PLUGIN/tests/MIDIPacketListReader/main.swift" \
  -framework CoreMIDI \
  -o "$TMP/tester-midi-natif"

"$TMP/tester-midi-natif"
