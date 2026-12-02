import Foundation
import SQLite3

/// One message from the Mac's Messages database (~/Library/Messages/chat.db).
struct ChatMessage {
    let rowid: Int64
    let text: String
    let fromMe: Bool
    let ts: Int64          // Unix ms
    let handle: String     // phone number or email of the other person
    let chatId: String     // stable per conversation
    let chatName: String?  // group or named chat display name
}

/// Reads new messages from chat.db. Needs Full Disk Access (System Settings →
/// Privacy & Security → Full Disk Access → CrewDocket Listener).
final class MessagesDB {
    private let path = (NSHomeDirectory() as NSString).appendingPathComponent("Library/Messages/chat.db")

    enum Failure: Error { case noAccess, open(String), query(String) }

    private func withDB<T>(_ body: (OpaquePointer) throws -> T) throws -> T {
        guard FileManager.default.isReadableFile(atPath: path) else { throw Failure.noAccess }
        var db: OpaquePointer?
        let uri = "file:\(path)?mode=ro"
        if sqlite3_open_v2(uri, &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) != SQLITE_OK || db == nil {
            let msg = db.map { String(cString: sqlite3_errmsg($0)) } ?? "open failed"
            if let db { sqlite3_close(db) }
            if msg.lowercased().contains("authoriz") || msg.lowercased().contains("unable to open") { throw Failure.noAccess }
            throw Failure.open(msg)
        }
        defer { sqlite3_close(db) }
        sqlite3_busy_timeout(db, 2000)
        return try body(db!)
    }

    /// The highest message id right now (where to start on first run).
    func maxRowID() throws -> Int64 {
        try withDB { db in
            var st: OpaquePointer?
            guard sqlite3_prepare_v2(db, "SELECT IFNULL(MAX(ROWID),0) FROM message", -1, &st, nil) == SQLITE_OK else {
                throw Failure.query(String(cString: sqlite3_errmsg(db)))
            }
            defer { sqlite3_finalize(st) }
            return sqlite3_step(st) == SQLITE_ROW ? sqlite3_column_int64(st, 0) : 0
        }
    }

    private static let select = """
        SELECT m.ROWID, m.text, m.attributedBody, m.is_from_me, m.date, IFNULL(h.id,''), c.chat_identifier, c.display_name, c.style
        FROM message m
        JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
        JOIN chat c ON c.ROWID = cmj.chat_id
        LEFT JOIN handle h ON h.ROWID = m.handle_id
        """

    /// One-to-one messages newer than `after`, oldest first.
    func messages(after: Int64, limit: Int = 300) throws -> [ChatMessage] {
        try query("\(Self.select) WHERE m.ROWID > ? AND m.item_type = 0 AND c.style = 45 ORDER BY m.ROWID ASC LIMIT \(limit)") { st in
            sqlite3_bind_int64(st, 1, after)
        }
    }

    /// Every one-to-one message since `sinceMs` (Unix ms), oldest first. For the catch-up export.
    func messages(sinceMs: Int64, limit: Int = 20000) throws -> [ChatMessage] {
        let appleNs = (sinceMs / 1000 - 978_307_200) * 1_000_000_000
        return try query("\(Self.select) WHERE m.date > ? AND m.item_type = 0 AND c.style = 45 ORDER BY m.ROWID ASC LIMIT \(limit)") { st in
            sqlite3_bind_int64(st, 1, appleNs)
        }
    }

    /// The last `count` messages of one conversation, oldest first (context for the engine).
    func recent(chatId: String, count: Int = 8) throws -> [ChatMessage] {
        let rows = try query("\(Self.select) WHERE c.chat_identifier = ? AND m.item_type = 0 ORDER BY m.ROWID DESC LIMIT \(count)") { st in
            sqlite3_bind_text(st, 1, chatId, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
        }
        return rows.reversed()
    }

    private func query(_ sql: String, bind: (OpaquePointer) -> Void) throws -> [ChatMessage] {
        try withDB { db in
            var st: OpaquePointer?
            guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK, let st else {
                throw Failure.query(String(cString: sqlite3_errmsg(db)))
            }
            defer { sqlite3_finalize(st) }
            bind(st)
            var out: [ChatMessage] = []
            while sqlite3_step(st) == SQLITE_ROW {
                let rowid = sqlite3_column_int64(st, 0)
                var text = sqlite3_column_text(st, 1).map { String(cString: $0) } ?? ""
                if text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                   let blob = sqlite3_column_blob(st, 2) {
                    let data = Data(bytes: blob, count: Int(sqlite3_column_bytes(st, 2)))
                    text = Self.decodeAttributedBody(data) ?? ""
                }
                text = text.replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
                if text.isEmpty { continue }
                let fromMe = sqlite3_column_int(st, 3) == 1
                let appleDate = sqlite3_column_int64(st, 4)
                // Messages stores nanoseconds since 2001-01-01 (older macOS: seconds).
                let secs2001 = appleDate > 1_000_000_000_000 ? Double(appleDate) / 1_000_000_000 : Double(appleDate)
                let ts = Int64((secs2001 + 978_307_200) * 1000)
                let handle = sqlite3_column_text(st, 5).map { String(cString: $0) } ?? ""
                let chatId = sqlite3_column_text(st, 6).map { String(cString: $0) } ?? handle
                let name = sqlite3_column_text(st, 7).map { String(cString: $0) }
                out.append(ChatMessage(rowid: rowid, text: text, fromMe: fromMe, ts: ts,
                                       handle: handle.isEmpty ? chatId : handle, chatId: chatId,
                                       chatName: (name?.isEmpty ?? true) ? nil : name))
            }
            return out
        }
    }

    /// Newer macOS keeps message text only in attributedBody, an archived NSAttributedString.
    static func decodeAttributedBody(_ data: Data) -> String? {
        if let s = (NSUnarchiver.unarchiveObject(with: data) as? NSAttributedString)?.string, !s.isEmpty { return s }
        // Fallback: pull the text that follows the NSString marker in the typedstream.
        guard let marker = "NSString".data(using: .utf8), let r = data.range(of: marker) else { return nil }
        var i = r.upperBound + 5
        guard i < data.count else { return nil }
        var len = Int(data[i]); i += 1
        if len == 0x81, i + 1 < data.count { len = Int(data[i]) | (Int(data[i + 1]) << 8); i += 2 }
        guard len > 0, i + len <= data.count else { return nil }
        return String(data: data.subdata(in: i..<(i + len)), encoding: .utf8)
    }
}
