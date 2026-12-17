import AppKit
import Contacts
import ServiceManagement

/// CrewDocket Listener for Mac: a menu-bar app. Reads Messages on this Mac and
/// sends business conversations to CrewDocket, which asks on your phone before
/// anything is booked. Nothing is ever sent to a customer.
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var item: NSStatusItem!
    private let statusRow = NSMenuItem(title: "Starting…", action: nil, keyEquivalent: "")
    private let pairRow = NSMenuItem(title: "", action: #selector(pairOrDisconnect), keyEquivalent: "")
    private let pauseRow = NSMenuItem(title: "", action: #selector(togglePause), keyEquivalent: "")
    private let work = DispatchQueue(label: "listener")
    private var timer: Timer?

    func applicationDidFinishLaunching(_ n: Notification) {
        item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.image = NSImage(systemSymbolName: "text.bubble", accessibilityDescription: "CrewDocket Listener")
        let menu = NSMenu()
        statusRow.isEnabled = false
        menu.addItem(statusRow)
        menu.addItem(.separator())
        pairRow.target = self; menu.addItem(pairRow)
        pauseRow.target = self; menu.addItem(pauseRow)
        let fda = NSMenuItem(title: "Allow reading Messages…", action: #selector(openFullDisk), keyEquivalent: "")
        fda.target = self; menu.addItem(fda)
        let contacts = NSMenuItem(title: "Use names from Contacts", action: #selector(askContacts), keyEquivalent: "")
        contacts.target = self; menu.addItem(contacts)
        let open = NSMenuItem(title: "Open CrewDocket", action: #selector(openApp), keyEquivalent: "")
        open.target = self; menu.addItem(open)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Quit", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        item.menu = menu

        try? SMAppService.mainApp.register()   // start at login
        Engine.shared.onStatus = { [weak self] s in DispatchQueue.main.async { self?.refresh(s) } }
        refresh("Starting…")
        timer = Timer.scheduledTimer(withTimeInterval: 15, repeats: true) { [weak self] _ in self?.work.async { Engine.shared.tick() } }
        work.async { Engine.shared.tick() }
        // After sleep, catch up at once (and tell CrewDocket the Mac is back)
        // instead of waiting for the next 15-second tick.
        NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: nil) { [weak self] _ in
            self?.work.asyncAfter(deadline: .now() + 5) { Engine.shared.wake() }
        }
        if Api.token == nil { DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.pairOrDisconnect() } }
    }

    private func refresh(_ status: String) {
        statusRow.title = Api.business.map { "\($0): \(status)" } ?? status
        pairRow.title = Api.token == nil ? "Pair with CrewDocket…" : "Disconnect"
        pauseRow.title = Engine.shared.paused ? "Resume listening" : "Pause listening"
        pauseRow.isHidden = Api.token == nil
        let warn = status.hasPrefix("Needs") || status.hasPrefix("Can't")
        item.button?.image = NSImage(systemSymbolName: warn ? "exclamationmark.bubble" : (Engine.shared.paused ? "bubble.left" : "text.bubble"),
                                     accessibilityDescription: "CrewDocket Listener")
    }

    @objc private func pairOrDisconnect() {
        NSApp.activate(ignoringOtherApps: true)
        if Api.token != nil {
            Api.forget(); refresh("Not paired yet"); return
        }
        let a = NSAlert()
        a.messageText = "Pair with CrewDocket"
        a.informativeText = "In CrewDocket, open the assistant and tap Get a pairing code. Type the 8 characters here."
        let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 220, height: 26))
        field.placeholderString = "8-character code"
        field.font = .monospacedSystemFont(ofSize: 16, weight: .medium)
        a.accessoryView = field
        a.addButton(withTitle: "Pair")
        a.addButton(withTitle: "Cancel")
        a.window.initialFirstResponder = field
        guard a.runModal() == .alertFirstButtonReturn else { return }
        let code = field.stringValue.uppercased().filter { $0.isLetter || $0.isNumber }
        work.async {
            let err = Api.pair(code: code)
            DispatchQueue.main.async {
                if let err { let e = NSAlert(); e.messageText = "Didn't pair"; e.informativeText = err; e.runModal() }
                else { self.refresh("Paired. Listening from now on.") }
            }
            Engine.shared.tick()
        }
    }

    @objc private func togglePause() { Engine.shared.paused.toggle(); refresh(Engine.shared.paused ? "Paused" : "Listening") }

    @objc private func openFullDisk() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles")!)
    }

    @objc private func askContacts() {
        CNContactStore().requestAccess(for: .contacts) { _, _ in Engine.shared.reloadContacts() }
    }

    @objc private func openApp() {
        let local = URL(fileURLWithPath: "/Applications/CrewDocket.app")
        if FileManager.default.fileExists(atPath: local.path) { NSWorkspace.shared.open(local) }
        else { NSWorkspace.shared.open(URL(string: "https://app.crewdocket.com/#/tell")!) }
    }
}

Export.runIfAsked()
let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
