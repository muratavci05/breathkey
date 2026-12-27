import AVFoundation
import Foundation
import Translation

/// Stays open for the whole session, because starting the translator or a voice for every message
/// costs seconds. One JSON request per line on standard input, one JSON reply per line on standard
/// output. It ends when standard input closes.
private struct Request: Decodable, Sendable {
    let id: Int
    let text: String
    /// Translation
    let source: String?
    let target: String?
    /// Speech
    let voice: String?
    let locale: String?
}

private struct Reply: Encodable {
    let id: Int
    var text: String?
    /// Base64 WAV. The audio never touches the disk here.
    var wav: String?
}

@MainActor
private final class Helper {
    private var sessions: [String: TranslationSession] = [:]
    private let synthesizer = AVSpeechSynthesizer()

    func answer(_ request: Request) async -> Reply {
        var reply = Reply(id: request.id)
        guard !request.text.isEmpty, request.text.utf8.count <= 16_000 else { return reply }
        if let source = request.source, let target = request.target {
            reply.text = await translate(request.text, from: source, to: target)
        } else if let voice = request.voice, let locale = request.locale {
            reply.wav = await speak(request.text, voice: voice, locale: locale)?.base64EncodedString()
        }
        return reply
    }

    private func translate(_ text: String, from source: String, to target: String) async -> String? {
        let supported = Set(["en", "de", "tr"])
        guard supported.contains(source), supported.contains(target) else { return nil }
        if source == target { return text }
        let key = source + ">" + target
        do {
            let session: TranslationSession
            if let open = sessions[key] {
                session = open
            } else {
                let from = Locale.Language(identifier: source)
                let to = Locale.Language(identifier: target)
                guard await LanguageAvailability().status(from: from, to: to) == .installed else { return nil }
                session = TranslationSession(installedSource: from, target: to)
                sessions[key] = session
            }
            return try await session.translate(text).targetText
        } catch {
            // Diagnostics must not contain the user's message. A new session is opened next time.
            sessions[key] = nil
            return nil
        }
    }

    private func speak(_ text: String, voice name: String, locale: String) async -> Data? {
        let matching = AVSpeechSynthesisVoice.speechVoices().filter {
            $0.language == locale && ($0.name == name || $0.name.hasPrefix(name + " ("))
        }
        guard let voice = matching.max(by: { $0.quality.rawValue < $1.quality.rawValue }) else { return nil }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        let collector = Collector()
        return await withCheckedContinuation { continuation in
            synthesizer.write(utterance) { buffer in
                guard let pcm = buffer as? AVAudioPCMBuffer, !collector.finished else { return }
                if pcm.frameLength > 0 {
                    collector.append(pcm)
                } else {
                    collector.finished = true
                    continuation.resume(returning: collector.wav())
                }
            }
        }
    }
}

/// Collects mono 16-bit samples. The synthesizer delivers its buffers one after another.
private final class Collector: @unchecked Sendable {
    var finished = false
    private var samples = Data()
    private var rate: UInt32 = 0

    func append(_ pcm: AVAudioPCMBuffer) {
        rate = UInt32(pcm.format.sampleRate)
        let step = pcm.stride
        for i in 0..<Int(pcm.frameLength) {
            var sample: Int16 = 0
            if let floats = pcm.floatChannelData {
                sample = Int16(max(-1, min(1, floats[0][i * step])) * 32767)
            } else if let ints = pcm.int16ChannelData {
                sample = ints[0][i * step]
            }
            withUnsafeBytes(of: sample.littleEndian) { samples.append(contentsOf: $0) }
        }
    }

    func wav() -> Data? {
        guard rate > 0, !samples.isEmpty else { return nil }
        var out = Data()
        func number<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { out.append(contentsOf: $0) } }
        out.append(contentsOf: Array("RIFF".utf8)); number(UInt32(36 + samples.count))
        out.append(contentsOf: Array("WAVEfmt ".utf8)); number(UInt32(16))
        number(UInt16(1)); number(UInt16(1)); number(rate); number(rate * 2); number(UInt16(2)); number(UInt16(16))
        out.append(contentsOf: Array("data".utf8)); number(UInt32(samples.count))
        out.append(samples)
        return out
    }
}

@main
struct BreathKeyHelper {
    static func main() async {
        let helper = await MainActor.run { Helper() }
        do {
            for try await line in FileHandle.standardInput.bytes.lines {
                guard let request = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else { continue }
                // A slow translation must not hold up speech that is already translated.
                Task { @MainActor in
                    let reply = await helper.answer(request)
                    if let output = try? JSONEncoder().encode(reply) {
                        FileHandle.standardOutput.write(output + Data([10]))
                    }
                }
            }
        } catch {
            // Standard input failed: BreathKey is gone.
        }
    }
}
