import Foundation
import GarlicCore

enum GameTitles {
    static let index:GameTitleIndex = {
        let url=Bundle.main.url(forResource:"PS5Names",withExtension:"tsv")
        let text=url.flatMap{try? String(contentsOf:$0,encoding:.utf8)} ?? ""
        return GameTitleIndex(tsv:text)
    }()
    static func name(_ id:String)->String {index.name(for:id) ?? "Unknown game"}
}
