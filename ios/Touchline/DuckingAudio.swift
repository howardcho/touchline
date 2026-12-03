import AVFoundation

// Only activate during cues, then release the session so music returns to normal.
final class DuckingAudio: NSObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    private static let duckLead: TimeInterval = 0.5
    private struct Clip {
        let players: [AVAudioPlayer]
        var duration: TimeInterval { players[0].duration }
    }
    private struct Pending { let group: String; let task: DispatchWorkItem }
    private struct ScheduledEvent { let prime: DispatchWorkItem; let play: DispatchWorkItem }
    private var clips: [String: Clip] = [:]
    private var preparing = false
    private var prepareReplies: [([String: TimeInterval]) -> Void] = []
    private var players: [UUID: AVAudioPlayer] = [:]
    private var groups: [UUID: String] = [:]
    private var pending: [UUID: Pending] = [:]
    private var scheduledEvents: [UUID: ScheduledEvent] = [:]
    private var releaseTask: DispatchWorkItem?
    private var sessionActive = false
    private var sessionDucking = false
    private var interruptionObserver: NSObjectProtocol?
    private let speech = AVSpeechSynthesizer()
    private let keeperEngine = AVAudioEngine()
    private let keeperNode = AVAudioPlayerNode()
    private var keeperBuffer: AVAudioPCMBuffer?
    private var keeperRunning = false

    override init() {
        super.init()
        speech.delegate = self
        if let format = AVAudioFormat(standardFormatWithSampleRate: 8_000, channels: 1),
           let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 8_000) {
            buffer.frameLength = 8_000
            keeperBuffer = buffer
            keeperEngine.attach(keeperNode)
            keeperEngine.connect(keeperNode, to: keeperEngine.mainMixerNode, format: format)
            keeperNode.volume = 0
        }
        interruptionObserver = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] _ in self?.stop() }
    }

    func handle(_ command: [String: Any]) throws -> Any? {
        switch command["action"] as? String {
        case "armSchedule": break
        case "prime": try prime()
        case "play":
            guard let name = command["name"] as? String, let clip = clips[name],
                  let group = command["group"] as? String, ["voice", "whistle", "break-whistle", "crowd", "effect"].contains(group),
                  let delay = command["at"] as? Double, delay.isFinite, (0...60).contains(delay),
                  let duration = command["duration"] as? Double, duration.isFinite, duration > 0, duration <= 120,
                  let volume = command["volume"] as? Double, volume.isFinite, (0...1).contains(volume) else { throw AudioError.invalidCommand }
            let offset = (command["offset"] as? Double) ?? 0
            guard offset.isFinite, offset >= 0, offset < clip.duration else { throw AudioError.invalidCommand }
            try schedule(clip, group: group, delay: delay, duration: min(duration, clip.duration - offset), offset: offset, volume: Float(volume))
        case "speak":
            guard let text = command["text"] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.count <= 240,
                  let delay = command["at"] as? Double, delay.isFinite, (0...60).contains(delay),
                  let rate = command["rate"] as? Double, rate.isFinite, (0.7...1.3).contains(rate) else { throw AudioError.invalidCommand }
            try scheduleSpeech(text, delay: delay, rate: rate)
        case "stopGroup":
            guard let group = command["group"] as? String else { throw AudioError.invalidCommand }
            stopGroup(group)
        case "schedule":
            guard let events = command["events"] as? [[String: Any]], events.count <= 2500 else { throw AudioError.invalidCommand }
            try schedulePlan(events)
        case "cancelSchedule": cancelSchedule()
        case "stop": stop()
        default: throw AudioError.invalidCommand
        }
        return nil
    }

    private func schedulePlan(_ events: [[String: Any]]) throws {
        cancelSchedule()
        if !events.isEmpty { try startKeeper() }
        for event in events {
            guard let delay = event["at"] as? Double, delay.isFinite, (0...12*60*60).contains(delay),
                  let commands = event["commands"] as? [[String: Any]], (1...12).contains(commands.count) else { throw AudioError.invalidCommand }
            let id = UUID()
            let prime = DispatchWorkItem { [weak self] in
                guard let self, self.scheduledEvents[id] != nil else { return }
                do { try self.prime() } catch { NSLog("Touchline background ducking: %@", error.localizedDescription) }
            }
            let play = DispatchWorkItem { [weak self] in
                guard let self, self.scheduledEvents.removeValue(forKey: id) != nil else { return }
                for command in commands { do { _ = try self.handle(command) } catch { NSLog("Touchline scheduled audio: %@", error.localizedDescription) } }
            }
            scheduledEvents[id] = ScheduledEvent(prime: prime, play: play)
            DispatchQueue.main.asyncAfter(deadline: .now() + max(0, delay - Self.duckLead), execute: prime)
            DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: play)
        }
    }

    private func cancelSchedule() {
        scheduledEvents.values.forEach { $0.prime.cancel(); $0.play.cancel() }
        scheduledEvents.removeAll()
        if players.isEmpty, pending.isEmpty, !speech.isSpeaking { stopKeeper(); deactivate() }
    }

    // A silent, mixable audio graph keeps the cue scheduler alive while iPadOS
    // backgrounds the web view. It never ducks other audio; activate() changes
    // the session to transient ducking only for the cue itself.
    private func startKeeper() throws {
        guard let buffer = keeperBuffer else { return }
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setActive(true); sessionActive = true; sessionDucking = false
        if !keeperRunning {
            keeperNode.scheduleBuffer(buffer, at: nil, options: [.loops])
            keeperRunning = true
        }
        if !keeperEngine.isRunning { keeperEngine.prepare(); try keeperEngine.start() }
        if !keeperNode.isPlaying { keeperNode.play() }
    }

    private func stopKeeper() {
        guard keeperRunning else { return }
        keeperNode.stop(); keeperEngine.stop(); keeperRunning = false
    }

    private func restoreKeeperMix() {
        guard keeperRunning else { return }
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true); sessionActive = true; sessionDucking = false
            if !keeperEngine.isRunning { keeperEngine.prepare(); try keeperEngine.start() }
            if !keeperNode.isPlaying, let buffer = keeperBuffer {
                keeperNode.scheduleBuffer(buffer, at: nil, options: [.loops]); keeperNode.play()
            }
        } catch { NSLog("Touchline background audio: %@", error.localizedDescription) }
    }

    func preload(reply: (([String: TimeInterval]) -> Void)? = nil) {
        if !clips.isEmpty { reply?(clips.mapValues(\.duration)); return }
        if let reply { prepareReplies.append(reply) }
        guard !preparing else { return }
        preparing = true
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let loaded = Self.loadClips()
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                self.clips = loaded
                self.preparing = false
                let replies = self.prepareReplies
                self.prepareReplies.removeAll()
                let durations = loaded.mapValues(\.duration)
                replies.forEach { $0(durations) }
            }
        }
    }

    private static func loadClips() -> [String: Clip] {
        let root = Bundle.main.resourceURL!.appendingPathComponent("Web/audio")
        let palette = ["Red", "Blue", "Green", "Black", "Yellow", "Orange", "Purple", "Pink", "White", "Gray"]
        var files = ["referee": "referee.mp3", "crowd": "crowd.mp3", "minute": "minute.mp3", "thirty": "thirty.mp3", "ten": "ten.mp3", "substitution": "substitution.mp3"]
        for n in 1...5 { files["count-\(n)"] = "count-\(n).mp3" }
        for (i, first) in palette.enumerated() {
            for second in palette.dropFirst(i + 1) {
                for role in ["up", "deck"] {
                    files["\(role)-\(first)-\(second)"] = "callouts/\(role)-\(first.lowercased())-\(second.lowercased()).mp3"
                }
            }
        }
        var loaded: [String: Clip] = [:]
        for (name, file) in files {
            let url = root.appendingPathComponent(file)
            do {
                // Retain in-memory recordings and their players without activating the audio session.
                let data = try Data(contentsOf: url)
                let players = try (0..<(name == "referee" ? 3 : 1)).map { _ in try AVAudioPlayer(data: data) }
                loaded[name] = Clip(players: players)
            } catch { NSLog("Touchline audio preload %@: %@", name, error.localizedDescription) }
        }
        return loaded
    }

    private func activate() throws {
        releaseTask?.cancel(); releaseTask = nil
        let session = AVAudioSession.sharedInstance()
        if !sessionDucking {
            try session.setCategory(.playback, mode: .default, options: [.duckOthers])
            sessionDucking = true
        }
        if !sessionActive {
            try session.setActive(true)
            sessionActive = true
        }
    }

    private func prime() throws {
        try activate()
        releaseIfIdle()
    }

    private func schedule(_ clip: Clip, group: String, delay: TimeInterval, duration: TimeInterval, offset: TimeInterval, volume: Float) throws {
        try activate()
        let id = UUID()
        let task = DispatchWorkItem { [weak self] in
            guard let self, self.pending[id] != nil else { return }
            self.pending.removeValue(forKey: id)
            do {
                guard let player = clip.players.first(where: { candidate in
                    !self.players.values.contains(where: { $0 === candidate })
                }) else { throw AudioError.playbackFailed }
                player.volume = volume; player.delegate = self; player.currentTime = offset
                self.players[id] = player; self.groups[id] = group
                guard player.play() else { throw AudioError.playbackFailed }
                if duration < clip.duration - offset - 0.01 {
                    self.enqueue(after: duration, group: group) { [weak self] in self?.finish(id) }
                }
            } catch {
                NSLog("Touchline audio: %@", error.localizedDescription)
                self.finish(id)
            }
        }
        pending[id] = Pending(group: group, task: task)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task)
    }

    private func scheduleSpeech(_ text: String, delay: TimeInterval, rate: Double) throws {
        try activate()
        let id = UUID()
        let task = DispatchWorkItem { [weak self] in
            guard let self, self.pending[id] != nil else { return }
            self.pending.removeValue(forKey: id)
            let utterance = AVSpeechUtterance(string: text)
            utterance.voice = AVSpeechSynthesisVoice(language: "en-GB")
            utterance.rate = AVSpeechUtteranceDefaultSpeechRate * Float(rate)
            utterance.volume = 1
            self.speech.speak(utterance)
        }
        pending[id] = Pending(group: "voice", task: task)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task)
    }

    private func enqueue(after delay: TimeInterval, group: String, work: @escaping () -> Void) {
        let id = UUID()
        let task = DispatchWorkItem { [weak self] in
            self?.pending.removeValue(forKey: id); work(); self?.releaseIfIdle()
        }
        pending[id] = Pending(group: group, task: task)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay, execute: task)
    }

    private func finish(_ id: UUID) {
        players.removeValue(forKey: id)?.stop(); groups.removeValue(forKey: id)
        releaseIfIdle()
    }

    func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        if let id = players.first(where: { $0.value === player })?.key { finish(id) }
    }

    func audioPlayerDecodeErrorDidOccur(_ player: AVAudioPlayer, error: Error?) {
        if let id = players.first(where: { $0.value === player })?.key { finish(id) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) { releaseIfIdle() }
    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) { releaseIfIdle() }

    private func stopGroup(_ group: String) {
        for id in pending.filter({ $0.value.group == group }).map(\.key) { pending.removeValue(forKey: id)?.task.cancel() }
        for id in groups.filter({ $0.value == group }).map(\.key) { players.removeValue(forKey: id)?.stop(); groups.removeValue(forKey: id) }
        if group == "voice" { speech.stopSpeaking(at: .immediate) }
        releaseIfIdle()
    }

    private func releaseIfIdle() {
        guard players.isEmpty, pending.isEmpty, !speech.isSpeaking, sessionActive else { return }
        releaseTask?.cancel()
        let task = DispatchWorkItem { [weak self] in self?.deactivate() }
        releaseTask = task
        // Bridge short gaps so the 5-to-1 countdown doesn't pump the music volume.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.1, execute: task)
    }

    private func deactivate() {
        guard players.isEmpty, pending.isEmpty, !speech.isSpeaking, sessionActive else { return }
        if keeperRunning {
            if !scheduledEvents.isEmpty { restoreKeeperMix(); return }
            stopKeeper()
        }
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
            sessionActive = false; sessionDucking = false
        } catch { NSLog("Touchline audio release: %@", error.localizedDescription) }
    }

    func stop() {
        releaseTask?.cancel(); releaseTask = nil
        cancelSchedule()
        pending.values.forEach { $0.task.cancel() }; pending.removeAll()
        players.values.forEach { $0.stop() }; players.removeAll(); groups.removeAll()
        speech.stopSpeaking(at: .immediate)
        stopKeeper()
        deactivate()
    }

    deinit { if let interruptionObserver { NotificationCenter.default.removeObserver(interruptionObserver) } }
    private enum AudioError: LocalizedError {
        case invalidCommand, playbackFailed
        var errorDescription: String? { "Touchline could not play this audio cue." }
    }
}
