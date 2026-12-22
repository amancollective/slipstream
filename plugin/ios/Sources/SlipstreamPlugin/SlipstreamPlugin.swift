import Foundation
import Capacitor

/// The native part of Slipstream on iOS. It keeps track of which downloaded
/// version should load, tells Capacitor which folder to serve, and rolls back
/// to the last version that worked if a new one doesn't call ready() in time.
/// Downloading, checking and unpacking happen in JavaScript (src/core.js).
@objc(SlipstreamPlugin)
public class SlipstreamPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "SlipstreamPlugin"
    public let jsName = "Slipstream"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getState", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setNext", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "confirm", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "reset", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "clearRolledBack", returnType: CAPPluginReturnPromise)
    ]

    private let defaults = UserDefaults.standard
    private let key = "slipstream.state"
    private var timer: Timer?

    // Capacitor only serves downloaded folders from Library/NoCloud/ionic_built_snapshots.
    private var baseURL: URL {
        FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("NoCloud/ionic_built_snapshots", isDirectory: true)
    }

    private func readState() -> [String: Any] { defaults.dictionary(forKey: key) ?? [:] }
    private func writeState(_ s: [String: Any]) { defaults.set(s, forKey: key) }

    /// The path Capacitor loads on the next launch: a downloaded folder, or "public" for the built-in files.
    private func persistServerPath(_ name: String?) {
        if let name = name {
            KeyValueStore.standard["serverBasePath"] = baseURL.appendingPathComponent(name).path
        } else {
            KeyValueStore.standard["serverBasePath"] = "public"
        }
    }

    override public func load() {
        var s = readState()
        if s["deviceId"] == nil { s["deviceId"] = UUID().uuidString.lowercased(); writeState(s) }
        guard s["pending"] != nil else { return }
        let attempts = s["attempts"] as? Int ?? 0
        if attempts >= 1 {
            // The last launch on this version never said it was ready.
            rollBack(reloadNow: true)
            return
        }
        s["attempts"] = attempts + 1
        writeState(s)
        let timeout = Double(getConfig().getInt("readyTimeout", 10000)) / 1000.0
        DispatchQueue.main.async {
            self.timer = Timer.scheduledTimer(withTimeInterval: timeout, repeats: false) { [weak self] _ in
                guard let self = self else { return }
                if self.readState()["pending"] != nil { self.rollBack(reloadNow: true) }
            }
        }
    }

    private func rollBack(reloadNow: Bool) {
        var s = readState()
        guard let pending = s["pending"] as? [String: Any] else { return }
        s["rolledBack"] = ["bundle": pending["bundle"] ?? "", "version": pending["version"] ?? ""]
        s.removeValue(forKey: "pending")
        s["attempts"] = 0
        writeState(s)
        let current = s["current"] as? [String: Any]
        let name = current?["name"] as? String
        persistServerPath(name)
        if reloadNow {
            DispatchQueue.main.async {
                let path = name.map { self.baseURL.appendingPathComponent($0).path } ?? "public"
                (self.bridge?.viewController as? CAPBridgeViewController)?.setServerBasePath(path: path)
            }
        }
    }

    @objc func getState(_ call: CAPPluginCall) {
        let s = readState()
        let cfg = getConfig()
        call.resolve([
            "deviceId": s["deviceId"] ?? "",
            "platform": "ios",
            "nativeVersion": Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "",
            "current": s["current"] ?? NSNull(),
            "pending": s["pending"] ?? NSNull(),
            "rolledBack": s["rolledBack"] ?? NSNull(),
            "directory": "LIBRARY",
            "base": "NoCloud/ionic_built_snapshots",
            "config": [
                "server": cfg.getString("server") ?? "",
                "app": cfg.getString("app") ?? "",
                "channel": cfg.getString("channel") ?? "production",
                "publicKey": cfg.getString("publicKey") ?? ""
            ]
        ])
    }

    @objc func setNext(_ call: CAPPluginCall) {
        guard let name = call.getString("name"), name.hasPrefix("ss-"), !name.contains("/"),
              let bundle = call.getString("bundle"), let version = call.getString("version") else {
            call.reject("setNext needs name, bundle and version"); return
        }
        guard FileManager.default.fileExists(atPath: baseURL.appendingPathComponent(name).appendingPathComponent("index.html").path) else {
            call.reject("The downloaded version has no index.html"); return
        }
        var s = readState()
        s["pending"] = ["name": name, "bundle": bundle, "version": version]
        s["attempts"] = 0
        writeState(s)
        persistServerPath(name)
        call.resolve()
    }

    @objc func confirm(_ call: CAPPluginCall) {
        var s = readState()
        guard let pending = s["pending"] as? [String: Any], (s["attempts"] as? Int ?? 0) >= 1 else {
            call.resolve(["applied": NSNull()]); return
        }
        timer?.invalidate()
        s["current"] = pending
        s.removeValue(forKey: "pending")
        s["attempts"] = 0
        writeState(s)
        call.resolve(["applied": pending])
    }

    @objc func reset(_ call: CAPPluginCall) {
        var s = readState()
        s.removeValue(forKey: "current")
        s.removeValue(forKey: "pending")
        s["attempts"] = 0
        writeState(s)
        persistServerPath(nil)
        call.resolve()
    }

    @objc func clearRolledBack(_ call: CAPPluginCall) {
        var s = readState()
        s.removeValue(forKey: "rolledBack")
        writeState(s)
        call.resolve()
    }
}
