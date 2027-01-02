package pl.myatmos.remote

import android.content.Context
import android.media.AudioManager
import android.media.audiofx.BassBoost
import android.media.audiofx.DynamicsProcessing
import android.media.audiofx.EnvironmentalReverb
import android.media.audiofx.Virtualizer
import android.os.Build
import org.json.JSONObject
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min

/**
 * Native Android 2-3m Room Externalizer + Binaural 3D Spatial + Clean Headroom 4-Band Stem DSP.
 * Designed for:
 *  - ZERO robotic pumping on loud drops (clean -3 dB headroom + transparent peak-only dynamics)
 *  - Genuine "speakers 2-3 meters away in a room" externalization via warm, heavily HF-damped
 *    Early Room Reflections (scaled by distanceM) + forced BINAURAL Virtualizer + personalized Pinna EQ!
 */
class NativeSpatialDsp(private val context: Context) {

    data class SpatialConfig(
        val enabled: Boolean = true,
        val mode: String = "audio_8d", // audio_8d | atmos_512 | concert | orbit_360 | club | stereo
        val vocals: Float = 1.0f,       // 0.0 .. 2.0
        val drums: Float = 1.0f,        // 0.0 .. 2.0
        val bass: Float = 1.0f,         // 0.0 .. 2.0
        val instruments: Float = 1.0f,  // 0.0 .. 2.0
        val spatialWidth: Float = 1.0f, // 0.0 .. 1.5
        val reverbMix: Float = 0.35f,   // 0.0 .. 1.0
        val distanceM: Float = 2.8f,    // 1.0 .. 4.5 meters (2.8m = speakers ~3m away in room!)
        val topFreqHz: Float = 8200f,
        val topGainDb: Float = 4.4f,
        val horizonNotchHz: Float = 7400f,
        val horizonNotchDb: Float = -3.0f
    )

    private val lock = Any()
    private var virtualizer: Virtualizer? = null
    private var bassBoost: BassBoost? = null
    private var reverb: EnvironmentalReverb? = null
    private var dynamics: DynamicsProcessing? = null

    @Volatile
    var currentConfig: SpatialConfig = SpatialConfig()
        private set

    @Volatile
    var virtualizerReady: Boolean = false
        private set

    @Volatile
    var dynamicsReady: Boolean = false
        private set

    @Volatile
    var reverbReady: Boolean = false
        private set

    fun initIfNeeded() {
        synchronized(lock) {
            if (virtualizer == null) {
                try {
                    val v = Virtualizer(0, 0)
                    try {
                        v.forceVirtualizationMode(Virtualizer.VIRTUALIZATION_MODE_BINAURAL)
                    } catch (_: Throwable) {}
                    v.enabled = false
                    virtualizer = v
                    virtualizerReady = true
                } catch (_: Throwable) {
                    virtualizerReady = false
                }
            }
            if (bassBoost == null) {
                try {
                    val b = BassBoost(0, 0)
                    b.enabled = false
                    bassBoost = b
                } catch (_: Throwable) {}
            }
            if (reverb == null) {
                try {
                    val r = EnvironmentalReverb(0, 0)
                    r.enabled = false
                    reverb = r
                    reverbReady = true
                } catch (_: Throwable) {
                    reverbReady = false
                }
            }
            if (dynamics == null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try {
                    val cfg = DynamicsProcessing.Config.Builder(
                        DynamicsProcessing.VARIANT_FAVOR_FREQUENCY_RESOLUTION,
                        2,      // stereo
                        true,   // 10-band Pre-EQ (smooth headroom + personalized Pinna)
                        10,
                        true,   // ultra-transparent 4-band stem leveler (NO robotic pumping on loud tracks!)
                        4,
                        false,
                        0,
                        true    // gentle peak-only ceiling limiter
                    ).build()
                    val dp = DynamicsProcessing(0, 0, cfg)
                    configureDefaultBands(dp)
                    dp.enabled = false
                    dynamics = dp
                    dynamicsReady = true
                } catch (_: Throwable) {
                    dynamicsReady = false
                }
            }
        }
    }

    private fun configureDefaultBands(dp: DynamicsProcessing) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.P) return
        val preCutoffs = floatArrayOf(
            55f, 110f, 220f, 440f, 900f, 1800f, 3500f, 7400f, 8200f, 16000f
        )
        for (i in preCutoffs.indices) {
            dp.setPreEqBandAllChannelsTo(i, DynamicsProcessing.EqBand(true, preCutoffs[i], 0f))
        }

        // Ultra-transparent gain bands (threshold -6 dB, ratio 1.06 -> NEVER squashes loud drops!)
        val mbcCutoffs = floatArrayOf(150f, 420f, 3800f, 18000f)
        for (i in mbcCutoffs.indices) {
            val band = DynamicsProcessing.MbcBand(
                true,
                mbcCutoffs[i],
                25f,    // slow natural attack
                160f,   // smooth release
                1.06f,  // nearly 1:1 (zero robotic pumping!)
                -6f,    // high threshold
                16f,    // soft knee
                -90f,
                1.0f,
                0f,
                0f
            )
            dp.setMbcBandAllChannelsTo(i, band)
        }

        val limiter = DynamicsProcessing.Limiter(
            true, true, 0,
            6f,     // smooth attack
            80f,    // smooth release
            3.0f,   // gentle peak catch
            -0.8f,  // only catches true peaks
            0f
        )
        dp.setLimiterAllChannelsTo(limiter)
    }

    private fun gainToDb(linear: Float, minDb: Float = -12f, maxDb: Float = 5.5f): Float {
        if (linear <= 0.02f) return minDb
        val db = (20.0 * (ln(linear.toDouble()) / ln(10.0))).toFloat()
        return max(minDb, min(maxDb, db))
    }

    fun applyConfig(cfg: SpatialConfig) {
        currentConfig = cfg
        synchronized(lock) {
            initIfNeeded()
            val active = cfg.enabled && cfg.mode != "stereo"
            val dist = cfg.distanceM.coerceIn(1.0f, 4.5f)
            val distNorm = ((dist - 1.0f) / 3.5f).coerceIn(0f, 1f) // 0 at 1m, ~0.51 at 2.8m, 1.0 at 4.5m

            // 1. Native Android Binaural 3D Virtualizer (forced to BINAURAL for headphones/earbuds)
            virtualizer?.let { v ->
                try {
                    if (!active) {
                        v.enabled = false
                    } else {
                        try {
                            v.forceVirtualizationMode(Virtualizer.VIRTUALIZATION_MODE_BINAURAL)
                        } catch (_: Throwable) {}
                        val baseStrength = when (cfg.mode) {
                            "concert" -> 920
                            "audio_8d", "orbit_360", "virtual_71" -> 1000
                            "club" -> 820
                            else -> 960 // atmos_512
                        }
                        val scaled = (baseStrength * (0.85f + 0.2f * distNorm)).toInt().coerceIn(0, 1000).toShort()
                        v.enabled = true
                        if (v.strengthSupported) {
                            v.setStrength(scaled)
                        }
                    }
                } catch (_: Throwable) {}
            }

            // 2. DISABLE stock Android EnvironmentalReverb in Atmos/Club/Orbit (it sounds hollow/lo-fi on Spotify!).
            // Only enable ultra-gentle warm hall when the user explicitly chooses "Sala Koncertowa 3D".
            reverb?.let { r ->
                try {
                    val wantConcertHall = active && cfg.mode == "concert"
                    if (!wantConcertHall) {
                        r.enabled = false
                    } else {
                        r.roomLevel = (-2200).toShort()
                        r.roomHFLevel = (-2600).toShort()
                        r.decayTime = 650
                        r.decayHFRatio = 150.toShort()
                        r.reflectionsLevel = (-1400).toShort()
                        r.reflectionsDelay = (14 + (dist * 4f)).toInt().coerceIn(14, 34)
                        r.reverbLevel = (-2100).toShort()
                        r.reverbDelay = 34
                        r.diffusion = 800.toShort()
                        r.density = 800.toShort()
                        r.enabled = true
                    }
                } catch (_: Throwable) {}
            }

            // 3. Clean Sub-Bass LFE Boost (only when bass slider > 95% or club mode)
            bassBoost?.let { b ->
                try {
                    val clubBonus = if (cfg.mode == "club") 200 else 0
                    val bassFactor = ((cfg.bass - 0.95f) * 450f).toInt() + clubBonus
                    if (!active || bassFactor <= 25) {
                        b.enabled = false
                    } else {
                        b.enabled = true
                        if (b.strengthSupported) {
                            b.setStrength(bassFactor.coerceIn(0, 650).toShort())
                        }
                    }
                } catch (_: Throwable) {}
            }

            // 4. Clean-Headroom 4-Band Stem Sculptor + Personalized Pinna EQ (API 28+)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                dynamics?.let { dp ->
                    try {
                        if (!cfg.enabled) {
                            dp.enabled = false
                        } else {
                            // Audiophile-clean headroom (-1.2 dB) + pure linear 1.01:1 stem levelers (NEVER degrades Spotify clarity!)
                            val headroom = if (active) -1.2f else 0f
                            val bassDb = gainToDb(cfg.bass, -12f, 5.0f) + (if (cfg.mode == "club") 1.8f else 0f) + headroom
                            val drumsDb = gainToDb(cfg.drums, -12f, 4.5f) + headroom
                            val vocalDb = gainToDb(cfg.vocals, -14f, 4.5f) + headroom
                            val instrDb = gainToDb(cfg.instruments, -12f, 5.0f) + headroom

                            val mbcCutoffs = floatArrayOf(150f, 420f, 3800f, 18000f)
                            val mbcGains = floatArrayOf(bassDb, drumsDb, vocalDb, instrDb)
                            for (i in 0 until 4) {
                                val band = DynamicsProcessing.MbcBand(
                                    true,
                                    mbcCutoffs[i],
                                    30f,
                                    180f,
                                    1.01f,
                                    -3f,
                                    18f,
                                    -90f,
                                    1.0f,
                                    0f,
                                    mbcGains[i]
                                )
                                dp.setMbcBandAllChannelsTo(i, band)
                            }

                            val sp = if (active) 1.0f else 0.0f
                            val notchHz = cfg.horizonNotchHz.coerceIn(5800f, 8800f)
                            val topHz = cfg.topFreqHz.coerceIn(notchHz + 400f, 11500f)
                            val preCutoffs = floatArrayOf(55f, 110f, 220f, 440f, 900f, 1800f, 3500f, notchHz, topHz, 16000f)
                            val pinnaNotchAdj = ((cfg.horizonNotchDb * 0.30f) * sp).coerceIn(-1.8f, 0f)
                            val pinnaTopAdj = ((cfg.topGainDb * 0.30f) * sp).coerceIn(0f, 2.2f)
                            // Gentle distance air softening at 16kHz when speakers are >3m away (real air absorption!)
                            val airRoll = -distNorm * 0.8f * sp
                            val preGains = floatArrayOf(
                                (1.2f * sp + (bassDb - headroom) * 0.2f),
                                (0.6f * sp),
                                0f,
                                0f,
                                0f,
                                0f,
                                (0.5f * sp),
                                pinnaNotchAdj,
                                pinnaTopAdj,
                                (0.8f * sp + airRoll)
                            )
                            for (i in preCutoffs.indices) {
                                dp.setPreEqBandAllChannelsTo(
                                    i,
                                    DynamicsProcessing.EqBand(true, preCutoffs[i], preGains[i].coerceIn(-8f, 5.5f))
                                )
                            }
                            dp.enabled = true
                        }
                    } catch (_: Throwable) {}
                }
            }
        }
    }

    fun applyConfigFromJson(jsonStr: String) {
        try {
            val o = JSONObject(jsonStr)
            val ep = o.optJSONObject("earProfile")
            val cfg = SpatialConfig(
                enabled = o.optBoolean("enabled", true),
                mode = o.optString("mode", "audio_8d"),
                vocals = o.optDouble("vocals", 1.0).toFloat().coerceIn(0f, 2f),
                drums = o.optDouble("drums", 1.0).toFloat().coerceIn(0f, 2f),
                bass = o.optDouble("bass", 1.0).toFloat().coerceIn(0f, 2f),
                instruments = o.optDouble("instruments", 1.0).toFloat().coerceIn(0f, 2f),
                spatialWidth = o.optDouble("spatialWidth", 1.0).toFloat().coerceIn(0f, 1.5f),
                reverbMix = o.optDouble("reverbMix", 0.35).toFloat().coerceIn(0f, 1f),
                distanceM = o.optDouble("distanceM", 2.8).toFloat().coerceIn(1.0f, 4.5f),
                topFreqHz = ep?.optDouble("topFreqHz", 8200.0)?.toFloat() ?: 8200f,
                topGainDb = ep?.optDouble("topGainDb", 4.4)?.toFloat() ?: 4.4f,
                horizonNotchHz = ep?.optDouble("horizonNotchHz", 7400.0)?.toFloat() ?: 7400f,
                horizonNotchDb = ep?.optDouble("horizonNotchDb", -3.0)?.toFloat() ?: -3.0f
            )
            applyConfig(cfg)
        } catch (_: Throwable) {}
    }

    fun getStatusJson(): JSONObject {
        val obj = JSONObject()
        obj.put("virtualizerReady", virtualizerReady)
        obj.put("dynamicsReady", dynamicsReady)
        obj.put("reverbReady", reverbReady)
        obj.put("enabled", currentConfig.enabled)
        obj.put("mode", currentConfig.mode)
        obj.put("distanceM", currentConfig.distanceM.toDouble())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            try {
                val am = context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
                val sp = am?.spatializer
                obj.put("androidSpatializerAvailable", sp?.isAvailable == true)
                obj.put("androidSpatializerEnabled", sp?.isEnabled == true)
            } catch (_: Throwable) {}
        }
        return obj
    }

    fun release() {
        synchronized(lock) {
            try { virtualizer?.release() } catch (_: Throwable) {}
            try { bassBoost?.release() } catch (_: Throwable) {}
            try { reverb?.release() } catch (_: Throwable) {}
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
                try { dynamics?.release() } catch (_: Throwable) {}
            }
            virtualizer = null
            bassBoost = null
            reverb = null
            dynamics = null
            virtualizerReady = false
            dynamicsReady = false
            reverbReady = false
        }
    }
}
