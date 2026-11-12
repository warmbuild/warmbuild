// Crashes on purpose: settle() reads past the end of the entries, a few calls deep, so the crash
// report's top frames below Swift's fatal error are this file's functions with their lines.
struct Ledger {
    var entries: [Int]

    static let sample = Ledger(entries: [3, 5, 8])

    func settle() {
        print("settled \(total(upTo: entries.count + 1))")
    }

    func total(upTo count: Int) -> Int {
        (0..<count).reduce(0) { sum, index in sum + entry(at: index) }
    }

    func entry(at index: Int) -> Int {
        entries[index]
    }
}
