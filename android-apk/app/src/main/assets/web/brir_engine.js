/* AntSonic 3D — True Image-Source Binaural Room Impulse Response (BRIR) Generator
 * Replaces generic white-noise reverb with physically modeled 3D early wall/ceiling/rear
 * reflections featuring Woodworth ITD, contralateral head-shadow filtering, and warm
 * frequency-dependent acoustic decay (zero metallic/robotic coloration).
 */

(function () {
  const SPEED_OF_SOUND = 343.0;

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  /**
   * Build a true stereo Binaural Room Impulse Response (BRIR) AudioBuffer.
   * @param {AudioContext} ctx
   * @param {Object} opts
   *   width, depth, height (meters), listenerX (0..1), listenerZ (0..1),
   *   wallType ("soft"|"medium"|"hard"), distanceScale (0.5..2.0), itdMs (0.5..0.78)
   */
  function buildTrueRoomBRIR(ctx, opts = {}) {
    const sr = ctx.sampleRate;
    const W = clamp(Number(opts.width) || 5.2, 2.4, 12.0);
    const D = clamp(Number(opts.depth) || 6.0, 2.6, 14.0);
    const H = clamp(Number(opts.height) || 3.0, 2.1, 5.5);
    const lx = clamp(Number(opts.listenerX ?? 0.5), 0.15, 0.85) * W;
    const lz = clamp(Number(opts.listenerZ ?? 0.60), 0.25, 0.85) * D;
    const ly = 1.2; // seated ear height (m)
    const wallType = opts.wallType || "medium";
    const maxItdSec = clamp((Number(opts.itdMs) || 0.63) / 1000.0, 0.00045, 0.00085);

    // Acoustic absorption & RT60 based on real room materials
    const wallRefl = wallType === "soft" ? 0.58 : (wallType === "hard" ? 0.82 : 0.70);
    const vol = W * D * H;
    const baseRt60 = wallType === "soft" ? 0.42 : (wallType === "hard" ? 1.05 : 0.68);
    const rt60 = clamp(baseRt60 * Math.pow(vol / 70, 0.28), 0.32, 1.45);
    const len = Math.max(4096, Math.floor(sr * rt60));
    const buf = ctx.createBuffer(2, len, sr);
    const outL = buf.getChannelData(0);
    const outR = buf.getChannelData(1);

    // Virtual stereo front speakers standing inside the room (2-3m away)
    const spkSources = [
      { x: W * 0.22, y: 1.15, z: D * 0.14 }, // Front Left
      { x: W * 0.78, y: 1.15, z: D * 0.14 }, // Front Right
    ];

    // Helper: add a single directional binaural mirror-image reflection with real ITD + ILD head shadow
    function addImageReflection(ix, iy, iz, directDist, gain, order) {
      const dx = ix - lx;
      const dy = iy - ly;
      const dz = iz - lz; // negative = front, positive = behind
      const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const delaySec = (dist - directDist) / SPEED_OF_SOUND;
      if (delaySec < 0.004 || delaySec > rt60 * 0.85) return;

      // Azimuth angle (-pi/2 = left, +pi/2 = right)
      const horiz = Math.max(0.05, Math.sqrt(dx * dx + dz * dz));
      const sinAz = clamp(dx / horiz, -1, 1);
      const absSin = Math.abs(sinAz);

      // Woodworth ITD (near ear arrives earlier, far ear arrives later)
      const itd = maxItdSec * (0.5 * absSin + 0.5 * Math.asin(absSin) / (Math.PI / 2));
      const tL = delaySec + (sinAz > 0 ? itd : 0);
      const tR = delaySec + (sinAz < 0 ? itd : 0);

      // Physically realistic ILD + inverse-distance attenuation + rear/wall damping
      const distAtten = clamp(directDist / Math.max(directDist, dist), 0.12, 0.95);
      const rearFactor = dz > 0 ? 0.84 : 1.0; // subtle natural pinna rear shadow
      const baseAmp = gain * distAtten * Math.pow(wallRefl, order) * rearFactor;
      const nearAmp = baseAmp * (1.0 + 0.18 * absSin);
      const farAmp = baseAmp * (1.0 - 0.34 * absSin);
      const ampL = sinAz <= 0 ? nearAmp : farAmp;
      const ampR = sinAz >= 0 ? nearAmp : farAmp;

      // Spread reflection across a tiny 3-sample warm low-pass kernel (wall air absorption — zero harsh click!)
      const idxL = Math.floor(tL * sr);
      const idxR = Math.floor(tR * sr);
      const sign = (order % 2 === 0) ? 1 : -1;
      const kernel = [0.22, 0.56, 0.22];
      for (let k = -1; k <= 1; k++) {
        const w = kernel[k + 1] * sign;
        if (idxL + k >= 0 && idxL + k < len) outL[idxL + k] += ampL * w;
        if (idxR + k >= 0 && idxR + k < len) outR[idxR + k] += ampR * w;
      }
    }

    // 1. Compute 1st-order & key 2nd-order 3D Mirror Image Sources for both speakers
    for (const s of spkSources) {
      const directDist = Math.sqrt((s.x - lx) ** 2 + (s.y - ly) ** 2 + (s.z - lz) ** 2);
      // 1st-order reflections (6 room surfaces)
      addImageReflection(-s.x, s.y, s.z, directDist, 0.42, 1);           // Left wall
      addImageReflection(2 * W - s.x, s.y, s.z, directDist, 0.42, 1);    // Right wall
      addImageReflection(s.x, 2 * H - s.y, s.z, directDist, 0.34, 1);    // Ceiling
      addImageReflection(s.x, -s.y, s.z, directDist, 0.22, 1);           // Floor (carpeted)
      addImageReflection(s.x, s.y, 2 * D - s.z, directDist, 0.46, 1);    // Rear wall (strong back-of-head cue!)
      addImageReflection(s.x, s.y, -s.z, directDist, 0.28, 1);           // Front wall

      // 2nd-order corner & rear-side reflections (gives real 3D envelopment!)
      addImageReflection(-s.x, s.y, 2 * D - s.z, directDist, 0.32, 2);        // Left + Rear
      addImageReflection(2 * W - s.x, s.y, 2 * D - s.z, directDist, 0.32, 2); // Right + Rear
      addImageReflection(-s.x, 2 * H - s.y, s.z, directDist, 0.26, 2);        // Left + Ceiling
      addImageReflection(2 * W - s.x, 2 * H - s.y, s.z, directDist, 0.26, 2); // Right + Ceiling
    }

    // 2. Warm, binaurally decorrelated late diffused room tail (starts after early gap, 3-pole warm low-pass!)
    const tailStart = Math.floor(sr * 0.022);
    const tailAlpha = wallType === "soft" ? 0.14 : (wallType === "hard" ? 0.24 : 0.18);
    // Deterministic PRNG for consistent, artifact-free stereo decorrelation
    let seedL = 13371, seedR = 98765;
    const randL = () => { seedL = (seedL * 16807) % 2147483647; return (seedL / 1073741823.5) - 1; };
    const randR = () => { seedR = (seedR * 16807) % 2147483647; return (seedR / 1073741823.5) - 1; };

    let l1 = 0, l2 = 0, l3 = 0;
    let r1 = 0, r2 = 0, r3 = 0;
    for (let i = tailStart; i < len; i++) {
      const progress = (i - tailStart) / Math.max(1, len - tailStart);
      const fadeIn = Math.min(1, (i - tailStart) / (sr * 0.018));
      const env = fadeIn * Math.pow(1 - progress, 2.75) * 0.28;
      // Progressive HF air damping over time
      const a = tailAlpha * (1 - 0.55 * progress);
      l1 += a * (randL() * env - l1); l2 += a * (l1 - l2); l3 += a * (l2 - l3);
      r1 += a * (randR() * env - r1); r2 += a * (r1 - r2); r3 += a * (r2 - r3);
      outL[i] += l3;
      outR[i] += r3;
    }

    // Normalize safely so BRIR never clips regardless of room size
    let peak = 0.001;
    for (let i = 0; i < len; i++) {
      const m = Math.max(Math.abs(outL[i]), Math.abs(outR[i]));
      if (m > peak) peak = m;
    }
    const norm = 0.62 / peak;
    for (let i = 0; i < len; i++) {
      outL[i] *= norm;
      outR[i] *= norm;
    }

    return buf;
  }

  window.AntSonicBRIR = { buildTrueRoomBRIR };
})();
