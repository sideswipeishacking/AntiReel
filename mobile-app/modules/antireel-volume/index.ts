import { NativeModule, requireOptionalNativeModule } from 'expo';

type AntiReelVolumeEvents = {
  /**
   * The phone's volume changed: a volume button, Control Center, headphones. volume is 0..1.
   * Not reported when nothing changes, such as volume up at full volume.
   */
  onVolumeChange(event: { volume: number }): void;
};

/**
 * The phone's volume buttons (ios/AntiReelVolumeModule.swift, android/.../AntiReelVolumeModule.kt).
 * The app listens for as long as it shows Instagram and turns the videos' sound on at a press, as
 * Instagram's own app does. Null in builds made before the module existed (Android 1.0.0, iOS 1.0.0),
 * which still get the app's over-the-air updates: there the buttons only change the volume.
 */
declare class AntiReelVolumeModule extends NativeModule<AntiReelVolumeEvents> {}

export const AntiReelVolume = requireOptionalNativeModule<AntiReelVolumeModule>('AntiReelVolume');
