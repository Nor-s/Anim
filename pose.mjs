// Shared by the browser and the desktop ONNX worker. Input is a letterboxed RGB square.
export const models = [
  [
    'move.onnx',
    'Xenova/movenet-singlepose-thunder/resolve/38296077a99667cdad67af5096ce7eeb9b327453/onnx/model.onnx',
    '3dca9f6e5f8a64dc9935a5be06fd8bf81bf01e696c9c05c6f2a650e0a401b763',
  ],
  [
    'bert.onnx',
    'bukuroo/MotionBERT3D-ONNX/resolve/e9befb8f323145aae51a597cefc8093efdf79934/motionbert3d_27.onnx',
    '5eeef926584f49fee32a6299e4df20a90c7ba871902ffa00624ad62ef4489b23',
  ],
];
export const joints =
  'hips right_hip right_knee right_ankle left_hip left_knee left_ankle spine chest nose head left_shoulder left_elbow left_wrist right_shoulder right_elbow right_wrist'.split(
    ' ',
  );
const mid = (a, b) => a.map((x, i) => (x + b[i]) / 2);

export async function detect(ort, session, rgb) {
  const t = new ort.Tensor('int32', Int32Array.from(rgb), [1, 256, 256, 3]);
  const out = (await session.run({ input: t })).output_0.data;
  const p = Array.from({ length: 17 }, (_, i) => [
    out[i * 3 + 1] * 2 - 1,
    out[i * 3] * 2 - 1,
    out[i * 3 + 2],
  ]);
  if (p.slice(5).filter((x) => x[2] > 0.25).length < 6) return null;
  // COCO to Human3.6M, including virtual pelvis, spine and thorax.
  const hip = mid(p[11], p[12]),
    chest = mid(p[5], p[6]);
  return [
    hip,
    p[12],
    p[14],
    p[16],
    p[11],
    p[13],
    p[15],
    mid(hip, chest),
    chest,
    p[0],
    mid(p[1], p[2]),
    p[5],
    p[7],
    p[9],
    p[6],
    p[8],
    p[10],
  ];
}

export async function lift(ort, session, poses, fps, progress = () => {}) {
  const frames = [];
  // Keep original timestamps. Never interpolate across a lost subject.
  for (let start = 0; start < poses.length; ) {
    if (!poses[start]) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end < poses.length && poses[end]) end++;
    for (let base = start; base < end; base += 19) {
      // Four context frames on each side, edge replication at shot boundaries.
      const window = Array.from(
        { length: 27 },
        (_, i) => poses[Math.max(start, Math.min(end - 1, base + i - 4))],
      );
      const input = new ort.Tensor('float32', Float32Array.from(window.flat(2)), [1, 27, 17, 3]);
      const out = (await session.run({ input })).output.data;
      for (let frame = base; frame < Math.min(end, base + 19); frame++) {
        const offset = (frame - base + 4) * 51,
          landmarks = {};
        joints.forEach((name, i) => {
          landmarks[name] = [0, 1, 2].map((k) => {
            const v = (out[offset + i * 3 + k] - out[offset + k]) * (k === 0 ? 1 : -1);
            if (!Number.isFinite(v)) throw Error('Invalid model output');
            return +v.toFixed(6);
          });
        });
        frames.push({ frame, landmarks });
      }
      progress(base, poses.length);
    }
    start = end;
  }
  if (!frames.length) throw Error('No person detected. Try a clear full-body shot.');
  return { format: 'anim-pose-v1', fps, length: poses.length, frames };
}
