import Foundation

/// Console metadata uses numeric (big-endian hex) identity, while the
/// PS5 worker and SFO account fields use the reversed byte representation.
public enum ConsoleAccountIdentity {
    /// SQLite catalogues may store a local user ID as a signed integer or decimal text.
    public static func localUserID(_ text:String)->String? {
        let text=text.trimmingCharacters(in:.whitespacesAndNewlines)
        let value:UInt32
        if let signed=Int32(text) {value=UInt32(bitPattern:signed)}
        else if let unsigned=UInt32(text) {value=unsigned}
        else if text.lowercased().hasPrefix("0x"),let hex=UInt32(text.dropFirst(2),radix:16) {value=hex}
        else if text.utf8.count==8,let hex=UInt32(text,radix:16) {value=hex}
        else {return nil}
        return String(format:"%08x",value)
    }
    public static func canonical(uuid:String?,numeric:String?) -> String? {
        if let uuid, AccountID.valid(uuid), uuid != "0000000000000000" {
            return uuid.lowercased()
        }
        guard let numeric else {return nil}
        let value:UInt64
        if let signed=Int64(numeric) {value=UInt64(bitPattern:signed)}
        else if let unsigned=UInt64(numeric) {value=unsigned}
        else {return nil}
        guard value != 0 else {return nil}
        return String(format:"%016llx",value)
    }
    public static func workerID(uuid:String?,numeric:String?) -> String? {
        canonical(uuid:uuid,numeric:numeric).flatMap {AccountID.reversed($0)}
    }
}

public struct SavedPSNAccount: Codable, Equatable, Identifiable, Sendable {
    public let id: UUID
    public let name: String
    public let accountID: String
    public init(id: UUID = UUID(), name: String, accountID: String) {
        self.id = id; self.name = name; self.accountID = accountID
    }
}
public struct PSNAccounts: Codable, Equatable, Sendable {
    public private(set) var accounts: [SavedPSNAccount] = []
    public private(set) var selectedID: UUID?
    public init() {}
    public mutating func save(id: UUID? = nil, name: String, accountID: String) throws {
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let hex = accountID.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !label.isEmpty, label.count <= 80 else { throw WorkerError.invalid("Enter an account name up to 80 characters.") }
        guard AccountID.valid(hex) else { throw WorkerError.invalid("Enter exactly 16 hexadecimal Account ID characters.") }
        guard !accounts.contains(where: { $0.id != id && $0.name.compare(label, options: [.caseInsensitive,.diacriticInsensitive]) == .orderedSame }) else {
            throw WorkerError.invalid("An account with this name already exists.")
        }
        guard !accounts.contains(where: { $0.id != id && $0.accountID == hex }) else { throw WorkerError.invalid("This Account ID is already saved.") }
        if let id {
            guard let index = accounts.firstIndex(where: { $0.id == id }) else { throw WorkerError.invalid("Account no longer exists.") }
            accounts[index] = SavedPSNAccount(id:id,name:label,accountID:hex)
        } else {
            accounts.append(SavedPSNAccount(name:label,accountID:hex))
        }
    }
    public mutating func select(_ id: UUID?) throws {
        if let id, !accounts.contains(where: { $0.id == id }) { throw WorkerError.invalid("Account no longer exists.") }
        selectedID = id
    }
    public mutating func remove(_ id: UUID) {
        accounts.removeAll { $0.id == id }
        if selectedID == id { selectedID = nil }
    }
    public var selected: SavedPSNAccount? { accounts.first { $0.id == selectedID } }
    public func target(manual: String) throws -> String {
        let value = selected?.accountID ?? manual.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard AccountID.valid(value) else { throw WorkerError.invalid("Choose a saved account or enter a valid 16-character hexadecimal Account ID.") }
        return value
    }
}
