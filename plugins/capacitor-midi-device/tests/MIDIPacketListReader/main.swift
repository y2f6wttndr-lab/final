//
//  main.swift
//  Test autonome du lecteur CoreMIDI local (macOS, sans XCTest).
//
import CoreMIDI

private func verifier(_ attendus: [[UInt8]], _ nom: String) {
  let octets = attendus.reduce(0) { $0 + $1.count }
  let capacite = max(4096, octets + attendus.count * 128 + 1024)
  let memoire = UnsafeMutableRawPointer.allocate(
    byteCount: capacite,
    alignment: MemoryLayout<MIDIPacketList>.alignment
  )
  defer { memoire.deallocate() }

  let liste = memoire.bindMemory(
    to: MIDIPacketList.self,
    capacity: max(1, capacite / MemoryLayout<MIDIPacketList>.stride)
  )
  var paquet = MIDIPacketListInit(liste)
  for (index, bytes) in attendus.enumerated() {
    let suivant = bytes.withUnsafeBufferPointer { tampon -> UnsafeMutablePointer<MIDIPacket>? in
      guard let adresse = tampon.baseAddress else {
        fatalError("\(nom) : paquet de test vide")
      }
      return MIDIPacketListAdd(
        liste,
        capacite,
        paquet,
        MIDITimeStamp(index + 1),
        tampon.count,
        adresse
      )
    }
    guard let suivant = suivant else {
      fatalError("\(nom) : ajout du paquet \(index) impossible (capacité \(capacite))")
    }
    paquet = suivant
  }

  let lus = MIDIPacketListReader.read(UnsafePointer(liste))
  guard lus == attendus else {
    fatalError(
      "\(nom) : \(lus.count) paquet(s) lus au lieu de \(attendus.count), "
        + "longueurs \(lus.map(\.count)) au lieu de \(attendus.map(\.count))"
    )
  }

  // readTimed doit renvoyer les mêmes octets avec l'horodatage d'origine.
  let horodates = MIDIPacketListReader.readTimed(UnsafePointer(liste))
  let horodatesAttendus = attendus.indices.map { MIDITimeStamp($0 + 1) }
  guard horodates.map(\.bytes) == attendus,
        horodates.map(\.timestamp) == horodatesAttendus else {
    fatalError(
      "\(nom) : readTimed a renvoyé \(horodates.count) paquet(s), "
        + "horodatages \(horodates.map(\.timestamp)) au lieu de \(horodatesAttendus)"
    )
  }
  print("  ✓ \(nom) : \(attendus.count) paquet(s), \(octets) octet(s), horodatages conservés")
}

// Un seul paquet.
verifier([[0x90, 36, 100]], "un note-on")

// Exactement le cas du bug amont : plusieurs paquets dans une seule liste.
verifier(
  [
    [0x90, 36, 100],
    [0x90, 38, 110],
    [0x80, 36, 0],
    [0x80, 38, 0],
  ],
  "quatre notes dans une liste"
)

// Horloge et messages de canal entremêlés.
verifier(
  [
    [0xF8],
    [0x90, 60, 100],
    [0xF8],
    [0xFA],
    [0x80, 60, 0],
  ],
  "horloge et START entre les notes"
)

// SysEx long : les données dépassent les 256 octets du tuple Swift.
let corpsSysEx = (0..<600).map { UInt8(($0 % 127) + 1) }
let sysExLong: [UInt8] = [0xF0] + corpsSysEx + [0xF7]
verifier([sysExLong], "SysEx de 602 octets")

// Le paquet suivant est situé après la longueur réelle du SysEx, pas à un pas fixe.
verifier(
  [
    sysExLong,
    [0x90, 42, 127],
    [0x80, 42, 0],
  ],
  "SysEx long suivi de deux notes"
)

print("✓ lecteur MIDI natif : paquets multiples, longs SysEx et horodatages CoreMIDI lus sans perte")
