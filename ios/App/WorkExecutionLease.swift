import UIKit
import BackgroundTasks
import Foundation

@MainActor final class WorkExecutionLease {
    private var shortTask:UIBackgroundTaskIdentifier = .invalid
    private var token:UUID?
    private var continued:BGTask?
    private var identifier:String?
    private var onExpire:((Bool)->Void)?
    private var onStatus:((String)->Void)?
    private var counts:(Int,Int)=(0,0)
    private var detail="Working"
    private var lastUpdate=Date.distantPast

    func start(onStatus:@escaping(String)->Void,onExpire:@escaping(Bool)->Void) {
        finish(success:false)
        let current=UUID()
        token=current;self.onStatus=onStatus;self.onExpire=onExpire
        counts=(0,0);detail="Working";lastUpdate = .distantPast
        shortTask=UIApplication.shared.beginBackgroundTask(withName:"GarlicTransfer active work"){[weak self] in
            Task { @MainActor in
                guard let self,self.token==current else{return}
                self.endShort()
                if self.continued==nil {self.onExpire?(false)}
            }
        }
        onStatus(shortTask == .invalid ? "Extra background time unavailable" : "Requested additional background execution time")
        #if compiler(>=6.2)
        if #available(iOS 26.0,*) {
            startContinued(current)
        }
        #endif
    }
    private func endShort() {
        guard shortTask != .invalid else{return}
        UIApplication.shared.endBackgroundTask(shortTask);shortTask = .invalid
    }
    #if compiler(>=6.2)
    @available(iOS 26.0,*) private func startContinued(_ current:UUID) {
        guard let bundle=Bundle.main.bundleIdentifier else{return}
        let prefix=bundle+".work."
        let permitted=Bundle.main.object(forInfoDictionaryKey:"BGTaskSchedulerPermittedIdentifiers") as? [String] ?? []
        guard permitted.contains(prefix+"*") else {
            onStatus?("Continued processing unavailable for this signing identifier, using standard background time.")
            return
        }
        let id=prefix+current.uuidString
        let registered=BGTaskScheduler.shared.register(forTaskWithIdentifier:id,using:nil){[weak self] task in
            Task { @MainActor in
                guard let self,self.token==current,let active=task as? BGContinuedProcessingTask else {
                    task.setTaskCompleted(success:false);return
                }
                self.continued=active
                active.expirationHandler={[weak self] in
                    Task { @MainActor in
                        guard let self,self.token==current else{return}
                        self.onExpire?(true)
                        self.finish(success:false)
                    }
                }
                self.applyContinuedProgress()
                self.endShort()
                self.onStatus?("iOS continued processing active")
            }
        }
        guard registered else {onStatus?("Continued processing registration unavailable");return}
        let request=BGContinuedProcessingTaskRequest(identifier:id,title:"GarlicTransfer",subtitle:"Active save operation")
        request.strategy = .fail
        do {
            try BGTaskScheduler.shared.submit(request)
            identifier=id
        } catch {onStatus?("Continued processing unavailable, using standard background time: \(error.localizedDescription)")}
    }
    @available(iOS 26.0,*) private func applyContinuedProgress() {
        guard let active=continued as? BGContinuedProcessingTask else{return}
        if counts.1>0 {
            active.progress.totalUnitCount=Int64(counts.1)
            active.progress.completedUnitCount=Int64(min(counts.0,counts.1))
        }
        active.updateTitle("GarlicTransfer",subtitle:String(detail.prefix(100)))
    }
    #endif
    func progress(done:Int,total:Int,subtitle:String) {
        counts=(max(0,done),max(0,total));detail=subtitle
        #if compiler(>=6.2)
        if #available(iOS 26.0,*) {applyContinuedProgress()}
        #endif
    }
    func subtitle(_ value:String) {
        detail=value
        guard Date().timeIntervalSince(lastUpdate)>=1 else{return}
        lastUpdate=Date()
        #if compiler(>=6.2)
        if #available(iOS 26.0,*) {applyContinuedProgress()}
        #endif
    }
    func finish(success:Bool) {
        token=nil
        if let task=continued {
            task.expirationHandler=nil
            task.setTaskCompleted(success:success)
        }
        continued=nil
        if let id=identifier {BGTaskScheduler.shared.cancel(taskRequestWithIdentifier:id)}
        identifier=nil
        endShort()
        onExpire=nil;onStatus=nil
    }
}
