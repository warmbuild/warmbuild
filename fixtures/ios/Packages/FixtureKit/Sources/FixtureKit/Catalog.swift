import Foundation

public enum Catalog {
    public static let stamp = BuildStamp.value

    public static func sample(count: Int = 24) -> [Measurement] {
        (0..<count).map { i in
            Measurement(id: i, name: "build \(i)", seconds: (0..<8).map { Double(($0 + 1) * (i + 3) % 97) })
        }
    }

    public static func summary(_ items: [Measurement]) -> String {
        let total = items.map(\.mean).reduce(0, +)
        return "\(items.count) builds, mean \(String(format: "%.1f", total / Double(max(items.count, 1)))) s"
    }
}
