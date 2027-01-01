#!/usr/bin/env bash
# TAMBOUR BATTERIE — fabrique une IPA signée ad hoc avec l'entitlement multicast (LinkKit).
#
#   TAMBOUR_ROLE=rythme bash scripts/build-ipa.sh
#   TAMBOUR_ROLE=synthe bash scripts/build-ipa.sh
#   TAMBOUR_ROLE=fullbundle bash scripts/build-ipa.sh   (version complète : rôle unique FULL BUNDLE)
#   BUILD_NUMBER=42 MARKETING_VERSION=1.2.0 TAMBOUR_ROLE=rythme bash scripts/build-ipa.sh
#   REFAIRE_IOS=1 bash scripts/build-ipa.sh     (repart d'un projet ios/ neuf)
#
# Prérequis : macOS, Xcode 26+, Node 22+.
# TAMBOUR_ROLE : rythme (défaut), synthe (bundle) ou fullbundle (version complète, rôle FULL BUNDLE).
# Sortie : out/TAMBOUR-RYTHME.ipa, out/TAMBOUR-SYNTHE.ipa ou out/TAMBOUR-BATTERIE.ipa,
#          out/SHA256SUMS, out/version.txt
# Licence : GPL-3.0 (voir CREDITS.md).
set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$(pwd)"
ROLE="${TAMBOUR_ROLE:-rythme}"
case "$ROLE" in rythme|synthe|fullbundle) ;; *) echo "✗ TAMBOUR_ROLE inconnu : $ROLE (attendu : rythme, synthe ou fullbundle)" >&2; exit 1 ;; esac
BUILD_NUMBER="${BUILD_NUMBER:-1}"
MARKETING_VERSION="${MARKETING_VERSION:-1.0}"

die() { echo "✗ $*" >&2; exit 1; }

[ "$(uname -s)" = "Darwin" ] || die "une IPA se compile sur macOS avec Xcode 26 (système détecté : $(uname -s))."
command -v xcodebuild >/dev/null 2>&1 || die "xcodebuild introuvable : installez Xcode 26."
command -v node >/dev/null 2>&1 || die "Node 22+ est requis."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || die "Node 22+ requis (Node $NODE_MAJOR détecté)."

APP_NAME="$(node -p "require('./scripts/bundle-roles.js').ROLES['$ROLE'].file")"
APP_LABEL="$(node -p "require('./scripts/bundle-roles.js').ROLES['$ROLE'].appName")"
BUNDLE_ID="$(node -p "require('./scripts/bundle-roles.js').ROLES['$ROLE'].bundleId")"
ROLE_ICON="$(node -p "require('./scripts/bundle-roles.js').ROLES['$ROLE'].icon || ''")"
[ -z "$ROLE_ICON" ] || [ -f "$ROLE_ICON" ] || die "icône du rôle introuvable : $ROLE_ICON"

echo "── $APP_LABEL · rôle $ROLE · version $MARKETING_VERSION ($BUILD_NUMBER)"
xcodebuild -version | sed 's/^/   /'

echo "── vérification des sources"
node outils/assembler.js --check
node outils/verifier.js

echo "── test du lecteur MIDI natif (CoreMIDI)"
bash scripts/tester-midi-natif.sh

echo "── dossier web/"
rm -rf web out build
mkdir -p web
[ -d assets ] || die "dossier assets/ manquant : les touches et les platines ne seraient pas dans l'IPA."
cp index.html audiotester.html midi-ios.js web/
cp -R assets interface moteur fonts mod web/
for f in web/index.html web/audiotester.html web/midi-ios.js \
         web/moteur/moteur.js web/moteur/engine/worklet.js web/moteur/engine/tambour-audio.js \
         web/fonts/polices.css web/assets/argent/plate_2x.png web/assets/argent/btn_M_on_2x.png \
         web/assets/bar_play_on_2x.png; do
  [ -f "$f" ] || die "$f manque dans web/"
done

echo "── rôle figé dans web/ : $ROLE"
printf "window.TAMBOUR_BUNDLE_ROLE = '%s';\n" "$ROLE" > web/interface/bundle-role.js
ROLE_LABEL="$APP_LABEL" node -e 'const fs=require("fs");const p="web/index.html";let s=fs.readFileSync(p,"utf8");s=s.replace(/<title>[^<]*<\/title>/, "<title>"+process.env.ROLE_LABEL+"</title>");fs.writeFileSync(p,s);'

echo "── module natif (LinkKit, Mixfader)"
[ -d plugins/tambour-natif/vendor/LinkKit.xcframework ] || die "plugins/tambour-natif/vendor/LinkKit.xcframework manquant."
[ -d plugins/tambour-natif/vendor/MixfaderSDK_iOS.framework ] || die "plugins/tambour-natif/vendor/MixfaderSDK_iOS.framework manquant."
# LinkKit (Ableton) : copié dans le paquet, avec la carte de module qui le rend visible depuis Swift
rm -rf plugins/tambour-natif/LinkKit.xcframework
cp -R plugins/tambour-natif/vendor/LinkKit.xcframework plugins/tambour-natif/
for H in plugins/tambour-natif/LinkKit.xcframework/*/Headers; do
  [ -d "$H" ] || continue
  printf 'module LinkKit {\n  header "ABLLink.h"\n  header "ABLLinkUtils.h"\n  header "ABLLinkSettingsViewController.h"\n  export *\n}\n' > "$H/module.modulemap"
done
# Mixfader : le SDK est un .framework device ; Swift Package Manager veut un .xcframework
rm -rf plugins/tambour-natif/MixfaderSDK_iOS.xcframework
rm -rf /tmp/tambo-mfx && mkdir -p /tmp/tambo-mfx
cp -R plugins/tambour-natif/vendor/MixfaderSDK_iOS.framework /tmp/tambo-mfx/
rm -rf /tmp/tambo-mfx/MixfaderSDK_iOS.framework/_CodeSignature
lipo -thin arm64 /tmp/tambo-mfx/MixfaderSDK_iOS.framework/MixfaderSDK_iOS -output /tmp/tambo-mfx/MixfaderSDK_iOS.framework/MixfaderSDK_iOS
xcodebuild -create-xcframework -framework /tmp/tambo-mfx/MixfaderSDK_iOS.framework -output plugins/tambour-natif/MixfaderSDK_iOS.xcframework

echo "── dépendances npm"
if [ -f package-lock.json ]; then
  npm ci --no-audit --no-fund
else
  npm install --no-audit --no-fund
fi

echo "── version du module MIDI natif"
node outils/verifier-midi-natif.js

echo "── projet iOS (Swift Package Manager)"
if [ "${REFAIRE_IOS:-0}" = "1" ]; then rm -rf ios; fi
if [ ! -d ios/App ]; then
  npx cap add ios --packagemanager SPM
fi
npx cap sync ios

# Info.plist : rotation automatique, module natif (Bluetooth, Link, MIDI réseau, fichiers, micro)
PLIST="ios/App/App/Info.plist"
if [ -f "$PLIST" ]; then
  setplist() { # clé, puis type et valeur (plutil -string / -bool / -json)
    local cle="$1"; shift
    plutil -replace "$cle" "$@" "$PLIST" 2>/dev/null || plutil -insert "$cle" "$@" "$PLIST"
  }
  setplist NSMicrophoneUsageDescription -string 'TAMBOUR BATTERIE enregistre votre voix pour FREDONNE et la parole.'
  # ROTATION AUTOMATIQUE : l'IPA accepte le portrait ET les deux paysages, iPhone comme iPad.
  # Debout, l'app montre le mode 4 PISTES (portrait 820 × 1180) ; tournée, la façade complète (paysage 1180 × 820).
  setplist UISupportedInterfaceOrientations -json '["UIInterfaceOrientationPortrait","UIInterfaceOrientationLandscapeLeft","UIInterfaceOrientationLandscapeRight"]'
  setplist "UISupportedInterfaceOrientations~ipad" -json '["UIInterfaceOrientationPortrait","UIInterfaceOrientationLandscapeLeft","UIInterfaceOrientationLandscapeRight"]'
  setplist UIRequiresFullScreen -bool YES
  # [MODULE NATIF] plein écran, son en arrière-plan, Bluetooth (MIDI, Mixfader), réseau local (Link, MIDI réseau), dossier TAMBOUR
  setplist UIStatusBarHidden -bool YES
  setplist UIViewControllerBasedStatusBarAppearance -bool NO
  setplist UIBackgroundModes -json '["audio"]'
  setplist NSBluetoothAlwaysUsageDescription -string 'TAMBOUR utilise le Bluetooth pour les contrôleurs MIDI et le Mixfader.'
  setplist NSLocalNetworkUsageDescription -string 'TAMBOUR se synchronise avec les autres appareils du Wi-Fi (Ableton Link, MIDI réseau).'
  # _tambour-link._udp : transport de secours TAMBOUR (Bonjour + UDP unicast, sans multicast Apple).
  setplist NSBonjourServices -json '["_apple-midi._udp","_tambour-link._udp","_ableton-link._udp"]'
  setplist CFBundleDisplayName -string "$APP_LABEL"
  setplist CFBundleName -string "$APP_NAME"
  setplist ABLLinkPeerName -string 'TAMBOUR'
  setplist ABLLinkStartStopSyncSupported -bool YES
  setplist UIFileSharingEnabled -bool YES
  setplist LSSupportsOpeningDocumentsInPlace -bool YES
  plutil -lint "$PLIST"
fi

# [ABLETON LINK · MULTICAST] LinkKit parle en IP multicast (224.76.78.75:20808). Depuis
# iPadOS 14 il faut l'entitlement com.apple.developer.networking.multicast, accordé par
# Apple à l'App ID (compte développeur payant). On l'inscrit dans l'app et on signe le
# binaire ad hoc avec cet entitlement : la re-signature (Sideloadly, Xcode…) doit utiliser
# un profil de provisionnement qui le contient, sinon iOS ne l'accorde pas et LinkKit
# reste muet. Sans ce profil, le repli LINK TAMBOUR (Bonjour/UDP) reste utilisé par l'app.
ENT_PLIST="$ROOT/ios/App/App/App.entitlements"
cat > "$ENT_PLIST" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.developer.networking.multicast</key>
  <true/>
</dict>
</plist>
PLIST
plutil -lint "$ENT_PLIST"

if [ -n "$ROLE_ICON" ]; then
  echo "── icône du rôle : $ROLE_ICON"
  ICON_DIR="ios/App/App/Assets.xcassets/AppIcon.appiconset"
  [ -d "$ICON_DIR" ] || die "dossier d'icône iOS introuvable : $ICON_DIR"
  ICON_N=0
  for ICON_FILE in "$ICON_DIR"/*.png; do
    [ -f "$ICON_FILE" ] || continue
    cp "$ROLE_ICON" "$ICON_FILE"
    ICON_N=$((ICON_N + 1))
  done
  [ "$ICON_N" -gt 0 ] || die "aucune icône à remplacer dans $ICON_DIR"
else
  echo "── icône : icône par défaut conservée"
fi

echo "── compilation Release (sans signature)"
cd ios/App
set +e
xcodebuild -project App.xcodeproj -scheme App \
  -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
  -derivedDataPath "$ROOT/build" \
  CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
  PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
  CURRENT_PROJECT_VERSION="$BUILD_NUMBER" MARKETING_VERSION="$MARKETING_VERSION" \
  build
STATUT=$?
if [ "$STATUT" -ne 0 ]; then
  echo "── reprise avec la cible App (sans schéma)"
  # -target n'accepte pas -derivedDataPath (réservé aux schémas) : on fixe SYMROOT
  # pour déposer le produit au même endroit que la compilation par schéma.
  xcodebuild -project App.xcodeproj -target App \
    -configuration Release -sdk iphoneos \
    SYMROOT="$ROOT/build/Build/Products" OBJROOT="$ROOT/build/Build/Intermediates.noindex" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
    CURRENT_PROJECT_VERSION="$BUILD_NUMBER" MARKETING_VERSION="$MARKETING_VERSION" \
    build
  STATUT=$?
fi
if [ "$STATUT" -ne 0 ] && [ -d App.xcworkspace ]; then
  echo "── reprise avec App.xcworkspace"
  xcodebuild -workspace App.xcworkspace -scheme App \
    -configuration Release -sdk iphoneos -destination 'generic/platform=iOS' \
    -derivedDataPath "$ROOT/build" \
    CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY="" \
    PRODUCT_BUNDLE_IDENTIFIER="$BUNDLE_ID" \
    CURRENT_PROJECT_VERSION="$BUILD_NUMBER" MARKETING_VERSION="$MARKETING_VERSION" \
    build
  STATUT=$?
fi
set -e
cd "$ROOT"
[ "$STATUT" -eq 0 ] || die "la compilation a échoué (voir les erreurs xcodebuild ci-dessus)."

APP="build/Build/Products/Release-iphoneos/App.app"
[ -d "$APP" ] || die "App.app introuvable dans build/Build/Products/Release-iphoneos/."

echo "── signature ad hoc avec entitlement multicast"
# Les frameworks embarqués d'abord, puis l'app avec l'entitlement.
if [ -d "$APP/Frameworks" ]; then
  find "$APP/Frameworks" -depth \( -name '*.framework' -o -name '*.dylib' \) -print0 | \
    while IFS= read -r -d '' f; do
      codesign --force --sign - --timestamp=none "$f" || die "signature ad hoc impossible : $f"
    done
fi
codesign --force --sign - --timestamp=none --entitlements "$ENT_PLIST" "$APP" \
  || die "signature ad hoc de l'app impossible"
codesign -d --entitlements :- "$APP" >/dev/null 2>&1 || die "entitlements absents après signature"
codesign -d --entitlements :- "$APP" 2>/dev/null | grep -q 'com.apple.developer.networking.multicast' \
  || die "l'entitlement multicast manque dans la signature ad hoc (LinkKit sera muet)"

echo "── fabrication de l'IPA"
rm -rf out/Payload
mkdir -p out/Payload
cp -R "$APP" out/Payload/
(cd out && ditto -c -k --sequesterRsrc --keepParent Payload "${APP_NAME}.ipa")
shasum -a 256 "out/${APP_NAME}.ipa" | tee "out/SHA256SUMS" "out/SHA256SUMS-${ROLE}"

{
  echo "role=${ROLE}"
  echo "app=${APP_NAME}"
  echo "nom=${APP_LABEL}"
  echo "bundle=${BUNDLE_ID}"
  echo "version=${MARKETING_VERSION}"
  echo "build=${BUILD_NUMBER}"
  echo "commit=$(git rev-parse --short HEAD 2>/dev/null || echo 'sans-git')"
  echo "midi_natif=$(node outils/verifier-midi-natif.js --court)"
  echo "date=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "xcode=$(xcodebuild -version | head -1)"
  echo "signature=ad-hoc (entitlement multicast) — re-signer avec un profil qui inclut multicast"
} > "out/version.txt"
cp "out/version.txt" "out/version-${ROLE}.txt"

du -h "out/${APP_NAME}.ipa" | sed 's/^/   /'
echo "✓ out/${APP_NAME}.ipa — IPA ad hoc avec entitlement multicast (TrollStore ou profil payant avec multicast requis pour LinkKit)."
