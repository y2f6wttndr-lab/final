/* TAMBOUR — profil Mackie étendu du nouveau pupitre Pi (plateformes/pupitre-mackie/).
 *
 * Le pupitre Mackie étendu n'envoie plus aucun NRPN TAMBOUR : il encapsule chaque
 * commande nommée dans un SysEx court, préfixé par l'identifiant universel non
 * commercial 0x7D et la signature ASCII « TMC1 » :
 *
 *     F0 7D 54 4D 43 31  <nom ASCII> 3D <valeur 0..16383 en décimal ASCII> F7
 *
 * Ce n'est pas un Mackie Control standard (un vrai SMC-Mixer continue d'utiliser
 * son chemin SMC historique) : c'est le profil étendu du nouveau pupitre. Les
 * autres appareils MIDI n'émettent pas cette signature et ne sont pas touchés.
 * Le décodage remet la commande au décodeur TAMBOUR existant (NET.recv) sous sa
 * forme interne canal 15, afin que les réponses miroir (songmap, bpm, etc.)
 * restent strictement les mêmes.
 */
const MACKIE_EXT = (() => {
  'use strict';
  const ID = [0x7D, 0x54, 0x4D, 0x43, 0x31];   // 0x7D non-commercial · « TMC1 »
  const EGAL = 0x3D;                           // séparateur « = »
  function decoder(data) {
    if (!data || data.length < 2 + ID.length + 3 || data[0] !== 0xF0 || data[data.length - 1] !== 0xF7) return null;
    for (let i = 0; i < ID.length; i++) if (data[1 + i] !== ID[i]) return null;
    const debut = 1 + ID.length, fin = data.length - 1;
    let sep = -1;
    for (let i = debut; i < fin; i++) { if ((data[i] & 128) !== 0) return null; if (data[i] === EGAL) { sep = i; break; } }
    if (sep <= debut || sep === fin - 1 || sep - debut > 96) return null;
    const nom = String.fromCharCode(...data.slice(debut, sep));
    if (!/^[\x20-\x7c]+$/.test(nom)) return null;            // ASCII imprimable, « = » exclu
    const texte = String.fromCharCode(...data.slice(sep + 1, fin));
    if (!/^[0-9]{1,5}$/.test(texte)) return null;
    const valeur = Number(texte);
    if (!Number.isFinite(valeur) || valeur < 0 || valeur > 16383) return null;
    return { nom, valeur };
  }
  // Rejoue une commande nommée dans le décodeur TAMBOUR commun (même chemin que l'ancien pupitre).
  function recv(data, x) {
    const cmd = decoder(data);
    if (!cmd) return false;
    const t = (c, v) => [0xBE, c & 127, v & 127];
    const n = 1;                               // numéro NRPN interne fixe : le nom est réannoncé à chaque trame
    const envoi = (m) => { NET.recv(m, x); };
    envoi(t(99, (n >> 7) & 127)); envoi(t(98, n & 127));
    for (let i = 0; i < cmd.nom.length; i++) envoi(t(102, cmd.nom.charCodeAt(i)));
    envoi(t(103, 0)); envoi(t(99, (n >> 7) & 127)); envoi(t(98, n & 127));
    envoi(t(6, (cmd.valeur >> 7) & 127)); envoi(t(38, cmd.valeur & 127));
    return true;
  }
  return { ID, decoder, recv };
})();
