import Foundation
import Contacts

/// Watches Messages and sends finished bursts of business conversation to
/// CrewDocket. Cost rules (each step is free until the last one):
///  1. Only one-to-one chats; group chats are skipped.
///  2. A conversation is only considered if its new messages have job words
///     (days, times, prices, the trades) or it talked business in the last 3 days.
///  3. Wait until a conversation has been quiet for `quietSeconds`, then send
///     the whole burst once (one model call on the server instead of one per text).
///  4. Only the last 8 messages go, with names from Contacts.
final class Engine {
    static let shared = Engine()

    let quietSeconds: TimeInterval = 90
    /// How often the Mac tells CrewDocket it is still listening, even on a quiet day.
    let heartbeatSeconds: TimeInterval = 600
    private let db = MessagesDB()
    private let defaults = UserDefaults.standard
    /// Conversations waiting to settle, kept on disk so a restart, crash or
    /// update never drops one. chatId → newest message's details.
    private var pending: [String: Pending] = [:] { didSet { savePending() } }
    private var lastBeat = Date.distantPast

    struct Pending: Codable {
        var last: Date          // when the newest business message arrived
        var handle: String
        var chatName: String?
        var tries: Int = 0      // failed sends so far
        var nextTry: Date? = nil
    }

    private init() { pending = loadPending() }

    private func savePending() {
        if let data = try? JSONEncoder().encode(pending) { defaults.set(data, forKey: "pending.v1") }
    }

    private func loadPending() -> [String: Pending] {
        guard let data = defaults.data(forKey: "pending.v1"),
              let p = try? JSONDecoder().decode([String: Pending].self, from: data) else { return [:] }
        return p
    }
    private let activeWindow: TimeInterval = 3 * 86400
    private var contactNames: [String: String] = [:]
    private var contactsLoaded = false

    var onStatus: ((String) -> Void)?
    private(set) var sentToday = 0
    private var sentDay = ""

    static let signal = try! NSRegularExpression(pattern:
        "\\b(book|booked|booking|quote|estimate|price|cost|how much|\\$\\s?\\d|\\d+\\s?(dollars|bucks)|tomorrow|today|tonight|" +
        "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu|thurs?|fri|sat|sun|next week|this week|" +
        "\\d{1,2}(:\\d{2})?\\s?(am|pm)|o'?clock|works|perfect|sounds good|see you|confirm|cancel|reschedule|rain|" +
        "windows?|gutters?|eaves|eavestroughs?|lawn|snow|plow|lights|pressure wash|clean)",
        options: [.caseInsensitive])

    private var lastRowID: Int64 {
        get { Int64(defaults.integer(forKey: "lastRowID")) }
        set { defaults.set(Int(newValue), forKey: "lastRowID") }
    }
    var paused: Bool {
        get { defaults.bool(forKey: "paused") }
        set { defaults.set(newValue, forKey: "paused") }
    }

    /// Called every 15 seconds.
    func tick() {
        guard Api.token != nil else { onStatus?("Not paired yet"); return }
        if paused { heartbeatIfDue(); onStatus?("Paused"); return }
        do {
            if lastRowID == 0 { lastRowID = try db.maxRowID() }   // start from now, never the past
            let fresh = try db.messages(after: lastRowID)
            if let last = fresh.last { lastRowID = last.rowid }
            for m in fresh where isBusiness(m) {
                pending[m.chatId] = Pending(last: Date(), handle: m.handle, chatName: m.chatName)
            }
            try flushQuiet()
            heartbeatIfDue(access: true)
            onStatus?(statusLine())
        } catch MessagesDB.Failure.noAccess {
            heartbeatIfDue(access: false)   // CrewDocket tells Sam's phone, once
            onStatus?("Needs Full Disk Access")
        } catch {
            onStatus?("Can't read Messages: \(error)")
        }
    }

    private func isBusiness(_ m: ChatMessage) -> Bool {
        let key = "active." + m.chatId
        let range = NSRange(m.text.startIndex..., in: m.text)
        let hit = Self.signal.firstMatch(in: m.text, range: range) != nil
        let active = Date().timeIntervalSince1970 - defaults.double(forKey: key) < activeWindow
        if hit { defaults.set(Date().timeIntervalSince1970, forKey: key) }
        return hit || active
    }

    private func flushQuiet() throws {
        let now = Date()
        for (chatId, p) in pending where now.timeIntervalSince(p.last) >= quietSeconds {
            if let next = p.nextTry, next > now { continue }
            let msgs = try db.recent(chatId: chatId, count: 8)
            guard !msgs.isEmpty else { pending.removeValue(forKey: chatId); continue }
            let title = name(chatName: p.chatName, handle: p.handle)
            let items: [[String: Any]] = msgs.map { m in
                ["app": "com.apple.MobileSMS", "title": title, "sender": m.fromMe ? "Me" : title,
                 "text": m.text, "me": m.fromMe, "ts": m.ts, "phone": p.handle]
            }
            let status = Api.send(items)
            switch status {
            case 200:
                pending.removeValue(forKey: chatId)
                countSent()
                lastBeat = now
            case 400, 401, 413:
                // Disconnected, or the server will never take this one: don't loop on it.
                pending.removeValue(forKey: chatId)
            default:
                // No network (just woke up, Wi-Fi dropping) or the server is busy:
                // keep it and try again, waiting longer each time, for up to a day.
                var q = p
                q.tries += 1
                if q.tries > 40 { pending.removeValue(forKey: chatId); continue }
                q.nextTry = now.addingTimeInterval(min(1800, 30 * pow(2, Double(min(q.tries, 6)))))
                pending[chatId] = q
            }
        }
    }

    /// An empty send every 10 minutes: CrewDocket marks the Mac as seen, so it
    /// can tell Sam when the listener has gone quiet (lid closed, asleep, off).
    private var lastAccess: Bool?
    private func heartbeatIfDue(access: Bool? = nil) {
        let now = Date()
        // Beat early when access changes, so the phone hears about it right away.
        let changed = access != nil && access != lastAccess
        guard changed || now.timeIntervalSince(lastBeat) >= heartbeatSeconds else { return }
        lastBeat = now
        if access != nil { lastAccess = access }
        Api.send([], access: access ?? lastAccess)
    }

    /// Run a check right away (after the Mac wakes) instead of waiting for the timer.
    func wake() {
        lastBeat = .distantPast
        tick()
    }

    private func countSent() {
        let day = ISO8601DateFormatter().string(from: Date()).prefix(10)
        if sentDay != day { sentDay = String(day); sentToday = 0 }
        sentToday += 1
    }

    private func statusLine() -> String {
        let waiting = pending.count
        var s = "Listening"
        if waiting > 0 { s += " · \(waiting) conversation\(waiting == 1 ? "" : "s") settling" }
        if sentToday > 0 { s += " · \(sentToday) checked today" }
        return s
    }

    // MARK: Contacts — show "Sarah Mitchell", not "+17055550144".

    func name(for m: ChatMessage) -> String { name(chatName: m.chatName, handle: m.handle) }

    func name(chatName: String?, handle: String) -> String {
        if let n = chatName { return n }
        loadContacts()
        let key = Self.phoneKey(handle)
        return contactNames[key] ?? contactNames[handle.lowercased()] ?? handle
    }

    static func phoneKey(_ s: String) -> String {
        let digits = s.filter(\.isNumber)
        return digits.count >= 10 ? String(digits.suffix(10)) : s.lowercased()
    }

    private func loadContacts() {
        guard !contactsLoaded else { return }
        contactsLoaded = true
        let store = CNContactStore()
        guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else { return }
        let keys = [CNContactGivenNameKey, CNContactFamilyNameKey, CNContactOrganizationNameKey,
                    CNContactPhoneNumbersKey, CNContactEmailAddressesKey] as [CNKeyDescriptor]
        try? store.enumerateContacts(with: CNContactFetchRequest(keysToFetch: keys)) { c, _ in
            var n = "\(c.givenName) \(c.familyName)".trimmingCharacters(in: .whitespaces)
            if n.isEmpty { n = c.organizationName }
            guard !n.isEmpty else { return }
            for p in c.phoneNumbers { self.contactNames[Self.phoneKey(p.value.stringValue)] = n }
            for e in c.emailAddresses { self.contactNames[(e.value as String).lowercased()] = n }
        }
    }

    func reloadContacts() { contactsLoaded = false; contactNames = [:] }
}
