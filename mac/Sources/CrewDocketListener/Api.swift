import Foundation

/// Talks to app.crewdocket.com (the same endpoints the Android listener uses).
enum Api {
    private static let base = "https://app.crewdocket.com/api/ambient"
    private static let d = UserDefaults.standard

    static var token: String? { d.string(forKey: "token") }
    static var business: String? { d.string(forKey: "business") }

    static func forget() {
        d.removeObject(forKey: "token")
        d.removeObject(forKey: "business")
    }

    /// Swaps the 8-character code from CrewDocket for this Mac's token. Returns an error message or nil.
    static func pair(code: String) -> String? {
        let host = Host.current().localizedName ?? "Mac"
        let (status, body) = post("\(base)/claim", ["code": code, "label": host], token: nil)
        guard status == 200, let t = body["token"] as? String else {
            return (body["error"] as? String) ?? "Couldn't pair. Check the code and try again."
        }
        d.set(t, forKey: "token")
        d.set(body["business"] as? String ?? "your business", forKey: "business")
        return nil
    }

    /// Sends one conversation's recent messages. Returns the HTTP status (401 = disconnected).
    @discardableResult
    static func send(_ items: [[String: Any]]) -> Int {
        guard let t = token else { return 401 }
        let (status, _) = post("\(base)/ingest", ["items": items], token: t)
        if status == 401 { forget() }
        return status
    }

    /// The 15-minute check-in: no messages, just how the listener is doing.
    /// CrewDocket pushes the owner if these stop or say Messages can't be read.
    @discardableResult
    static func beat(health: String) -> Int {
        guard let t = token else { return 401 }
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? ""
        let (status, _) = post("\(base)/ingest", ["items": [Any](), "beat": ["health": health, "version": version]], token: t)
        if status == 401 { forget() }
        return status
    }

    private static func post(_ url: String, _ json: [String: Any], token: String?) -> (Int, [String: Any]) {
        guard let u = URL(string: url), let data = try? JSONSerialization.data(withJSONObject: json) else { return (0, [:]) }
        var req = URLRequest(url: u, timeoutInterval: 45)
        req.httpMethod = "POST"
        req.httpBody = data
        req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        if let token { req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        let sem = DispatchSemaphore(value: 0)
        var result: (Int, [String: Any]) = (0, ["error": "No connection. Try again."])
        URLSession.shared.dataTask(with: req) { body, resp, _ in
            let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let obj = (body.flatMap { try? JSONSerialization.jsonObject(with: $0) } as? [String: Any]) ?? [:]
            result = (status, obj)
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 50)
        return result
    }
}
