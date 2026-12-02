// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "CrewDocketListener",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(
            name: "CrewDocketListener",
            path: "Sources/CrewDocketListener",
            linkerSettings: [.linkedLibrary("sqlite3")]
        )
    ]
)
