import Foundation
import Capacitor
import CoreMIDI

/// Contexte propre à une source connectée. Le callback CoreMIDI reçoit ce pointeur par
/// `sourceConnRefCon`, ce qui permet de livrer chaque paquet à la bonne entrée sans jamais
/// mélanger les sources. Le plugin conserve les contextes vivants aussi longtemps que la
/// connexion (et, par prudence, après une déconnexion pour un callback déjà en vol).
private final class MIDISourceContext {
  weak var plugin: CapacitorMIDIDevicePlugin?
  let sourceId: String
  let endpoint: MIDIEndpointRef

  init(plugin: CapacitorMIDIDevicePlugin, sourceId: String, endpoint: MIDIEndpointRef) {
    self.plugin = plugin
    self.sourceId = sourceId
    self.endpoint = endpoint
  }
}

@objc(CapacitorMIDIDevicePlugin)
public class CapacitorMIDIDevicePlugin: CAPPlugin, CAPBridgedPlugin {

  public let identifier = "CapacitorMIDIDevicePlugin"
  public let jsName = "CapacitorMIDIDevice"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "listMIDIDevices", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "listMIDIPorts", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "openDevice", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "sendMIDIMessage", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "midiTiming", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "initConnectionListener", returnType: CAPPluginReturnPromise)
  ]

  private var midiClient: MIDIClientRef = 0
  private var inputPort: MIDIPortRef = 0
  private var outputPort: MIDIPortRef = 0
  /// Toutes les sources connectées : le plugin n'en remplace plus une par la suivante.
  private var connectedSources: [MIDIEndpointRef: MIDISourceContext] = [:]
  private var retiredContexts: [MIDISourceContext] = []
  private var activeDeviceNumber: Int?
  /// [STABILITÉ] identifiant attribué une fois par endpoint (séparément entrées/sorties) et
  /// conservé pendant toute la connexion. Deux endpoints qui annoncent le même uniqueID
  /// (deux SMC-Mixer identiques) restent distincts et un rebranchement ne les échange pas.
  private var endpointIdsByKind: [String: [MIDIEndpointRef: String]] = [:]
  private var usedEndpointIdsByKind: [String: Set<String>] = [:]
  private var connectionListenerInitialized = false
  private lazy var hostTimebase: mach_timebase_info_data_t = {
    var info = mach_timebase_info_data_t()
    mach_timebase_info(&info)
    return info
  }()

  public override func load() {
    super.load()
    _ = createClientIfNeeded()
    _ = createInputPortIfNeeded()
  }

  deinit {
    for (_, context) in connectedSources {
      MIDIPortDisconnectSource(inputPort, context.endpoint)
    }
    if inputPort != 0 { MIDIPortDispose(inputPort) }
    if outputPort != 0 { MIDIPortDispose(outputPort) }
    if midiClient != 0 { MIDIClientDispose(midiClient) }
  }

  /// Ancienne méthode conservée : liste de noms, plus les deux catalogues stables.
  @objc func listMIDIDevices(_ call: CAPPluginCall) {
    pruneDisconnectedSources()
    let sourceMap = endpointMap(listAvailableSources(), kind: "src")
    let destinationMap = endpointMap(listAvailableDestinations(), kind: "dst")
    call.resolve([
      "value": sourceMap.compactMap { $0["name"] as? String },
      "sources": sourceMap,
      "destinations": destinationMap
    ])
  }

  /// Catalogues séparés : une entrée et une sortie ne partagent jamais un index.
  @objc func listMIDIPorts(_ call: CAPPluginCall) {
    pruneDisconnectedSources()
    call.resolve([
      "sources": endpointMap(listAvailableSources(), kind: "src"),
      "destinations": endpointMap(listAvailableDestinations(), kind: "dst")
    ])
  }

  /// Connecte une source de plus. L'ancienne méthode par `deviceNumber` reste acceptée ;
  /// `sourceId` est préféré car il ne dépend pas de l'ordre de CoreMIDI.
  @objc func openDevice(_ call: CAPPluginCall) {
    guard createClientIfNeeded() else {
      call.reject("Could not initialize MIDI client")
      return
    }
    guard createInputPortIfNeeded() else {
      call.reject("Could not initialize MIDI input port")
      return
    }
    guard createOutputPortIfNeeded() else {
      call.reject("Could not initialize MIDI output port")
      return
    }

    pruneDisconnectedSources()
    let sources = listAvailableSources()
    let descriptors = endpointMap(sources, kind: "src")
    var selectedIndex: Int?
    if let sourceId = call.getString("sourceId"), !sourceId.isEmpty {
      selectedIndex = descriptors.firstIndex { ($0["id"] as? String) == sourceId }
    } else if let deviceNumber = call.getInt("deviceNumber"), descriptors.indices.contains(deviceNumber) {
      selectedIndex = deviceNumber
    }
    guard let index = selectedIndex, sources.indices.contains(index),
          let sourceId = descriptors[index]["id"] as? String else {
      call.reject("Invalid or disconnected MIDI source")
      return
    }
    let endpoint = sources[index]

    activeDeviceNumber = index

    // Déjà connectée : ne pas déconnecter les autres sources, simplement confirmer.
    if connectedSources[endpoint] != nil {
      call.resolve(["sourceId": sourceId, "connected": connectedSources.count])
      return
    }

    let context = MIDISourceContext(plugin: self, sourceId: sourceId, endpoint: endpoint)
    let status = MIDIPortConnectSource(inputPort, endpoint, Unmanaged.passUnretained(context).toOpaque())
    guard status == noErr else {
      call.reject("Error connecting MIDI source \(sourceId)")
      return
    }
    connectedSources[endpoint] = context
    call.resolve(["sourceId": sourceId, "connected": connectedSources.count])
  }

  /// Envoie vers la destination désignée par `destinationId` (stable), avec repli sur
  /// l'ancien `deviceNumber` pour les versions précédentes du pont JavaScript.
  /// [HORODATAGE] Le paramètre optionnel `delayMs` programme l'émission CoreMIDI à
  /// maintenant + delayMs (horloge mach_absolute_time) : le pont JS peut ainsi confier
  /// les F8 20 à 50 ms à l'avance, comme une horloge MIDI doit le faire. Sans delayMs,
  /// l'envoi reste immédiat (horodatage 0), comportement des anciennes versions.
  @objc func midiTiming(_ call: CAPPluginCall) {
    call.resolve(["timestamped": true])
  }

  @objc func sendMIDIMessage(_ call: CAPPluginCall) {
    guard let rawData = call.getArray("data", NSNumber.self), !rawData.isEmpty else {
      call.reject("No valid MIDI message data given")
      return
    }
    guard createClientIfNeeded() else {
      call.reject("Could not initialize MIDI client")
      return
    }
    guard createOutputPortIfNeeded() else {
      call.reject("Could not initialize MIDI output port")
      return
    }
    if rawData.count > 256 {
      call.reject("MIDI message is too long. Maximum supported size is 256 bytes")
      return
    }

    var bytes: [UInt8] = []
    bytes.reserveCapacity(rawData.count)
    for (index, number) in rawData.enumerated() {
      let value = number.intValue
      if value < 0 || value > 255 {
        call.reject("MIDI byte out of range at index \(index): \(value)")
        return
      }
      bytes.append(UInt8(value))
    }

    let destinations = listAvailableDestinations()
    let descriptors = endpointMap(destinations, kind: "dst")
    var chosenIndex: Int?
    if let destinationId = call.getString("destinationId"), !destinationId.isEmpty {
      chosenIndex = descriptors.firstIndex { ($0["id"] as? String) == destinationId }
    } else {
      let requested = call.getInt("deviceNumber") ?? activeDeviceNumber
      if let index = requested, descriptors.indices.contains(index) { chosenIndex = index }
    }
    guard let targetIndex = chosenIndex, destinations.indices.contains(targetIndex) else {
      call.reject("MIDI destination missing or disconnected")
      return
    }
    let destination = destinations[targetIndex]

    // [HORODATAGE] maintenant + delayMs, exprimé dans l'unité de mach_absolute_time
    // (celle qu'attend CoreMIDI). Un retard nul ou négatif garde l'envoi immédiat.
    let delayMs = max(0.0, min(60000.0, call.getDouble("delayMs") ?? 0.0))
    var horodatage: MIDITimeStamp = 0
    if delayMs > 0.0 {
      let b = hostTimebase
      let ticks = UInt64(delayMs * 1_000_000.0 * Double(b.denom) / Double(b.numer))
      horodatage = mach_absolute_time() + ticks
    }

    var packetList = MIDIPacketList()
    var sendStatus: OSStatus = -1
    bytes.withUnsafeBufferPointer { bufferPointer in
      guard let baseAddress = bufferPointer.baseAddress else { return }
      var packet = MIDIPacketListInit(&packetList)
      packet = MIDIPacketListAdd(&packetList, MemoryLayout<MIDIPacketList>.size, packet, horodatage, bufferPointer.count, baseAddress)
      guard packet != nil else { return }
      sendStatus = MIDISend(outputPort, destination, &packetList)
    }
    guard sendStatus == noErr else {
      call.reject("Could not send MIDI message")
      return
    }
    call.resolve()
  }

  @objc func initConnectionListener(_ call: CAPPluginCall) {
    connectionListenerInitialized = true
    emitConnectionEvent()
    call.resolve()
  }

  // MARK: - Cycle de vie CoreMIDI

  private func createClientIfNeeded() -> Bool {
    if midiClient != 0 { return true }
    let status = MIDIClientCreateWithBlock("CapacitorMIDIDeviceClient" as CFString, &midiClient) { [weak self] notification in
      guard let self = self, self.connectionListenerInitialized else { return }
      // Certaines notifications arrivent déjà sur la file principale, d'autres non :
      // les mutations de sources et les notifications JS restent sur la file principale.
      if Thread.isMainThread { self.emitConnectionEvent() }
      else { DispatchQueue.main.async { self.emitConnectionEvent() } }
      _ = notification
    }
    return status == noErr
  }

  private func createInputPortIfNeeded() -> Bool {
    if inputPort != 0 { return true }
    // [ENTRÉES] MIDIReadProc reçoit deux références : readProcRefCon (celui du port, ici nil)
    // et srcConnRefCon (celui donné à MIDIPortConnectSource, c'est-à-dire le contexte de la
    // source). Lire le premier à la place du second faisait renvoyer chaque paquet entrant
    // avant tout traitement : le SMC était piloté mais ne pilotait jamais TAMBOUR.
    let readProc: MIDIReadProc = { packetList, _, sourceConnRefCon in
      guard let sourceConnRefCon = sourceConnRefCon else { return }
      let context = Unmanaged<MIDISourceContext>.fromOpaque(sourceConnRefCon).takeUnretainedValue()
      context.plugin?.handleMidiPacketList(packetList, sourceId: context.sourceId)
    }
    let status = MIDIInputPortCreate(
      midiClient,
      "CapacitorMIDIDeviceInputPort" as CFString,
      readProc,
      nil,
      &inputPort
    )
    return status == noErr
  }

  private func createOutputPortIfNeeded() -> Bool {
    if outputPort != 0 { return true }
    let status = MIDIOutputPortCreate(midiClient, "CapacitorMIDIDeviceOutputPort" as CFString, &outputPort)
    return status == noErr
  }

  // MARK: - Catalogues et identifiants stables

  private func listAvailableSources() -> [MIDIEndpointRef] {
    var sources: [MIDIEndpointRef] = []
    for index in 0..<MIDIGetNumberOfSources() {
      let source = MIDIGetSource(index)
      if source != 0 { sources.append(source) }
    }
    return sources
  }

  private func listAvailableDestinations() -> [MIDIEndpointRef] {
    var destinations: [MIDIEndpointRef] = []
    for index in 0..<MIDIGetNumberOfDestinations() {
      let destination = MIDIGetDestination(index)
      if destination != 0 { destinations.append(destination) }
    }
    return destinations
  }

  private func endpointMap(_ endpoints: [MIDIEndpointRef], kind: String) -> [[String: Any]] {
    // [STABILITÉ] l'identifiant est attribué UNE FOIS par endpoint, puis relu tel quel à chaque
    // catalogue. Deux SMC-Mixer qui annoncent le même uniqueID reçoivent coremidi-<uid> puis
    // coremidi-<uid>#2 ; comme l'ordre de CoreMIDI peut changer, le rang n'est plus recalculé
    // à chaque appel (sinon un rebranchement pouvait échanger le Pi et un SMC).
    var ids = endpointIdsByKind[kind] ?? [:]
    var used = usedEndpointIdsByKind[kind] ?? []
    let present = Set(endpoints)
    ids = ids.filter { present.contains($0.key) }
    used = Set(ids.values)
    let mapped = endpoints.enumerated().map { index, endpoint in
      let name = getSourceName(endpoint)
      var uid: MIDIUniqueID = 0
      let hasUID = MIDIObjectGetIntegerProperty(endpoint, kMIDIPropertyUniqueID, &uid) == noErr && uid != 0
      let stableId: String
      if let known = ids[endpoint] {
        stableId = known
      } else {
        let baseId = hasUID ? "coremidi-\(uid)" : "\(kind)-\(index)-\(name)"
        var candidate = baseId
        var rank = 2
        while used.contains(candidate) {
          candidate = "\(baseId)#\(rank)"
          rank += 1
        }
        stableId = candidate
        ids[endpoint] = stableId
        used.insert(stableId)
      }
      return [
        "id": stableId,
        "name": name,
        "uniqueId": Int(uid),
        "index": index
      ]
    }
    endpointIdsByKind[kind] = ids
    usedEndpointIdsByKind[kind] = used
    return mapped
  }

  private func getSourceName(_ endpoint: MIDIEndpointRef) -> String {
    var displayName: Unmanaged<CFString>?
    if MIDIObjectGetStringProperty(endpoint, kMIDIPropertyDisplayName, &displayName) == noErr,
       let cfString = displayName?.takeRetainedValue() {
      return cfString as String
    }
    var name: Unmanaged<CFString>?
    if MIDIObjectGetStringProperty(endpoint, kMIDIPropertyName, &name) == noErr,
       let cfString = name?.takeRetainedValue() {
      return cfString as String
    }
    return "Unknown MIDI Device"
  }

  /// Un endpoint disparu est déconnecté ; son contexte reste retenu pour qu'un callback
  /// CoreMIDI déjà en cours ne touche jamais une adresse libérée.
  private func pruneDisconnectedSources() {
    let available = Set(listAvailableSources())
    for endpoint in Array(connectedSources.keys) where !available.contains(endpoint) {
      if let context = connectedSources.removeValue(forKey: endpoint) {
        MIDIPortDisconnectSource(inputPort, endpoint)
        retiredContexts.append(context)
      }
    }
  }

  // MARK: - Réception et horodatage

  private func hostMilliseconds(_ hostTicks: UInt64) -> Double {
    let numer = Double(hostTimebase.numer)
    let denom = Double(hostTimebase.denom)
    guard denom > 0 else { return Double(hostTicks) / 1_000_000.0 }
    return Double(hostTicks) * numer / denom / 1_000_000.0
  }

  fileprivate func handleMidiPacketList(_ packetListPointer: UnsafePointer<MIDIPacketList>, sourceId: String) {
    let receivedHost = mach_absolute_time()
    // [TAMBOUR] Lecture sans copie locale, longueur réelle et horodatage d'origine de chaque paquet.
    for packet in MIDIPacketListReader.readTimed(packetListPointer) {
      guard !packet.bytes.isEmpty else { continue }
      let timestamp = packet.timestamp == 0 ? receivedHost : packet.timestamp
      emitMessageEvent(packet.bytes, sourceId: sourceId,
                       timestampMs: hostMilliseconds(timestamp),
                       receivedHostMs: hostMilliseconds(receivedHost))
    }
  }

  private func emitMessageEvent(_ bytes: [UInt8], sourceId: String, timestampMs: Double, receivedHostMs: Double) {
    let statusByte = bytes[0]
    let status = bytes[0] & 0xF0
    let channel = Int(statusByte & 0x0F) + 1
    let note: Int? = bytes.count > 1 ? Int(bytes[1]) : nil
    let velocity: Int? = bytes.count > 2 ? Int(bytes[2]) : nil
    let velocityValue = velocity ?? 0
    let type: String
    if status == 0x90 && velocityValue != 0 { type = "NoteOn" }
    else if status == 0x80 || (status == 0x90 && velocityValue == 0) { type = "NoteOff" }
    else if status == 0xA0 { type = "PolyAftertouch" }
    else if status == 0xB0 { type = "ControlChange" }
    else if status == 0xC0 { type = "ProgramChange" }
    else if status == 0xD0 { type = "ChannelAftertouch" }
    else if status == 0xE0 { type = "PitchBend" }
    else { type = "SystemMessage" }

    var payload: [String: Any] = [
      "type": type,
      "data": bytes.map { Int($0) },
      "channel": channel,
      "sourceId": sourceId,
      "timestampMs": timestampMs,
      "receivedHostMs": receivedHostMs
    ]
    if status == 0xB0 {
      if let note = note { payload["controller"] = note }
      if let velocity = velocity { payload["value"] = velocity }
    } else if status == 0xC0 {
      if let note = note { payload["program"] = note }
    } else if status == 0xD0 {
      if let note = note { payload["pressure"] = note }
    } else if status == 0xE0 {
      if let note = note, let velocity = velocity {
        let pitchBend = ((velocity & 0x7F) << 7) | (note & 0x7F)
        payload["pitchBend"] = pitchBend - 8192
      }
    } else if status == 0xA0 {
      if let note = note { payload["note"] = note }
      if let velocity = velocity { payload["pressure"] = velocity }
    } else {
      if let note = note { payload["note"] = note }
      if let velocity = velocity { payload["velocity"] = velocity }
    }

    DispatchQueue.main.async {
      self.notifyListeners("MIDI_MSG_EVENT", data: payload)
    }
  }

  private func emitConnectionEvent() {
    pruneDisconnectedSources()
    let sources = listAvailableSources()
    let destinations = listAvailableDestinations()
    // Le catalogue est séparé ; l'ancien tableau `value` reste fourni aux anciens ponts.
    let sourceMap = endpointMap(sources, kind: "src")
    DispatchQueue.main.async {
      self.notifyListeners("MIDI_CON_EVENT", data: [
        "value": sourceMap.compactMap { $0["name"] as? String },
        "sources": sourceMap,
        "destinations": self.endpointMap(destinations, kind: "dst")
      ])
    }
  }
}
