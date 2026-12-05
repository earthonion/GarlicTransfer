import XCTest
@testable import GarlicCore

final class PSNAccountsTests: XCTestCase {
    func testSaveSelectAndRoundtrip() throws {
        var store = PSNAccounts()
        try store.save(name:"  Main  ",accountID:" ABCDEF0123456789 ")
        let id = try XCTUnwrap(store.accounts.first?.id)
        try store.select(id)
        XCTAssertEqual(try store.target(manual:""),"abcdef0123456789")
        XCTAssertEqual(store.accounts.first?.name,"Main")
        XCTAssertEqual(try JSONDecoder().decode(PSNAccounts.self,from:JSONEncoder().encode(store)),store)
    }
    func testManualAndExactBytes() throws {
        var store = PSNAccounts()
        try store.save(name:"Main",accountID:"0123456789abcdef")
        try store.select(nil)
        XCTAssertEqual(try store.target(manual:" EFCDAB8967452301 "),"efcdab8967452301")
        XCTAssertThrowsError(try store.target(manual:"bad"))
    }
    func testDuplicateAndInvalid() throws {
        var store = PSNAccounts()
        try store.save(name:"Main",accountID:"0123456789abcdef")
        let before = store
        XCTAssertThrowsError(try store.save(name:"main",accountID:"1111111111111111"))
        XCTAssertThrowsError(try store.save(name:"Other",accountID:"0123456789ABCDEF"))
        XCTAssertThrowsError(try store.save(name:"",accountID:"bad"))
        XCTAssertEqual(store,before)
    }
    func testEditAndRemoveSelection() throws {
        var store = PSNAccounts()
        try store.save(name:"First",accountID:"0123456789abcdef")
        let id = try XCTUnwrap(store.accounts.first?.id)
        try store.select(id)
        try store.save(id:id,name:"Renamed",accountID:"1111111111111111")
        XCTAssertEqual(store.selected?.name,"Renamed")
        XCTAssertEqual(try store.target(manual:""),"1111111111111111")
        store.remove(id)
        XCTAssertNil(store.selectedID)
        XCTAssertThrowsError(try store.target(manual:""))
    }
}

final class ConsoleAccountIdentityTests:XCTestCase {
    func testLocalUserIDFormats() {
        XCTAssertEqual(ConsoleAccountIdentity.localUserID("287454020"),"11223344")
        XCTAssertEqual(ConsoleAccountIdentity.localUserID("-1"),"ffffffff")
        XCTAssertEqual(ConsoleAccountIdentity.localUserID("4294967295"),"ffffffff")
        XCTAssertEqual(ConsoleAccountIdentity.localUserID("0x11223344"),"11223344")
        XCTAssertEqual(ConsoleAccountIdentity.localUserID("abcdef01"),"abcdef01")
        XCTAssertNil(ConsoleAccountIdentity.localUserID("invalid"))
        XCTAssertNil(ConsoleAccountIdentity.localUserID("4294967296"))
    }
    func testWorkerByteOrder() {
        XCTAssertEqual(ConsoleAccountIdentity.canonical(uuid:"0102030405060708",numeric:nil),"0102030405060708")
        XCTAssertEqual(ConsoleAccountIdentity.workerID(uuid:"0102030405060708",numeric:nil),"0807060504030201")
        XCTAssertEqual(ConsoleAccountIdentity.workerID(uuid:nil,numeric:"72623859790382856"),"0807060504030201")
        XCTAssertEqual(ConsoleAccountIdentity.workerID(uuid:nil,numeric:"-1"),"ffffffffffffffff")
        XCTAssertEqual(ConsoleAccountIdentity.workerID(uuid:"0000000000000000",numeric:"1"),"0100000000000000")
        XCTAssertNil(ConsoleAccountIdentity.workerID(uuid:"0000000000000000",numeric:"0"))
        XCTAssertNil(ConsoleAccountIdentity.workerID(uuid:"invalid",numeric:nil))
    }
}
