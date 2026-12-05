import XCTest
@testable import GarlicCore

final class GarlicSavesAccountTests:XCTestCase {
    private func decode(_ text:String)throws->GarlicSavesAccount {
        try JSONDecoder().decode(GarlicSavesAccount.self,from:Data(text.utf8))
    }
    func testOwnerExample()throws {
        let account=try decode(#"{"username":"example","supporter":true,"supporter_until":"2026-12-21T00:00:00Z","subscription_type":"monthly","auto_renew":true,"next_renewal":"2026-12-21T00:00:00Z"}"#)
        let now=try XCTUnwrap(GarlicSavesAccount.date("2026-12-03T00:00:00Z"))
        XCTAssertTrue(account.activePriority(at:now))
        let membership=try XCTUnwrap(account.membership(at:now))
        XCTAssertEqual(membership.daysRemaining(at:now),18)
        XCTAssertEqual(membership.renewalLabel,"On")
        XCTAssertEqual(membership.nextRenewal,membership.expiresAt)
        XCTAssertNil(membership.remainingFraction(at:now))
        let expired=now.addingTimeInterval(30*86400)
        XCTAssertFalse(account.activePriority(at:expired))
        XCTAssertTrue(try XCTUnwrap(account.membership(at:expired)).expired(at:expired))
    }
    func testRegularAndNullableBilling()throws {
        let regular=try decode(#"{"username":"regular","supporter":false,"supporter_until":null,"subscription_type":null,"auto_renew":null,"next_renewal":null}"#)
        XCTAssertFalse(regular.activePriority())
        XCTAssertNil(regular.membership())
        let unknown=try decode(#"{"username":"priority","supporter":true,"supporter_until":null,"subscription_type":"monthly","auto_renew":null,"next_renewal":null}"#)
        XCTAssertTrue(unknown.activePriority())
        XCTAssertEqual(unknown.membership()?.renewalLabel,"Not verified")
        XCTAssertNil(unknown.membership()?.daysRemaining(at:Date()))
    }
    func testOneTimeAndCanceled()throws {
        let now=try XCTUnwrap(GarlicSavesAccount.date("2026-12-03T00:00:00Z"))
        let once=try decode(#"{"username":"one","supporter":true,"supporter_until":"2026-12-21T00:00:00.000Z","subscription_type":"one_time","auto_renew":false,"next_renewal":null}"#)
        XCTAssertEqual(once.membership(at:now)?.renewalLabel,"Not applicable")
        let canceled=try decode(#"{"username":"monthly","supporter":true,"supporter_until":"2026-12-21T00:00:00Z","subscription_type":"monthly","auto_renew":false,"next_renewal":null}"#)
        XCTAssertEqual(canceled.membership(at:now)?.renewalLabel,"Off")
        let malformed=try decode(#"{"username":"bad","supporter":true,"supporter_until":"bad"}"#)
        XCTAssertFalse(malformed.activePriority(at:now))
    }
}
