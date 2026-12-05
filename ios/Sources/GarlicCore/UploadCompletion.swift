import Foundation

/// Classifies transport completion without guessing whether the game accepted the saves.
public enum UploadCompletion: Equatable, Sendable {
    case acknowledged, unacknowledged, interrupted

    public static func classify(sentImages:Int,expectedImages:Int,sentBytes:UInt64,expectedBytes:UInt64,finalSent:Bool,dataAcknowledged:Bool,commandAcknowledged:Bool,cleanDataEOF:Bool)->Self {
        guard expectedImages>0,expectedBytes>0,sentImages==expectedImages,sentBytes==expectedBytes,finalSent else{return .interrupted}
        if dataAcknowledged || (commandAcknowledged && cleanDataEOF) {return .acknowledged}
        return .unacknowledged
    }
}
