package pl.myatmos.remote

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.media.app.NotificationCompat.MediaStyle

/**
 * Foreground media playback service that keeps AntSonic 3D (Spotify, YouTube, YouTube Music,
 * Local MP3/MP4, and .myatmos movies) playing spatially when the phone screen is turned off.
 * Holds PARTIAL_WAKE_LOCK, WifiLock, AudioFocus, NativeSpatialDsp, and Lockscreen MediaSession.
 */
class AntSonicPlaybackService : Service() {

    companion object {
        const val CHANNEL_ID = "antsonic_spatial_playback"
        const val NOTIFICATION_ID = 51201

        const val ACTION_START_OR_UPDATE = "pl.myatmos.remote.action.START_OR_UPDATE"
        const val ACTION_APPLY_SPATIAL = "pl.myatmos.remote.action.APPLY_SPATIAL"
        const val ACTION_PLAY_PAUSE = "pl.myatmos.remote.action.PLAY_PAUSE"
        const val ACTION_NEXT = "pl.myatmos.remote.action.NEXT"
        const val ACTION_PREV = "pl.myatmos.remote.action.PREV"
        const val ACTION_STOP = "pl.myatmos.remote.action.STOP"

        const val EXTRA_TITLE = "extra_title"
        const val EXTRA_SUBTITLE = "extra_subtitle"
        const val EXTRA_PLAYING = "extra_playing"
        const val EXTRA_SPATIAL_JSON = "extra_spatial_json"

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var mediaControlListener: ((String) -> Unit)? = null

        @Volatile
        var activeDsp: NativeSpatialDsp? = null
            private set
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var mediaSession: MediaSessionCompat? = null
    private var audioManager: AudioManager? = null
    private var focusRequest: AudioFocusRequest? = null
    private var spatialDsp: NativeSpatialDsp? = null

    private var currentTitle: String = "AntSonic 3D"
    private var currentSubtitle: String = "Dźwięk przestrzenny 5.1.2 aktywny w tle"
    private var isPlaying: Boolean = true

    override fun onCreate() {
        super.onCreate()
        isRunning = true
        audioManager = getSystemService(Context.AUDIO_SERVICE) as? AudioManager
        createNotificationChannel()
        initMediaSession()
        acquireLocks()
        requestAudioFocus()
        spatialDsp = NativeSpatialDsp(applicationContext).also {
            it.initIfNeeded()
            activeDsp = it
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                mediaControlListener?.invoke("stop")
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_PLAY_PAUSE -> {
                isPlaying = !isPlaying
                mediaControlListener?.invoke("playPause")
                updateSessionAndNotification()
                return START_STICKY
            }
            ACTION_NEXT -> {
                mediaControlListener?.invoke("next")
                return START_STICKY
            }
            ACTION_PREV -> {
                mediaControlListener?.invoke("prev")
                return START_STICKY
            }
            ACTION_APPLY_SPATIAL -> {
                val json = intent.getStringExtra(EXTRA_SPATIAL_JSON)
                if (!json.isNullOrBlank()) {
                    spatialDsp?.applyConfigFromJson(json)
                }
                ensureForeground()
                return START_STICKY
            }
            else -> {
                intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() }?.let { currentTitle = it }
                intent?.getStringExtra(EXTRA_SUBTITLE)?.takeIf { it.isNotBlank() }?.let { currentSubtitle = it }
                if (intent?.hasExtra(EXTRA_PLAYING) == true) {
                    isPlaying = intent.getBooleanExtra(EXTRA_PLAYING, true)
                }
                intent?.getStringExtra(EXTRA_SPATIAL_JSON)?.takeIf { it.isNotBlank() }?.let {
                    spatialDsp?.applyConfigFromJson(it)
                }
                ensureForeground()
                updateSessionAndNotification()
                return START_STICKY
            }
        }
    }

    private fun ensureForeground() {
        val notification = buildNotification()
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(
                    this,
                    NOTIFICATION_ID,
                    notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                )
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Throwable) {
            try {
                startForeground(NOTIFICATION_ID, notification)
            } catch (_: Throwable) {}
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            val ch = NotificationChannel(
                CHANNEL_ID,
                "AntSonic 3D — Odtwarzanie w tle",
                NotificationManager.IMPORTANCE_LOW
            ).apply {
                description = "Utrzymuje Spotify, YouTube i dźwięk przestrzenny 5.1.2 przy zgaszonym ekranie"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun initMediaSession() {
        mediaSession = MediaSessionCompat(this, "AntSonic3DMediaSession").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() {
                    isPlaying = true
                    mediaControlListener?.invoke("play")
                    updateSessionAndNotification()
                }
                override fun onPause() {
                    isPlaying = false
                    mediaControlListener?.invoke("pause")
                    updateSessionAndNotification()
                }
                override fun onSkipToNext() {
                    mediaControlListener?.invoke("next")
                }
                override fun onSkipToPrevious() {
                    mediaControlListener?.invoke("prev")
                }
                override fun onStop() {
                    mediaControlListener?.invoke("stop")
                    stopSelf()
                }
            })
            isActive = true
        }
    }

    private fun updateSessionAndNotification() {
        val state = if (isPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
            PlaybackStateCompat.ACTION_STOP

        mediaSession?.setPlaybackState(
            PlaybackStateCompat.Builder()
                .setActions(actions)
                .setState(state, PlaybackStateCompat.PLAYBACK_POSITION_UNKNOWN, 1.0f)
                .build()
        )
        mediaSession?.setMetadata(
            MediaMetadataCompat.Builder()
                .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentTitle)
                .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentSubtitle)
                .build()
        )

        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        nm.notify(NOTIFICATION_ID, buildNotification())
    }

    private fun servicePendingIntent(action: String, reqCode: Int): PendingIntent {
        val i = Intent(this, AntSonicPlaybackService::class.java).apply { this.action = action }
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        return PendingIntent.getService(this, reqCode, i, flags)
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPi = PendingIntent.getActivity(
            this,
            100,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val playPauseIcon = if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val playPauseLabel = if (isPlaying) "Pauza" else "Odtwórz"

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentTitle)
            .setContentText(currentSubtitle)
            .setContentIntent(contentPi)
            .setOngoing(isPlaying)
            .setSilent(true)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .addAction(android.R.drawable.ic_media_previous, "Poprzedni", servicePendingIntent(ACTION_PREV, 1))
            .addAction(playPauseIcon, playPauseLabel, servicePendingIntent(ACTION_PLAY_PAUSE, 2))
            .addAction(android.R.drawable.ic_media_next, "Następny", servicePendingIntent(ACTION_NEXT, 3))
            .addAction(android.R.drawable.ic_menu_close_clear_cancel, "Zatrzymaj", servicePendingIntent(ACTION_STOP, 4))
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession?.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
            .build()
    }

    private fun acquireLocks() {
        try {
            val pm = getSystemService(Context.POWER_SERVICE) as? PowerManager
            wakeLock = pm?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AntSonic:SpatialAudioWakeLock")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {}

        try {
            val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
            val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                WifiManager.WIFI_MODE_FULL_LOW_LATENCY
            } else {
                @Suppress("DEPRECATION")
                WifiManager.WIFI_MODE_FULL_HIGH_PERF
            }
            wifiLock = wm?.createWifiLock(mode, "AntSonic:SpatialAudioWifiLock")?.apply {
                setReferenceCounted(false)
                acquire()
            }
        } catch (_: Throwable) {}
    }

    private fun requestAudioFocus() {
        val am = audioManager ?: return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_MEDIA)
                            .setContentType(AudioAttributes.CONTENT_TYPE_MUSIC)
                            .build()
                    )
                    .setAcceptsDelayedFocusGain(true)
                    .setOnAudioFocusChangeListener { change ->
                        if (change == AudioManager.AUDIOFOCUS_LOSS) {
                            mediaControlListener?.invoke("pause")
                        }
                    }
                    .build()
                focusRequest = req
                am.requestAudioFocus(req)
            }
        } catch (_: Throwable) {}
    }

    override fun onDestroy() {
        isRunning = false
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                focusRequest?.let { audioManager?.abandonAudioFocusRequest(it) }
            }
        } catch (_: Throwable) {}
        try {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        } catch (_: Throwable) {}
        try {
            if (wifiLock?.isHeld == true) wifiLock?.release()
        } catch (_: Throwable) {}
        try {
            mediaSession?.isActive = false
            mediaSession?.release()
        } catch (_: Throwable) {}
        spatialDsp?.release()
        spatialDsp = null
        activeDsp = null
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
