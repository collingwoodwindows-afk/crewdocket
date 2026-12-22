import Foundation

/// Catch-up export: `open -n -a "CrewDocket Listener" --args --export 60`
/// writes the last N days of job conversations (one-to-one chats with job
/// words in them, plus any chat whose name matches --also) to
/// ~/Documents/CrewDocket Export/messages.json, then quits. Runs as the app,
/// so it uses the app's own Full Disk Access. Nothing leaves this Mac.
enum Export {
    static func runIfAsked() {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--export") else { return }
        let days = (i + 1 < args.count ? Int(args[i + 1]) : nil) ?? 60
        var also: [String] = []
        if let j = args.firstIndex(of: "--also"), j + 1 < args.count { also = args[j + 1].lowercased().split(separator: ",").map(String.init) }
        let dir = (NSHomeDirectory() as NSString).appendingPathComponent("Documents/CrewDocket Export")
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        let out = (dir as NSString).appendingPathComponent("messages.json")
        var result: [String: Any] = ["days": days, "at": Int64(Date().timeIntervalSince1970 * 1000)]
        do {
            let since = Int64(Date().timeIntervalSince1970 * 1000) - Int64(days) * 86_400_000
            let all = try MessagesDB().messages(sinceMs: since, limit: 400000)
            var chats: [String: [ChatMessage]] = [:]
            for m in all { chats[m.chatId, default: []].append(m) }
            var kept: [[String: Any]] = []
            for (_, msgs) in chats {
                guard let first = msgs.first else { continue }
                let name = Engine.shared.name(for: first)
                let hit = msgs.contains { m in Engine.signal.firstMatch(in: m.text, range: NSRange(m.text.startIndex..., in: m.text)) != nil }
                let named = also.contains { name.lowercased().contains($0) }
                guard hit || named else { continue }
                kept.append(["name": name, "handle": first.handle, "count": msgs.count,
                             "msgs": (named ? Array(msgs) : Array(msgs.suffix(80))).map { ["me": $0.fromMe, "ts": $0.ts, "text": $0.text] }])
            }
            kept.sort { (($0["msgs"] as? [[String: Any]])?.last?["ts"] as? Int64 ?? 0) > (($1["msgs"] as? [[String: Any]])?.last?["ts"] as? Int64 ?? 0) }
            result["chats"] = kept
            result["scanned"] = chats.count
        } catch {
            result["error"] = "\(error)"
        }
        if let data = try? JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted]) {
            try? data.write(to: URL(fileURLWithPath: out))
        }
        exit(0)
    }
}
