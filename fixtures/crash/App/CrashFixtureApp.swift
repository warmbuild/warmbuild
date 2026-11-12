import SwiftUI

@main
struct CrashFixtureApp: App {
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 24) {
                Text("Crash fixture")
                Button("Crash") { Ledger.sample.settle() }
                    .accessibilityIdentifier("crash")
            }
        }
    }
}
