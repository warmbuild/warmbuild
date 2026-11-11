import FixtureMath

public struct Measurement: Hashable, Sendable, Identifiable {
    public let id: Int
    public let name: String
    public let seconds: [Double]

    public init(id: Int, name: String, seconds: [Double]) {
        self.id = id
        self.name = name
        self.seconds = seconds
    }

    public var mean: Double {
        seconds.withUnsafeBufferPointer { fixture_mean($0.baseAddress, UInt64($0.count)) }
    }

    public var fingerprint: UInt64 {
        var bytes = Array(name.utf8CString)
        return fixture_fnv1a(&bytes, UInt64(bytes.count - 1))
    }
}
