// Keep the model isolated from app storage. This worker gets cropped cells only.
import * as ort from "./reader/ort.js";
import "./vision.js?v=14";
import "./recognize.js?v=10";
ort.env.wasm.numThreads = 1;
ort.env.wasm.proxy = false;
ort.env.wasm.wasmPaths = {
  mjs: new URL("./reader/engine.js", import.meta.url).href,
};
async function resource(file) {
  const res = await fetch(new URL("./reader/" + file, import.meta.url));
  if (!res.ok) throw Error("Could not download " + file);
  return res.arrayBuffer();
}
let runtime;
async function initialize() {
  const [model, wasm, digits] = await Promise.all(
    ["moves.bin", "engine.wasm", "digits.bin"].map(resource),
  );
  ort.env.wasm.wasmBinary = wasm;
  const session = await ort.InferenceSession.create(LocalReader.unpack(model), {
    executionProviders: ["wasm"],
  });
  return { session, weights: new Float32Array(digits) };
}
function encode(scores) {
  let bytes = "";
  for (let t = 0; t < scores.length; t += 28) {
    const max = Math.max(...scores.subarray(t, t + 28));
    for (let j = t; j < t + 28; j++)
      bytes += String.fromCharCode(
        Math.min(255, Math.round((max - scores[j]) * 12)),
      );
  }
  return btoa(bytes);
}
// A second view increases edge contrast for thin or faded handwriting.
// Keep the same geometry so readings always refer to the same turn.
function sharpen(pixels) {
  const width = pixels.length / 64,
    result = new Float32Array(pixels.length);
  for (let i = 0; i < result.length; i++) {
    const x = i % width,
      y = Math.floor(i / width);
    const neighbors =
      ((x >= 3 ? pixels[i - 3] : 1) +
        (x + 3 < width ? pixels[i + 3] : 1) +
        (y >= 3 ? pixels[i - width * 3] : 1) +
        (y < 61 ? pixels[i + width * 3] : 1)) /
      4;
    result[i] = Math.max(
      -1,
      Math.min(1, 2.5 * pixels[i] - 1.5 * neighbors + 0.24),
    );
  }
  return result;
}
async function predict(session, values, signals) {
  const input = new ort.Tensor("float32", values, [
    1,
    1,
    64,
    values.length / 64,
  ]);
  let output;
  try {
    ({ output } = await session.run({ input }));
    signals.push(encode(output.data));
    if (signals.length === 1) return LocalReader.decode(output.data);
  } finally {
    input.dispose();
    output?.dispose();
  }
}
function combineViews(left, right) {
  if (!left.length) return right;
  if (!right.length) return left;
  const weight = new Map();
  for (const [s, p] of [...left, ...right])
    weight.set(s, (weight.get(s) || 0) + p / 2);
  return [...weight].sort((a, b) => b[1] - a[1]).slice(0, 10);
}
self.onmessage = async ({ data }) => {
  try {
    runtime ||= initialize();
    const { session, weights } = await runtime;
    const cells = [];
    const times = LocalReader.readClocks(data, weights);
    for (const [i, turn] of data.entries()) {
      const values = SheetVision.tensor(turn.move);
      const signals = [];
      let choices = values ? await predict(session, values, signals) : [];
      if (!turn.verifyOnly && values && (choices[0]?.[1] ?? 0) < 0.96)
        await predict(session, sharpen(values), signals);
      if (turn.alternate) {
        const alt = SheetVision.tensor(turn.alternate);
        if (alt) {
          const additional = [];
          const words = await predict(session, alt, additional);
          choices = combineViews(choices, words);
          signals.push(...additional);
        }
      }
      cells.push({
        ...LocalReader.cell(turn, choices, times[i]),
        signals,
        readerVersion: turn.alternate ? 12 : 11,
      });
      self.postMessage({ progress: i + 1, proof: turn.verifyOnly ? choices.slice(0, 2) : undefined });
    }
    self.postMessage({ cells });
  } catch (err) {
    self.postMessage({ error: err.message || "Reader unavailable" });
  }
};
