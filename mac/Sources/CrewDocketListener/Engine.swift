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
    private let db = MessagesDB()
    private let defaults = UserDefaults.standard
    private var pending: [String: (last: Date, chat: ChatMessage)] = [:]   // chatId → newest message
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

    private var lastBeat = Date.distantPast
    let beatSeconds: TimeInterval = 15 * 60

    /// Every 15 minutes, tell CrewDocket the listener is alive and how it is doing.
    private func beatIfDue(_ health: String) {
        guard Date().timeIntervalSince(lastBeat) >= beatSeconds else { return }
        lastBeat = Date()
        Api.beat(health: health)
    }

    /// Called every 15 seconds.
    func tick() {
        guard Api.token != nil else { onStatus?("Not paired yet"); return }
        if paused { onStatus?("Paused"); beatIfDue("paused"); return }
        do {
            if lastRowID == 0 { lastRowID = try db.maxRowID() }   // start from now, never the past
            let fresh = try db.messages(after: lastRowID)
            if let last = fresh.last { lastRowID = last.rowid }
            for m in fresh where isBusiness(m) {
                pending[m.chatId] = (Date(), m)
            }
            try flushQuiet()
            onStatus?(statusLine())
            beatIfDue("ok")
        } catch MessagesDB.Failure.noAccess {
            onStatus?("Needs Full Disk Access")
            beatIfDue("no-disk-access")
        } catch {
            onStatus?("Can't read Messages: \(error)")
            beatIfDue("error")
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
            pending.removeValue(forKey: chatId)
            let msgs = try db.recent(chatId: chatId, count: 8)
            guard !msgs.isEmpty else { continue }
            let title = name(for: p.chat)
            let items: [[String: Any]] = msgs.map { m in
                ["app": "com.apple.MobileSMS", "title": title, "sender": m.fromMe ? "Me" : title,
                 "text": m.text, "me": m.fromMe, "ts": m.ts, "phone": p.chat.handle]
            }
            let status = Api.send(items)
            if status == 200 { countSent() }
        }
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

    func name(for m: ChatMessage) -> String {
        if let n = m.chatName { return n }
        loadContacts()
        let key = Self.phoneKey(m.handle)
        return contactNames[key] ?? contactNames[m.handle.lowercased()] ?? m.handle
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
