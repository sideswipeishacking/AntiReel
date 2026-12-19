import AVFoundation
import ExpoModulesCore
import UIKit

/**
 * JS API: `AntiReelVolume` (modules/antireel-volume/index.ts). Reports every change of the phone's
 * volume (the volume buttons, Control Center, headphones) as onVolumeChange { volume: 0...1 }.
 *
 * iOS reports the volume only while the app's audio session is active, so listening activates it,
 * as an ambient session that mixes with other apps' audio: music from another app keeps playing,
 * and the session itself plays nothing. iOS ends the session for a call or another app's
 * interruption; it is started again afterwards and when the app comes back to the foreground.
 */
public final class AntiReelVolumeModule: Module {
  private var volumeObservation: NSKeyValueObservation?
  private var notificationObservers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("AntiReelVolume")

    Events("onVolumeChange")

    OnStartObserving("onVolumeChange") {
      DispatchQueue.main.async {
        self.startObserving()
      }
    }

    OnStopObserving("onVolumeChange") {
      DispatchQueue.main.async {
        self.stopObserving()
      }
    }

    OnDestroy {
      self.stopObserving()
    }
  }

  private func startObserving() {
    if volumeObservation != nil {
      return
    }
    let session = AVAudioSession.sharedInstance()
    activate(session)
    volumeObservation = session.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
      guard let volume = change.newValue else {
        return
      }
      self?.sendEvent("onVolumeChange", ["volume": Double(volume)])
    }
    let center = NotificationCenter.default
    notificationObservers = [
      center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
        self?.activate(AVAudioSession.sharedInstance())
      },
      center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] notification in
        guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
          AVAudioSession.InterruptionType(rawValue: raw) == .ended else {
          return
        }
        self?.activate(AVAudioSession.sharedInstance())
      }
    ]
  }

  private func stopObserving() {
    volumeObservation?.invalidate()
    volumeObservation = nil
    for observer in notificationObservers {
      NotificationCenter.default.removeObserver(observer)
    }
    notificationObservers = []
  }

  private func activate(_ session: AVAudioSession) {
    do {
      try session.setCategory(.ambient, mode: .default, options: [.mixWithOthers])
      try session.setActive(true)
    } catch {
      // Another app holds the audio (a call, for example): tried again when it ends.
    }
  }
}
