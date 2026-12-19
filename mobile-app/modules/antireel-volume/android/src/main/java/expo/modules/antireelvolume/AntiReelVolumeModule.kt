package expo.modules.antireelvolume

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * JS API: `AntiReelVolume` (typed in modules/antireel-volume/index.ts). Reports every change of the
 * media volume (the volume buttons) as onVolumeChange { volume: 0..1 }.
 *
 * While it listens, the volume buttons in the app set the media volume rather than the ringer's, as
 * in video apps (Android otherwise picks the ringer while nothing plays sound).
 */
class AntiReelVolumeModule : Module() {
  private var receiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("AntiReelVolume")

    Events("onVolumeChange")

    OnStartObserving("onVolumeChange") {
      startObserving()
    }

    OnStopObserving("onVolumeChange") {
      stopObserving()
    }

    OnDestroy {
      stopObserving()
    }
  }

  private fun startObserving() {
    if (receiver != null) return
    val context = appContext.reactContext ?: return
    val audio = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
    val listener = object : BroadcastReceiver() {
      override fun onReceive(received: Context?, intent: Intent?) {
        if (intent?.action != VOLUME_CHANGED_ACTION) return
        if (intent.getIntExtra(EXTRA_VOLUME_STREAM_TYPE, -1) != AudioManager.STREAM_MUSIC) return
        val max = audio.getStreamMaxVolume(AudioManager.STREAM_MUSIC)
        if (max <= 0) return
        val value = intent.getIntExtra(EXTRA_VOLUME_STREAM_VALUE, audio.getStreamVolume(AudioManager.STREAM_MUSIC))
        sendEvent("onVolumeChange", mapOf("volume" to value.toDouble() / max))
      }
    }
    // The system sends this broadcast. Exported, so it arrives whatever the Android version treats
    // as a system broadcast; anything another app could send through it only turns the sound on.
    ContextCompat.registerReceiver(context, listener, IntentFilter(VOLUME_CHANGED_ACTION), ContextCompat.RECEIVER_EXPORTED)
    receiver = listener
    useMediaVolumeKeys(true)
  }

  private fun stopObserving() {
    val listener = receiver ?: return
    receiver = null
    try {
      appContext.reactContext?.unregisterReceiver(listener)
    } catch (e: Exception) {
      // Already gone with the app's context.
    }
    useMediaVolumeKeys(false)
  }

  private fun useMediaVolumeKeys(media: Boolean) {
    val activity: Activity? = try {
      appContext.currentActivity
    } catch (e: Exception) {
      null // the module is already gone
    }
    if (activity == null) return
    Handler(Looper.getMainLooper()).post {
      activity.volumeControlStream = if (media) AudioManager.STREAM_MUSIC else AudioManager.USE_DEFAULT_STREAM_TYPE
    }
  }

  companion object {
    // Sent by Android's audio service on every volume change; not part of the public SDK constants.
    private const val VOLUME_CHANGED_ACTION = "android.media.VOLUME_CHANGED_ACTION"
    private const val EXTRA_VOLUME_STREAM_TYPE = "android.media.EXTRA_VOLUME_STREAM_TYPE"
    private const val EXTRA_VOLUME_STREAM_VALUE = "android.media.EXTRA_VOLUME_STREAM_VALUE"
  }
}
