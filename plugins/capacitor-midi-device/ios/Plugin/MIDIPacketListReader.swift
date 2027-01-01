//
//  MIDIPacketListReader.swift
//  TAMBOUR BATTERIE — lecture d'une liste de paquets CoreMIDI sans copie locale.
//
//  Correctif local sur @eugabrielsilva/capacitor-midi-device 8.0.1 : la version
//  amont copiait le premier paquet puis avançait avec MIDIPacketNext sur cette
//  copie. Un paquet CoreMIDI contenant plusieurs messages perdait donc les
//  suivants. Ici, le parcours part du pointeur d'origine et chaque paquet est
//  lu selon sa longueur réelle (les SysEx peuvent dépasser 256 octets).
//
import CoreMIDI

struct MIDIPacketData {
  let timestamp: MIDITimeStamp
  let bytes: [UInt8]
}

enum MIDIPacketListReader {
  /// Retourne, dans l'ordre, les octets de chaque paquet de la liste.
  static func read(_ packetList: UnsafePointer<MIDIPacketList>) -> [[UInt8]] {
    return readTimed(packetList).map(\.bytes)
  }

  /// Comme `read`, mais conserve l'horodatage CoreMIDI de chaque paquet.
  static func readTimed(_ packetList: UnsafePointer<MIDIPacketList>) -> [MIDIPacketData] {
    let count = Int(packetList.pointee.numPackets)
    guard count > 0,
          let firstPacketOffset = MemoryLayout<MIDIPacketList>.offset(of: \MIDIPacketList.packet),
          let dataOffset = MemoryLayout<MIDIPacket>.offset(of: \MIDIPacket.data) else {
      return []
    }

    var packets: [MIDIPacketData] = []
    packets.reserveCapacity(count)
    // MIDIPacketNext rend un pointeur mutable : conserver ce type dès le départ.
    var packet = UnsafeMutableRawPointer(mutating: packetList)
      .advanced(by: firstPacketOffset)
      .assumingMemoryBound(to: MIDIPacket.self)

    for _ in 0..<count {
      let length = Int(packet.pointee.length)
      let timestamp = packet.pointee.timeStamp
      if length > 0 {
        // MIDIPacket.data est déclaré comme un tuple de 256 octets, mais les
        // octets d'un paquet long se prolongent après ce tuple dans la liste.
        // On lit donc à l'adresse réelle des données, avec la longueur réelle.
        let data = UnsafeRawPointer(packet)
          .advanced(by: dataOffset)
          .assumingMemoryBound(to: UInt8.self)
        packets.append(MIDIPacketData(timestamp: timestamp, bytes: Array(UnsafeBufferPointer(start: data, count: length))))
      } else {
        packets.append(MIDIPacketData(timestamp: timestamp, bytes: []))
      }
      packet = MIDIPacketNext(packet)
    }
    return packets
  }
}
