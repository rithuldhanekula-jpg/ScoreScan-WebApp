"use strict";
// Image processing shared by the on-device reader and the offline test harness.
const SheetVision = (() => {
  const clamp = (v, a, b) => Math.max(a, Math.min(v, b));
  const mix = (a, b, t) => a + (b - a) * t;
  function gray(rgba, w, h) {
    const d = new Uint8Array(w * h);
    for (let j = 0, i = 0; j < d.length; j++, i += 4)
      d[j] = (rgba[i] * 2 + rgba[i + 1] * 5 + rgba[i + 2]) >> 3;
    return { d, w, h };
  }
  // Vote for long dark rules with lighter paper on either side. Work in
  // intercept/slope space so successive lines can converge under perspective.
  function rules({ d, w, h }, horizontal) {
    const across = horizontal ? w : h,
      length = horizontal ? h : w,
      stride = horizontal ? 1 : w,
      step = horizontal ? w : 1;
    const z = Math.max(1, Math.round(Math.max(w, h) / 530));
    const extent = across / 2,
      radius = Math.min(0.26 * across, 0.26 * length);
    const contrast = new Uint8Array(w * h);
    for (let y = z; y < length - z; y++)
      for (let x = 0; x < across; x++) {
        const i = x * stride + y * step;
        contrast[i] = clamp(
          (d[i - z * step] + d[i + z * step]) * 0.5 - d[i] - 8,
          0,
          100,
        );
      }
    const votes = new Float32Array(length),
      slopes = new Float32Array(length);
    const ticks = 110;
    for (
      let sy = -Math.floor(radius / 2);
      sy <= radius / 2;
      sy += Math.max(1, z * 0.7)
    ) {
      const slope = sy / extent,
        values = new Float32Array(length);
      for (let j = 0; j < ticks; j++) {
        const x = Math.floor((across * (j + 0.5)) / ticks),
          dy = Math.round((x - extent) * slope);
        let p = x * stride + dy * step;
        for (let y = Math.max(0, -dy); y < Math.min(length, length - dy); y++)
          values[y] += contrast[p + y * step];
      }
      for (let y = 0; y < length; y++)
        if (values[y] > votes[y]) {
          votes[y] = values[y];
          slopes[y] = slope;
        }
    }
    const peaks = [];
    for (let y = 1; y < length - 1; y++)
      if (votes[y] >= votes[y - 1] && votes[y] > votes[y + 1] && votes[y] > 600)
        peaks.push({ c: y, s: slopes[y], weight: votes[y] / ticks });
    peaks.sort((a, b) => b.weight - a.weight);
    const best = [];
    for (const p of peaks)
      if (!best.some((b) => Math.abs(b.c - p.c) < Math.max(3, 3 * z)))
        best.push(p);
    return best.slice(0, 80).sort((a, b) => a.c - b.c);
  }
  function columns(xs, w) {
    let best,
      score = -1;
    for (const a of xs)
      for (const b of xs) {
        if (b.c - a.c < w * 0.38) continue;
        for (const panels of [1, 2]) {
          const width = (b.c - a.c) / panels;
          let matched = [],
            error = 0;
          for (let i = 0; i < panels; i++)
            for (const offset of [0, 0.1, 0.5]) {
              const center = a.c + (i + offset) * width;
              const options = xs.filter(
                (x) =>
                  Math.abs(x.c - center) <
                    width * (offset === 0.1 ? 0.055 : 0.065) &&
                  Math.abs(x.s - mix(a.s, b.s, (i + offset) / panels)) < 0.048,
              );
              options.sort(
                (x, y) =>
                  y.weight -
                  x.weight +
                  ((Math.abs(x.c - center) - Math.abs(y.c - center)) * 500) /
                    width,
              );
              if (options.length) {
                matched.push(options[0]);
                error += Math.abs(options[0].c - center) / width;
              }
            }
          if (matched.length !== panels * 3) continue;
          matched.push(b);
          const quality =
            matched.reduce((sum, x) => sum + Math.min(32, x.weight), 0) /
              matched.length +
            panels * 38 +
            (25 * (b.c - a.c)) / w -
            error * 150;
          if (quality > score) {
            score = quality;
            best = matched;
          }
        }
      }
    return best;
  }
  // Score a row by the vertical dividers running through it. A tournament
  // header or result line may have the right height but lacks these rules.
  function rowSupport(image, xs) {
    const { w, h, d } = image,
      cache = new Map(),
      r = Math.max(2, Math.round(w / 200));
    return (top, bottom) => {
      const key = top.c * h + bottom.c;
      if (cache.has(key)) return cache.get(key);
      let count = 0;
      for (const x of xs.slice(1, -1)) {
        let hits = 0;
        for (const t of [0.24, 0.37, 0.5, 0.63, 0.76]) {
          const slope = mix(top.s, bottom.s, t);
          const y = Math.round(
            (mix(top.c, bottom.c, t) + slope * (x.c - w / 2 - (x.s * h) / 2)) /
              (1 - slope * x.s),
          );
          const center = Math.round(x.c + x.s * (y - h / 2));
          if (y < 0 || y >= h || center < 2 * r || center >= w - 2 * r)
            continue;
          const index = y * w + center;
          let dark = 255;
          for (let j = -r; j <= r; j++) dark = Math.min(dark, d[index + j]);
          if ((d[index - 2 * r] + d[index + 2 * r]) / 2 - dark > 32) hits++;
        }
        if (hits >= 4) count++;
      }
      const value = count / (xs.length - 2);
      cache.set(key, value);
      return value;
    };
  }
  function rows(ys, h, support) {
    let best = [],
      score = -1;
    const floor = ys.map((y) => y.weight).sort((a, b) => b - a)[7] * 0.32;
    ys = ys.filter((y) => y.weight >= Math.min(floor, 6));
    for (let i = 0; i < ys.length - 1; i++)
      for (let j = i + 1; j < ys.length; j++) {
        let gap = ys[j].c - ys[i].c;
        if (gap < h / 76 || gap > h / 7 || Math.abs(ys[j].s - ys[i].s) > 0.035)
          continue;
        const chain = [ys[i], ys[j]];
        while (chain.length < 61) {
          const prev = chain.at(-1);
          let next,
            rank = -Infinity;
          for (const y of ys) {
            const delta = y.c - prev.c,
              err = Math.abs(delta - gap) / gap,
              tilt = Math.abs(y.s - prev.s);
            if (err > 0.235 || tilt > 0.028) continue;
            const strength = Math.min(y.weight, 25) - err * 33 - tilt * 600;
            if (strength > rank) {
              next = y;
              rank = strength;
            }
          }
          if (!next) break;
          gap = mix(gap, next.c - prev.c, 0.32);
          chain.push(next);
        }
        while (chain.length > 9 && support(chain[0], chain[1]) < 0.45)
          chain.shift();
        while (chain.length > 9 && support(chain.at(-2), chain.at(-1)) < 0.45)
          chain.pop();
        if (chain.length < 9) continue;
        const quality =
          chain.reduce((s, y) => s + Math.min(32, y.weight), 0) / chain.length +
          3 * Math.min(31, chain.length) +
          (chain.length === 31 ? 28 : 0);
        if (quality > score) {
          score = quality;
          best = chain;
        }
      }
    if (best.length === 30 && best.at(-1).c > h * 0.95) {
      const p = best.at(-1),
        end = p.c + (p.c - best.at(-2).c);
      if (Math.abs(end - h) < h * 0.01) best.push({ ...p, c: h - 1 });
    }
    return best;
  }
  function detect(image) {
    const { w, h } = image;
    const vertical = rules(image, false);
    if (vertical.length && vertical.at(-1).c < w * 0.97)
      vertical.push({ c: w - 1, s: 0, weight: 8 });
    if (vertical.length && vertical[0].c > w * 0.03)
      vertical.unshift({ c: 0, s: 0, weight: 8 });
    const xs = columns(vertical, w);
    if (!xs) return null;
    const ys = rows(rules(image, true), h, rowSupport(image, xs));
    if (ys.length < 2) return null;
    function cross(x, y) {
      const X = (x.c + x.s * (y.c - h / 2 - (y.s * w) / 2)) / (1 - y.s * x.s);
      return [X / w, (y.c + y.s * (X - w / 2)) / h];
    }
    const lines = ys.map((y) => xs.map((x) => cross(x, y)));
    return { lines, panels: (xs.length - 1) / 3, rows: lines.length - 1 };
  }
  function manual(corners, panels, rows) {
    const [tl, tr, bl, br] = corners;
    const interp = (a, b, t) => a.map((x, i) => mix(x, b[i], t));
    const lines = Array.from({ length: rows + 1 }, (_, r) => {
      const left = interp(tl, bl, r / rows),
        right = interp(tr, br, r / rows);
      return Array.from({ length: panels * 3 + 1 }, (_, i) =>
        interp(
          left,
          right,
          (Math.floor(i / 3) + [0, 0.1, 0.5][i % 3]) / panels,
        ),
      );
    });
    return { lines, panels, rows };
  }
  function crop(image, top, bot, col, start, end) {
    const { w, h, d } = image;
    const a = top[col],
      b = top[col + 1],
      c = bot[col],
      e = bot[col + 1];
    const H = clamp(Math.round((c[1] - a[1]) * h), 8, 128);
    const W = clamp(Math.round((b[0] - a[0]) * w * (end - start)), 8, 800);
    const ink = new Float32Array(W * H),
      hist = new Uint32Array(256);
    for (let y = 0; y < H; y++) {
      const v = (y + 0.5) / H;
      const x1 = mix(a[0], c[0], v),
        x2 = mix(b[0], e[0], v),
        y1 = mix(a[1], c[1], v),
        y2 = mix(b[1], e[1], v);
      for (let x = 0; x < W; x++) {
        const u = mix(start, end, (x + 0.5) / W);
        const px = clamp(Math.round(mix(x1, x2, u) * w), 0, w - 1),
          py = clamp(Math.round(mix(y1, y2, u) * h), 0, h - 1);
        const g = d[px + py * w];
        ink[x + y * W] = g;
        hist[g]++;
      }
    }
    const quantile = (t) => {
      let n = t * W * H;
      for (let i = 0; i < 256; i++) if ((n -= hist[i]) <= 0) return i;
      return 255;
    };
    const paper = quantile(0.75),
      dark = quantile(0.025);
    const scale = Math.max(50, paper - dark);
    for (let i = 0; i < ink.length; i++)
      ink[i] = clamp(((paper - ink[i]) / scale - 0.09) / 0.91, 0, 1);
    // Strip only the table edges and dense border strokes.
    for (let y = 0; y < H; y++) {
      let n = 0;
      for (let x = 0; x < W; x++) n += ink[y * W + x] > 0.35;
      if (
        y === 0 ||
        y === H - 1 ||
        ((y < H * 0.23 || y >= H * 0.77) && n > W * 0.45)
      )
        ink.fill(0, y * W, (y + 1) * W);
    }
    for (let x = 0; x < Math.max(1, W * 0.05); x++) {
      let n = 0;
      for (let y = 0; y < H; y++) n += ink[y * W + x] > 0.35;
      if (x === 0 || n > H * 0.64)
        for (let y = 0; y < H; y++) ink[y * W + x] = 0;
    }
    return { ink, W, H };
  }
  function bounds({ ink, W, H }, start = 0, end = W, digit = false) {
    let l = W,
      r = -1,
      t = H,
      b = -1,
      n = 0;
    for (let x = start; x < end; x++) {
      let count = 0,
        lo = H,
        hi = 0;
      for (let y = 0; y < H; y++)
        if (ink[y * W + x] > 0.35) {
          count++;
          lo = Math.min(lo, y);
          hi = y;
        }
      if (count < Math.max(1, Math.floor(H * 0.04))) continue;
      l = Math.min(l, x);
      r = x;
      t = Math.min(t, lo);
      b = Math.max(b, hi);
      n += count;
    }
    if (
      n < Math.max(digit ? 3 : 6, H * H * (digit ? 0.01 : 0.042)) ||
      b - t < H * 0.23 ||
      r < l
    )
      return null;
    return { l, r, t, b, n };
  }
  function sample({ ink, W, H }, x, y) {
    if (x < 0 || x >= W - 1 || y < 0 || y >= H - 1) return 0;
    const i = Math.floor(x) + W * Math.floor(y);
    return mix(
      mix(ink[i], ink[i + 1], x % 1),
      mix(ink[i + W], ink[i + W + 1], x % 1),
      y % 1,
    );
  }
  function tensor(img, variant = 0) {
    const box = bounds(img);
    if (!box) return null;
    const { l, r, t, b } = box;
    const pad = Math.max(1, Math.round((b - t) * 0.15)),
      height = b - t + 1 + 2 * pad,
      width = r - l + 1 + pad * 2;
    const sw = Math.min(256, Math.round((64 * width) / height));
    const W =
      variant === 1 ? 256 : Math.min(256, Math.ceil((sw + 32) / 16) * 16);
    const out = new Float32Array(W * 64).fill(1);
    const offset = Math.floor((W - sw) / 2);
    for (let y = 0; y < 64; y++)
      for (let x = 0; x < sw; x++) {
        const a = sample(
          img,
          l - pad + ((x + 0.5) * width) / sw - 0.5,
          t - pad + ((y + 0.5) * height) / 64 - 0.5,
        );
        out[y * W + x + offset] = 1 - 2 * a;
      }
    return out;
  }
  // The last turn must have pen strokes inside the row. A slanted rule or
  // a shadow at the edge of an empty cell should not extend the game.
  function written(move) {
    if (!bounds(move)) return false;
    const { ink, W, H } = move;
    let n = 0,
      rows = 0;
    for (let y = Math.floor(0.23 * H); y < 0.78 * H; y++) {
      let marked = false;
      for (let x = Math.ceil(0.06 * W); x < W * 0.96; x++) {
        if (ink[y * W + x] > 0.45) {
          n++;
          marked = true;
        }
      }
      if (marked) rows++;
    }
    return rows >= Math.max(2, 0.14 * H) && n >= Math.max(4, 0.022 * H * H);
  }
  function extract(image, grid, clocks = true) {
    const { panels, rows, lines } = grid,
      turns = [];
    for (let p = 0; p < panels; p++)
      for (let r = 0; r < rows; r++) {
        const top = lines[r],
          bot = lines[r + 1],
          corners = [top[p * 3], top[p * 3 + 3], bot[p * 3], bot[p * 3 + 3]];
        const X = corners.map((x) => x[0]),
          Y = corners.map((x) => x[1]),
          left = Math.min(...X),
          up = Math.min(...Y);
        const box = [left, up, Math.max(...X) - left, Math.max(...Y) - up];
        for (let s = 0; s < 2; s++) {
          const col = p * 3 + s + 1;
          const move = crop(image, top, bot, col, 0, clocks ? 0.645 : 0.975);
          // Clocks can encroach on the middle of a column. Try both crops without
          // changing the move image or row alignment.
          const time = clocks
            ? [
                crop(image, top, bot, col, 0.55, 0.97),
                crop(image, top, bot, col, 0.65, 0.97),
              ]
            : null;
          turns.push({
            move,
            time,
            box,
            n: p * rows + r + 1,
            side: s,
            ink: written(move),
          });
        }
      }
    return turns;
  }
  return { gray, rules, detect, manual, crop, bounds, sample, tensor, extract };
})();
if (typeof module !== "undefined") module.exports = SheetVision;
if (typeof self !== "undefined") self.SheetVision = SheetVision;
