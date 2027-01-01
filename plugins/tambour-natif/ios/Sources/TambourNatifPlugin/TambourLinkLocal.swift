// TAMBOUR — liaison locale entre iPad TAMBOUR, sans IP multicast.
//
// Ableton Link (LinkKit) envoie son annonce vers 224.76.78.75:20808. Depuis iPadOS 14,
// et plus strictement depuis iPadOS 17, ce multicast exige l'entitlement Apple
// « com.apple.developer.networking.multicast ». Une IPA re-signée avec un Apple ID
// ordinaire ne l'a pas : LinkKit est alors muet et ne voit aucun pair.
//
// Ici, chaque iPad publie un service Bonjour `_tambour-link._udp` et le navigateur
// Bonjour ouvre un canal UDP unicast vers les autres. Bonjour et l'unicast ne demandent
// que l'autorisation « Réseau local » (déjà utilisée par le MIDI réseau de TAMBOUR).
// Le protocole (tempo, grille, lecture/arrêt) est géré par interface/ui-link.js ;
// cette classe fait le transport et protège l'ordre des messages.
//
// [STABILITÉ]
//  - chaque envoi porte un identifiant de lancement (`launch`) et un numéro de séquence
//    (`seq`) par émetteur ; un récepteur rejette doublons et messages plus anciens, tout
//    en acceptant un nouveau lancement du même pair et les messages des anciennes versions ;
//  - les résultats Bonjour sont conservés et les pairs encore annoncés sont rappelés avec
//    un délai croissant, même quand aucun nouveau résultat Bonjour n'arrive ;
//  - une connexion `.waiting` ou silencieuse est remplacée au plus tard après un délai borné ;
//  - au retour au premier plan (détecté par une pause des appels à poll), les connexions
//    sont vérifiées et la découverte relancée. Les mesures d'horloge JS sont vidées par ui-link.js.
//  - le transport reste Bonjour + UDP unicast, sans autorisation multicast.
import Foundation
import Network

final class TambourLinkLocal {
    static let serviceType = "_tambour-link._udp"
    private static let identityKey = "tambour.link.local.id"
    private static let peerTimeoutMs = 2000.0
    private static let retryMinMs: UInt64 = 500
    private static let retryMaxMs: UInt64 = 2000
    private static let waitingMaxNs: UInt64 = 1_000_000_000
    private static let silenceRedialNs: UInt64 = 3_000_000_000
    private static let maintenanceMs = 250

    // Toute la vie du transport (listener, browser, connexions, pairs) se passe sur cette
    // file série. poll() y entre de façon synchrone pour rendre un instantané cohérent.
    private let queue = DispatchQueue(label: "tambour.link.local")
    private let identity: String
    private var listener: NWListener?
    private var browser: NWBrowser?
    private var outbound: [String: NWConnection] = [:]
    private var inbound: [ObjectIdentifier: NWConnection] = [:]
    private var peers: [String: (message: [String: Any], receivedNs: UInt64)] = [:]

    // Derniers résultats Bonjour connus (nom du service → endpoint). Ils survivent à une
    // coupure de connexion et permettent de rappeler un pair sans attendre un nouvel événement.
    private var resultEndpoints: [String: NWEndpoint] = [:]
    private var waitingSince: [ObjectIdentifier: UInt64] = [:]
    private var readyConnections: Set<ObjectIdentifier> = []
    private var outboundLastActivity: [String: UInt64] = [:]
    private var retryAt: [String: UInt64] = [:]
    private var backoffMs: [String: UInt64] = [:]
    private var everDialed: Set<String> = []
    private var maintenanceTimer: DispatchSourceTimer?
    private var lastPollNs: UInt64 = 0

    // Séquencement du protocole. launch change à chaque démarrage du transport ; lastSeen
    // n'est volontairement pas effacé à la reconnexion pour rejeter un paquet retardé.
    private var launch = UUID().uuidString.lowercased()
    private var sequence: UInt64 = 0
    private var lastSeen: [String: (launch: String, seq: UInt64)] = [:]
    private var lastMessageNs: UInt64 = 0
    private var reconnections = 0
    private var rejected = 0
    private var duplicates = 0
    private var outOfOrder = 0

    private var running = false
    private var lastError = ""

    init() {
        let d = UserDefaults.standard
        if let id = d.string(forKey: TambourLinkLocal.identityKey), id.count >= 8 {
            identity = id
        } else {
            let id = UUID().uuidString.lowercased()
            d.set(id, forKey: TambourLinkLocal.identityKey)
            identity = id
        }
    }

    private var serviceName: String { "TB-" + String(identity.prefix(12)) }

    private func nowNs() -> UInt64 { DispatchTime.now().uptimeNanoseconds }

    /// Démarre l'annonce et la découverte. Idempotent tant que le transport tourne.
    @discardableResult
    func start() -> String {
        queue.async { [weak self] in self?.startOnQueue() }
        return identity
    }

    func stop() {
        queue.async { [weak self] in self?.stopOnQueue() }
    }

    /// Envoie le message JSON à toutes les connexions ouvertes. Le destinataire ignore son
    /// propre identifiant et filtre les doublons reçus par plusieurs chemins.
    func send(json: String) {
        guard let raw = json.data(using: .utf8) else { return }
        queue.async { [weak self] in
            guard let self = self, self.running,
                  var message = (try? JSONSerialization.jsonObject(with: raw)) as? [String: Any] else { return }
            // `&+=` : après une très longue session, le compteur repasse sans planter.
            self.sequence &+= 1
            message["id"] = self.identity
            message["v"] = 1
            message["launch"] = self.launch
            message["seq"] = self.sequence
            guard let data = try? JSONSerialization.data(withJSONObject: message) else { return }
            for connection in Array(self.outbound.values) + Array(self.inbound.values) {
                connection.send(content: data, completion: .contentProcessed { _ in })
            }
        }
    }

    /// Dernier message reçu de chaque pair encore frais, avec son âge en millisecondes et
    /// les compteurs utiles au diagnostic (reconnexions, doublons, messages anciens).
    func poll() -> [String: Any] {
        queue.sync {
            let now = nowNs()
            // Une pause entre deux polls (application en arrière-plan) est notre signal de reprise.
            if running, lastPollNs > 0, now &- lastPollNs > 2_000_000_000 {
                self.resumeOnQueue(now: now)
            }
            lastPollNs = now

            var stale: [String] = []
            var list: [[String: Any]] = []
            for (id, peer) in peers {
                let ageMs = Double(now &- peer.receivedNs) / 1_000_000.0
                if ageMs > Self.peerTimeoutMs {
                    stale.append(id)
                    continue
                }
                var message = peer.message
                message["_ageMs"] = ageMs
                list.append(message)
            }
            for id in stale { peers.removeValue(forKey: id) }

            let waitingCount = outbound.values.filter { waitingSince[ObjectIdentifier($0)] != nil }.count
            let lastAge = lastMessageNs > 0 ? Double(now &- lastMessageNs) / 1_000_000.0 : -1.0
            let diag: [String: Any] = [
                "peers": list.count,
                "lastMessageAgeMs": lastAge,
                "reconnections": reconnections,
                "rejected": rejected,
                "duplicates": duplicates,
                "outOfOrder": outOfOrder,
                "outbound": outbound.count,
                "ready": readyConnections.count,
                "waiting": waitingCount,
                "advertised": resultEndpoints.count,
            ]
            return ["id": identity, "running": running, "error": lastError, "peers": list, "diag": diag]
        }
    }

    // MARK: - Cycle de vie (file série)

    private func startOnQueue() {
        guard !running else { return }
        running = true
        lastError = ""
        launch = UUID().uuidString.lowercased()
        sequence = 0
        peers.removeAll()
        resultEndpoints.removeAll()
        retryAt.removeAll()
        backoffMs.removeAll()
        everDialed.removeAll()
        lastPollNs = nowNs()
        lastMessageNs = 0
        reconnections = 0
        rejected = 0
        duplicates = 0
        outOfOrder = 0

        let udp = NWParameters.udp
        udp.allowLocalEndpointReuse = true
        do {
            let l = try NWListener(using: udp, on: .any)
            listener = l
            l.service = NWListener.Service(name: serviceName, type: Self.serviceType)
            l.newConnectionHandler = { [weak self] connection in self?.accept(connection) }
            l.stateUpdateHandler = { [weak self] state in
                guard let self = self, self.running else { return }
                switch state {
                case .ready:
                    self.lastError = ""
                case .waiting(let error):
                    self.lastError = "ÉCOUTE LINK TAMBOUR : \(error)"
                case .failed(let error):
                    self.lastError = "ÉCOUTE LINK TAMBOUR : \(error)"
                    self.stopOnQueue()
                default:
                    break
                }
            }
            l.start(queue: queue)
        } catch {
            lastError = "DÉMARRAGE LINK TAMBOUR : \(error)"
            running = false
            return
        }

        startBrowserOnQueue()
        startMaintenanceOnQueue()
    }

    private func startBrowserOnQueue() {
        browser?.cancel()
        browser = nil
        let browseParams = NWParameters()
        let b = NWBrowser(for: .bonjour(type: Self.serviceType, domain: nil), using: browseParams)
        browser = b
        b.browseResultsChangedHandler = { [weak self] results, _ in
            guard let self = self, self.running else { return }
            self.updateResults(results)
        }
        b.stateUpdateHandler = { [weak self] state in
            guard let self = self, self.running else { return }
            switch state {
            case .ready:
                self.lastError = ""
            case .waiting(let error):
                self.lastError = "DÉCOUVERTE LINK TAMBOUR : \(error)"
            case .failed(let error):
                self.lastError = "DÉCOUVERTE LINK TAMBOUR : \(error)"
            default:
                break
            }
        }
        b.start(queue: queue)
    }

    private func startMaintenanceOnQueue() {
        maintenanceTimer?.cancel()
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + .milliseconds(Self.maintenanceMs), repeating: .milliseconds(Self.maintenanceMs))
        timer.setEventHandler { [weak self] in self?.maintainConnections() }
        maintenanceTimer = timer
        timer.resume()
    }

    private func stopOnQueue() {
        guard running || listener != nil || browser != nil || maintenanceTimer != nil else { return }
        running = false
        lastError = ""
        maintenanceTimer?.cancel()
        maintenanceTimer = nil
        let l = listener; listener = nil; l?.cancel()
        let b = browser; browser = nil; b?.cancel()
        let outs = Array(outbound.values); outbound.removeAll()
        for c in outs { c.cancel() }
        let ins = Array(inbound.values); inbound.removeAll()
        for c in ins { c.cancel() }
        peers.removeAll()
        resultEndpoints.removeAll()
        waitingSince.removeAll()
        readyConnections.removeAll()
        outboundLastActivity.removeAll()
        retryAt.removeAll()
        backoffMs.removeAll()
        lastPollNs = 0
    }

    // MARK: - Découverte, reconnexion et reprise

    private func updateResults(_ results: Set<NWBrowser.Result>) {
        var next: [String: NWEndpoint] = [:]
        for result in results {
            guard case let .service(name, _, _, _) = result.endpoint else { continue }
            if name == serviceName { continue }
            next[name] = result.endpoint
        }
        resultEndpoints = next

        // Un service qui n'est plus annoncé n'est plus rappelé. Sa connexion en cours est fermée.
        for name in Array(outbound.keys) where next[name] == nil {
            removeOutbound(name)
        }
        for name in Array(retryAt.keys) where next[name] == nil {
            retryAt.removeValue(forKey: name)
            backoffMs.removeValue(forKey: name)
        }
        maintainConnections()
    }

    private func scheduleRetry(_ name: String, now: UInt64) {
        guard running, resultEndpoints[name] != nil, outbound[name] == nil else { return }
        let delay = backoffMs[name] ?? Self.retryMinMs
        retryAt[name] = now &+ delay * 1_000_000
        backoffMs[name] = min(delay * 2, Self.retryMaxMs)
    }

    /// Retire une connexion sortante de façon intentionnelle puis reprogramme un essai.
    /// La retirer avant `cancel()` empêche le callback `.cancelled` de programmer un doublon.
    private func redialAfterFailure(_ name: String, now: UInt64) {
        removeOutbound(name)
        scheduleRetry(name, now: now)
    }

    private func removeOutbound(_ name: String) {
        guard let connection = outbound.removeValue(forKey: name) else { return }
        let id = ObjectIdentifier(connection)
        waitingSince.removeValue(forKey: id)
        readyConnections.remove(id)
        outboundLastActivity.removeValue(forKey: name)
        connection.cancel()
    }

    private func maintainConnections() {
        guard running else { return }
        let now = nowNs()

        // Une connexion qui reste `.waiting` ou qui n'a plus rien reçu malgré un pair annoncé
        // est remplacée. Le pair garde son annonce Bonjour : un nouvel essai est donc programmé.
        for (name, connection) in Array(outbound) {
            let id = ObjectIdentifier(connection)
            if let since = waitingSince[id], now &- since > Self.waitingMaxNs {
                redialAfterFailure(name, now: now)
                continue
            }
            if let last = outboundLastActivity[name], now &- last > Self.silenceRedialNs {
                redialAfterFailure(name, now: now)
            }
        }

        // Les derniers résultats Bonjour restent valables : inutile d'attendre un nouvel événement
        // du navigateur pour recréer une connexion tombée.
        for (name, endpoint) in resultEndpoints where outbound[name] == nil {
            if let at = retryAt[name], now < at { continue }
            dial(endpoint, name: name, now: now)
        }
    }

    private func dial(_ endpoint: NWEndpoint, name: String, now: UInt64) {
        guard running, outbound[name] == nil else { return }
        if everDialed.contains(name) { reconnections += 1 }
        everDialed.insert(name)
        retryAt.removeValue(forKey: name)
        let connection = NWConnection(to: endpoint, using: .udp)
        outbound[name] = connection
        outboundLastActivity[name] = now
        waitingSince.removeValue(forKey: ObjectIdentifier(connection))
        readyConnections.remove(ObjectIdentifier(connection))
        attach(connection, name: name)
    }

    private func accept(_ connection: NWConnection) {
        inbound[ObjectIdentifier(connection)] = connection
        attach(connection, name: nil)
    }

    private func attach(_ connection: NWConnection, name: String?) {
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self = self, let connection = connection else { return }
            let id = ObjectIdentifier(connection)
            switch state {
            case .ready:
                self.waitingSince.removeValue(forKey: id)
                self.readyConnections.insert(id)
                if let name = name {
                    // Un premier essai réussi remet le délai de rappel à son minimum.
                    self.backoffMs.removeValue(forKey: name)
                    self.outboundLastActivity[name] = self.nowNs()
                }
                self.receive(on: connection, name: name)
            case .waiting(_):
                if self.waitingSince[id] == nil { self.waitingSince[id] = self.nowNs() }
                if let name = name { self.outboundLastActivity[name] = self.nowNs() }
            case .failed, .cancelled:
                self.drop(connection)
            default:
                break
            }
        }
        connection.start(queue: queue)
    }

    private func receive(on connection: NWConnection, name: String?) {
        connection.receiveMessage { [weak self, weak connection] data, _, _, error in
            guard let self = self, let connection = connection else { return }
            if let data = data, !data.isEmpty {
                if let name = name { self.outboundLastActivity[name] = self.nowNs() }
                self.handle(data)
            }
            if error != nil {
                self.drop(connection)
            } else {
                self.receive(on: connection, name: name)
            }
        }
    }

    private func drop(_ connection: NWConnection) {
        inbound.removeValue(forKey: ObjectIdentifier(connection))
        waitingSince.removeValue(forKey: ObjectIdentifier(connection))
        readyConnections.remove(ObjectIdentifier(connection))
        if let name = outbound.first(where: { $0.value === connection })?.key {
            outbound.removeValue(forKey: name)
            outboundLastActivity.removeValue(forKey: name)
            scheduleRetry(name, now: nowNs())
        }
    }

    /// Reprise après une mise en arrière-plan : on repose les connexions sortantes (un socket UDP
    /// peut rester « prêt » alors que le chemin Wi-Fi a changé), on relance Bonjour et on ferme
    /// les anciennes entrées. Les séquences reçues sont conservées pour rejeter les paquets périmés.
    private func resumeOnQueue(now: UInt64) {
        guard running else { return }
        peers.removeAll()
        lastMessageNs = 0
        waitingSince.removeAll()
        readyConnections.removeAll()

        for name in Array(outbound.keys) {
            removeOutbound(name)
            retryAt[name] = now
            backoffMs[name] = Self.retryMinMs
        }
        for (id, connection) in Array(inbound) {
            inbound.removeValue(forKey: id)
            connection.cancel()
        }
        startBrowserOnQueue()
        maintainConnections()
    }

    // MARK: - Réception et ordre des messages

    private func handle(_ data: Data) {
        guard let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let id = message["id"] as? String, !id.isEmpty, id != identity else { return }

        // Les messages d'anciennes versions (sans launch ni seq) restent acceptés.
        // Si l'un des deux champs est présent, l'enveloppe complète doit être valide.
        if message["launch"] != nil || message["seq"] != nil {
            guard let senderLaunch = message["launch"] as? String, !senderLaunch.isEmpty,
                  let number = message["seq"] as? NSNumber,
                  CFGetTypeID(number) != CFBooleanGetTypeID(),
                  number.int64Value > 0 else {
                rejected += 1
                return
            }
            let senderSeq = number.uint64Value
            if let previous = lastSeen[id], previous.launch == senderLaunch {
                if senderSeq == previous.seq {
                    duplicates += 1; rejected += 1
                    return
                }
                if senderSeq < previous.seq {
                    outOfOrder += 1; rejected += 1
                    return
                }
            }
            // Un launch différent est un redémarrage du pair : le compteur repart à son premier envoi.
            lastSeen[id] = (launch: senderLaunch, seq: senderSeq)
        }

        let now = nowNs()
        peers[id] = (message: message, receivedNs: now)
        lastMessageNs = now
    }
}
