#!/usr/bin/env node
'use strict';
/**
 * TAMBOUR — métadonnées des compilations du bundle (RYTHME, SYNTHÉ) et de la version complète.
 * Utilisé par scripts/build-ipa.sh et les workflows IPA (option TAMBOUR_ROLE).
 */
const ROLES = {
  rythme: {
    role: 'rythme',
    appName: 'TAMBOUR RYTHME',
    file: 'TAMBOUR-RYTHME',
    bundleId: 'com.symphonikla.tambourrythme',
    icon: 'assets/bundle/icone-rythme.png'
  },
  synthe: {
    role: 'synthe',
    appName: 'TAMBOUR SYNTHÉ',
    file: 'TAMBOUR-SYNTHE',
    bundleId: 'com.symphonikla.tamboursynthe',
    icon: 'assets/bundle/icone-synthe.png'
  },
  // [FULL BUNDLE] version complète : un seul rôle, FULL BUNDLE (tout TAMBOUR BATTERIE : tous les
  // sons, tous les écrans, toutes les fonctions). Identifiant et nom de l'application complète.
  fullbundle: {
    role: 'fullbundle',
    appName: 'TAMBOUR BATTERIE',
    file: 'TAMBOUR-BATTERIE',
    bundleId: 'com.symphonikla.tambourbatterie',
    icon: null
  }
};

module.exports = { ROLES };

if (require.main === module) {
  const cle = process.argv[2] || 'rythme';
  const r = ROLES[cle];
  if (!r) {
    console.error('Rôle inconnu : ' + cle + ' (attendu : rythme, synthe ou fullbundle)');
    process.exit(2);
  }
  for (const [k, v] of Object.entries(r)) console.log(k + '=' + v);
}
