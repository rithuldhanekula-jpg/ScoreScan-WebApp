"use strict";
const LocalReader = (() => {
  const symbols = " KQRBNabcdefgh12345678x+#=O-";
  function unpack(buffer) {
    const v = new DataView(buffer),
      d = new Uint8Array(buffer),
      size = v.getUint32(0, true);
    if (size !== 43266310) throw Error("Invalid model");
    const bytes = new Uint8Array(size),
      group = new Float32Array(256);
    let i = 4,
      k = 0;
    while (i < d.length) {
      const raw = v.getUint32(i, true),
        count = v.getUint32(i + 4, true);
      i += 8;
      bytes.set(d.subarray(i, i + raw), k);
      i += raw;
      k += raw;
      const scales = i;
      i += count * 4;
      for (let c = 0; c < count; c++) {
        const scale = v.getFloat32(scales + c * 4, true);
        for (let j = 0; j < 256; j++) group[j] = scale * v.getInt8(i++);
        bytes.set(new Uint8Array(group.buffer), k);
        k += 1024;
      }
    }
    if (k !== size) throw Error("Incomplete model");
    return bytes;
  }
  // CTC prefix beam. Track blank and nonblank paths separately to retain
  // repeated characters such as the two f's in Rff1.
  function decode(scores) {
    let beam = [["", 1, 0]];
    for (let t = 0; t < scores.length; t += 28) {
      const top = Math.max(...scores.subarray(t, t + 28));
      const probs = [];
      let total = 0;
      for (let j = 0; j < 28; j++) {
        const p = Math.exp((scores[t + j] - top) / 1.15);
        total += p;
        if (p > 0.0002) probs.push([j, p]);
      }
      const next = new Map();
      function add(word, n, prob) {
        let item = next.get(word);
        if (!item) {
          item = [word, 0, 0];
          next.set(word, item);
        }
        item[n] += prob / total;
      }
      for (const [word, blank, nonblank] of beam)
        for (const [idx, p] of probs) {
          const c = symbols[idx];
          if (!idx) add(word, 1, (blank + nonblank) * p);
          else if (word.endsWith(c)) {
            add(word, 2, nonblank * p);
            if (blank) add(word + c, 2, blank * p);
          } else add(word + c, 2, (blank + nonblank) * p);
        }
      beam = [...next.values()]
        .sort((a, b) => b[1] + b[2] - a[1] - a[2])
        .slice(0, 18);
    }
    return beam
      .map(([raw, a, b]) => [raw, Math.round((a + b) * 1e5) / 1e5])
      .filter(([raw, p]) => raw && p > 0.0001)
      .slice(0, 10);
  }
  function clockBounds(img, start, end) {
    return SheetVision.bounds(img, start, end, true);
  }
  function digit(img, box, weights) {
    const { l, r, t, b } = box,
      width = r - l + 1,
      height = b - t + 1;
    const scale = Math.max(width, height) / 14;
    const hidden = weights.slice(24576, 24576 + 96);
    for (let y = 0; y < 16; y++)
      for (let x = 0; x < 16; x++) {
        const sx = (l + r) / 2 + (x - 7.5) * scale,
          sy = (t + b) / 2 + (y - 7.5) * scale;
        const value =
          sx < l - 0.6 || sx > r + 0.6 || sy < t - 0.6 || sy > b + 0.6
            ? 0
            : SheetVision.sample(img, sx, sy);
        const start = (y * 16 + x) * 96;
        for (let j = 0; j < 96; j++) hidden[j] += value * weights[start + j];
      }
    const logits = weights.slice(-10);
    for (let j = 0; j < 96; j++)
      if (hidden[j] > 0)
        for (let k = 0; k < 10; k++)
          logits[k] += hidden[j] * weights[24672 + j * 10 + k];
    const max = Math.max(...logits);
    const probs = Array.from(logits, (x) => Math.exp((x - max) / 1.6));
    const sum = probs.reduce((a, b) => a + b, 0);
    return probs.map((x) => x / sum);
  }
  // Score multiple plausible digit boundaries. Keep the evidence for each
  // minute value rather than making an irreversible choice at the first gap.
  function minuteScores(img, weights) {
    if (!img || !weights) return null;
    const box = clockBounds(img);
    if (!box) return null;
    const { l, r, t, b } = box,
      height = b - t + 1,
      width = r - l + 1,
      ratio = width / height;
    if (ratio > 2.2) return null;
    const probs = new Float64Array(100);
    const one = digit(img, box, weights);
    for (let i = 0; i < 10; i++)
      probs[i] = one[i] * 0.65 * Math.exp(-Math.max(0, ratio - 0.68) * 6);
    for (let x = l + 1; x <= r; x++) {
      const f = (x - l) / width;
      if (f < 0.18 || f > 0.81) continue;
      const left = clockBounds(img, l, x),
        right = clockBounds(img, x, r + 1);
      if (
        !left ||
        !right ||
        Math.min(left.b - left.t, right.b - right.t) < 0.32 * (b - t)
      )
        continue;
      const a = digit(img, left, weights),
        z = digit(img, right, weights);
      let crossing = 0;
      for (let y = t; y <= b; y++)
        crossing += Math.min(
          img.ink[y * img.W + x],
          img.ink[y * img.W + x - 1],
        );
      const weight = Math.exp(
        (-5 * crossing) / height -
          6 * Math.max(0, 0.78 - ratio) -
          3 * Math.abs(f - 0.5),
      );
      for (let j = 1; j <= 9; j++)
        for (let k = 0; k <= 9; k++)
          probs[j * 10 + k] = Math.max(probs[j * 10 + k], a[j] * z[k] * weight);
    }
    return probs;
  }
  // Clocks usually decrease, but an increment can increase them and tournament
  // time controls can cause a jump. A weak reading can be omitted, never filled
  // just by interpolating the surrounding clocks.
  function readClocks(turns, weights) {
    const result = turns.map(() => ({}));
    for (const side of [0, 1]) {
      let paths = [];
      for (let i = side; i < turns.length; i += 2) {
        if (!turns[i].time) continue;
        result[i] = { checkClock: true };
        const crops = Array.isArray(turns[i].time)
          ? turns[i].time
          : [turns[i].time];
        const views = crops
          .map((img) => minuteScores(img, weights))
          .filter(Boolean);
        if (!views.length) continue;
        const probs = views[0].map((_, k) =>
          Math.max(...views.map((v) => v[k])),
        );
        let next = [];
        const max = Math.max(...probs);
        for (const [m, p] of probs.entries()) {
          if (p < max * 0.002 || p < 0.0002) continue;
          let score = paths.length ? -Infinity : 0,
            prev = null;
          for (const path of paths) {
            const gap = (i - path.i) / 2,
              d = path.m - m;
            const penalty =
              d < -gap
                ? Math.min(9, 3 + (-d - gap) * 0.4)
                : Math.min(4.2, Math.log1p(Math.abs(d) / gap) * 1.1);
            const value = path.score - penalty;
            if (value > score) {
              score = value;
              prev = path;
            }
          }
          next.push({ m, i, score: score + Math.log(p), prev, p });
        }
        if (next.length) paths = next;
      }
      let best = paths.sort((a, b) => b.score - a.score)[0];
      while (best) {
        if (best.p > 0.003) result[best.i].clock = String(best.m);
        best = best.prev;
      }
    }
    return result;
  }
  function cell(turn, choices, clock) {
    const raw = choices[0]?.[0] || "";
    return {
      local: true,
      ai: true,
      manual: false,
      n: turn.n,
      side: turn.side ? "b" : "w",
      box: turn.box,
      choices,
      raw,
      clock: "",
      ...clock,
    };
  }
  return { unpack, decode, readClocks, cell };
})();
if (typeof module !== "undefined") module.exports = LocalReader;
if (typeof self !== "undefined") self.LocalReader = LocalReader;
