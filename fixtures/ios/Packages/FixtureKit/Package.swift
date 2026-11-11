// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "FixtureKit",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "FixtureKit", targets: ["FixtureKit"])],
    targets: [
        .target(name: "FixtureMath"),
        .target(name: "FixtureKit", dependencies: ["FixtureMath"]),
    ]
)
