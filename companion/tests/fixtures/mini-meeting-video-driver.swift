import ScreenCaptureKit

@main
enum MiniMeetingVideoContractTest {
  static func main() {
    precondition(MiniMeetingVideoSource(rawValue: "monitor") == .monitor)
    precondition(MiniMeetingVideoSource(rawValue: "window") == .window)
    precondition(MiniMeetingVideoSource(rawValue: "browser") == nil)
    precondition(MiniMeetingVideoSource(rawValue: "application") == nil)
    precondition(miniMeetingRequestedSource(nil) == .monitor)
    precondition(miniMeetingRequestedSource("window") == .window)
    precondition(miniMeetingRequestedSource("browser") == nil)

    if #available(macOS 14, *) {
      precondition(MiniMeetingVideoSource.monitor.pickerModes == [.singleDisplay])
      precondition(MiniMeetingVideoSource.window.pickerModes == [.singleWindow])
      precondition(MiniMeetingVideoSource.monitor.contentStyle == .display)
      precondition(MiniMeetingVideoSource.window.contentStyle == .window)
      precondition(miniMeetingVideoSource(for: .display) == .monitor)
      precondition(miniMeetingVideoSource(for: .window) == .window)
      precondition(miniMeetingVideoSource(for: .application) == nil)
      precondition(miniMeetingVideoSource(for: .none) == nil)
    }

    let base: Set<String> = ["action", "meeting", "capture"]
    let choose = miniMeetingMessageKeys(name: "meetingVideo", action: "choose")!
    precondition(choose.required == base)
    precondition(choose.allowed == base.union(["source"]))
    precondition(base.isSubset(of: choose.allowed))
    precondition(!choose.required.contains("source"), "an omitted source takes the native monitor default")

    for action in ["start", "stop"] {
      let contract = miniMeetingMessageKeys(name: "meetingVideo", action: action)!
      precondition(contract.allowed == base && contract.required == base)
      precondition(!contract.allowed.contains("source"))
    }
    let reveal = miniMeetingMessageKeys(name: "meetingFiles", action: "reveal")!
    precondition(reveal.required == base.union(["ext"]))
    precondition(reveal.allowed == reveal.required)
    precondition(miniMeetingMessageKeys(name: "meetingVideo", action: "unknown") == nil)
    precondition(miniMeetingMessageKeys(name: "other", action: "choose") == nil)
    print("PASS Mini meeting source preference, filter style and strict message keys")
  }
}
