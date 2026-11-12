import FixtureKit
import SwiftUI

struct ContentView: View {
    @State private var items = Catalog.sample()

    var body: some View {
        NavigationStack {
            List(items) { item in
                HStack {
                    Image("Badge\(String(format: "%02d", item.id % 12 + 1))").resizable().frame(width: 24, height: 24)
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
