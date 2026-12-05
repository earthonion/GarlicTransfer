import XCTest
@testable import GarlicCore

final class UploadCompletionTests:XCTestCase {
    private func classify(images:Int=8,bytes:UInt64=90243072,final:Bool=true,data:Bool=false,command:Bool=false,eof:Bool=true)->UploadCompletion {
        UploadCompletion.classify(sentImages:images,expectedImages:8,sentBytes:bytes,expectedBytes:90243072,finalSent:final,dataAcknowledged:data,commandAcknowledged:command,cleanDataEOF:eof)
    }
    func testObservedPS5Shutdown() {XCTAssertEqual(classify(command:true),.acknowledged)}
    func testDataAcknowledgement() {XCTAssertEqual(classify(data:true,eof:false),.acknowledged)}
    func testBareEOF() {XCTAssertEqual(classify(),.unacknowledged)}
    func testUnexpectedClosure() {XCTAssertEqual(classify(command:true,eof:false),.unacknowledged)}
    func testPartialPayload() {
        XCTAssertEqual(classify(images:7,command:true),.interrupted)
        XCTAssertEqual(classify(bytes:90243071,command:true),.interrupted)
        XCTAssertEqual(classify(final:false,command:true),.interrupted)
    }
}
