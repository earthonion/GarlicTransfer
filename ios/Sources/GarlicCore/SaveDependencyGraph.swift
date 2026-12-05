import Foundation

public enum SaveDependencyGraph {
    public struct Link:Sendable {
        public let id:UUID
        public let parent:UUID
        public init(id:UUID,parent:UUID){self.id=id;self.parent=parent}
    }
    public static func descendants(of root:UUID,links:[Link])->Set<UUID> {
        closure(of:[root],links:links).subtracting([root])
    }
    /// Include selected roots and their descendants, visiting each node once.
    public static func closure(of roots:Set<UUID>,links:[Link])->Set<UUID> {
        var children:[UUID:[UUID]]=[:]
        for link in links {children[link.parent,default:[]].append(link.id)}
        var seen=roots,pending=Array(roots)
        while let node=pending.popLast() {
            for child in children[node] ?? [] where seen.insert(child).inserted {pending.append(child)}
        }
        return seen
    }
}
