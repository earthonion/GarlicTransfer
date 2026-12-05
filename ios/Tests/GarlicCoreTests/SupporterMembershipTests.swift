import XCTest
@testable import GarlicCore

final class SupporterMembershipTests:XCTestCase {
    func testPreviewPlans() {
        let now=Date(timeIntervalSince1970:1000000)
        let monthly=SupporterMembership.preview(plan:.monthly,days:18,now:now)
        XCTAssertEqual(monthly.daysRemaining(at:now),18)
        XCTAssertEqual(monthly.renewalLabel,"On")
        XCTAssertEqual(monthly.remainingFraction(at:now) ?? -1,0.6,accuracy:0.001)
        XCTAssertEqual(SupporterMembership.preview(plan:.oneTime,days:10,now:now).renewalLabel,"Not applicable")
        XCTAssertEqual(SupporterMembership.preview(plan:.canceled,days:10,now:now).renewalLabel,"Off")
        XCTAssertEqual(SupporterMembership.preview(plan:.unknown,days:10,now:now).renewalLabel,"Not verified")
        XCTAssertTrue(SupporterMembership.preview(plan:.monthly,days:0,now:now).expired(at:now))
    }
    func testUnknownMembershipDoesNotInventBillingData() {
        let membership=SupporterMembership(plan:.unknown,expiresAt:nil,automaticRenewal:nil)
        XCTAssertNil(membership.daysRemaining(at:Date()))
        XCTAssertNil(membership.remainingFraction(at:Date()))
        XCTAssertEqual(membership.renewalLabel,"Not verified")
    }
}
