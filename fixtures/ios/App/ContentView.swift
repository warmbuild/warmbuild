import FixtureKit
import SwiftUI

struct ContentView: View {
    @State private var items = Catalog.sample()

    var body: some View {
        NavigationStack {
            List(items) { item in
                HStack {
                    Text(item.name)
                    Spacer()
                    Text(String(format: "%.1f s", item.mean)).monospacedDigit()
                }
            }
            .navigationTitle(Catalog.summary(items))
            .toolbar { Text(Catalog.stamp).font(.caption) }
        }
    }
}
