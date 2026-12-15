import { models, detect, lift, joints } from './pose.mjs';
const $ = (s) => document.querySelector(s);
const video = $('video'),
  canvas = $('canvas'),
  ctx = canvas.getContext('2d');
const run = $('#run'),
  save = $('#save'),
  seek = $('#seek'),
  play = $('#play');
const status = (text) => ($('[role=status]').textContent = text);
const runtime = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const url = (m) => 'https://huggingface.co/' + m[1];
$('#move').href = url(models[0]);
$('#bert').href = url(models[1]);
let angle = 0.22,
  data,
  file,
  timer,
  sessions,
  busy = false,
  cancelled = false,
  controller,
  radius = 1.1;
const sample = [
  [0, 0, 0],
  [-0.15, 0, 0],
  [-0.23, -0.42, 0.12],
  [-0.26, -0.83, 0],
  [0.15, 0, 0],
  [0.22, -0.42, -0.1],
  [0.28, -0.83, -0.2],
  [0, 0.26, 0],
  [0, 0.52, 0],
  [0, 0.63, 0.09],
  [0, 0.75, 0],
  [0.25, 0.52, 0],
  [0.46, 0.72, 0.08],
  [0.49, 1, 0.14],
  [-0.25, 0.52, 0],
  [-0.45, 0.34, 0],
  [-0.26, 0.15, 0.24],
];
function draw() {
  const index = +seek.value;
  const frame = data?.frames[index];
  const points = frame ? joints.map((k) => frame.landmarks[k]) : sample;
  ctx.clearRect(0, 0, 900, 720);
  const scale = 265 / (data ? radius : 1.1);
  const project = ([x, y, z]) => [
    450 + scale * (Math.cos(angle) * x + Math.sin(angle) * z),
    352 - scale * y,
  ];
  const p = points.map(project);
  ctx.lineCap = 'round';
  for (const [chain, color] of [
    [[0, 7, 8, 9, 10], '#edf4f5'],
    [[0, 1, 2, 3], '#78adff'],
    [[8, 14, 15, 16], '#78adff'],
    [[0, 4, 5, 6], '#66edbd'],
    [[8, 11, 12, 13], '#66edbd'],
  ]) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 10;
    ctx.beginPath();
    for (const i of chain) ctx.lineTo(...p[i]);
    ctx.stroke();
  }
  for (const q of p) {
    ctx.beginPath();
    ctx.arc(...q, 9, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
  }
  $('output').textContent = data ? frame.frame + 1 + ' / ' + data.length : '0 / 0';
}
canvas.onpointerdown = (e) => canvas.setPointerCapture(e.pointerId);
canvas.onpointermove = (e) => {
  if (canvas.hasPointerCapture(e.pointerId)) {
    angle += e.movementX * 0.015;
    draw();
  }
};
$('#reset').onclick = () => {
  angle = 0;
  draw();
};
draw();
function pause() {
  clearInterval(timer);
  timer = null;
  play.textContent = '▶ 재생';
}
function show() {
  video.currentTime = data.frames[+seek.value].frame / data.fps;
  draw();
}
seek.oninput = () => {
  pause();
  show();
};
play.onclick = () => {
  if (timer) return pause();
  play.textContent = 'Ⅱ 정지';
  const origin = performance.now() - (data.frames[+seek.value].frame / data.fps) * 1000;
  timer = setInterval(() => {
    const t = Math.floor(((performance.now() - origin) * data.fps) / 1000) % data.length;
    const i = data.frames.findLastIndex((f) => f.frame <= t);
    if (i >= 0 && i !== +seek.value) {
      seek.value = i;
      show();
    }
  }, 20);
};
function choose(f) {
  if (!f || busy) return;
  $('progress').value = 0;
  pause();
  file = f;
  data = null;
  seek.value = seek.max = 0;
  draw();
  $('#hint').textContent = '예시 자세 · 드래그해서 회전';
  run.disabled = save.disabled = seek.disabled = play.disabled = true;
  if (video.src) URL.revokeObjectURL(video.src);
  video.hidden = false;
  $('#empty').hidden = true;
  video.onloadedmetadata = () => {
    run.disabled = false;
    status(file.name + ' · ' + video.duration.toFixed(2) + '초');
  };
  video.onerror = () => status('이 브라우저에서 열 수 없는 영상입니다.');
  video.src = URL.createObjectURL(f);
}
$('#file').onchange = (e) => choose(e.target.files[0]);
$('#drop').ondragover = (e) => e.preventDefault();
$('#drop').ondrop = (e) => {
  e.preventDefault();
  choose(e.dataTransfer.files[0]);
};
$('#weights').onchange = () => {
  sessions?.forEach((session) => session.release());
  sessions = null;
};
function check() {
  if (cancelled) throw Error('취소했습니다.');
}
async function load(ort) {
  const files = Array.from($('#weights').files).sort((a, b) => a.size - b.size);
  if (files.length && files.length !== 2) throw Error('ONNX 모델 두 개를 함께 선택하세요.');
  const loaded = [];
  for (let i = 0; i < 2; i++) {
    check();
    status(['MoveNet', 'MotionBERT'][i] + ' 모델 준비 중…');
    let bytes;
    if (files.length) bytes = await files[i].arrayBuffer();
    else {
      const res = await fetch(url(models[i]), { signal: controller.signal });
      if (!res.ok) throw Error('모델을 불러올 수 없습니다. 아래에서 직접 선택하세요.');
      bytes = await res.arrayBuffer();
    }
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    if (hash !== models[i][2]) throw Error('모델 파일을 확인하세요.');
    loaded.push(
      await ort.InferenceSession.create(new Uint8Array(bytes), { executionProviders: ['wasm'] }),
    );
  }
  return loaded;
}
function sampleVideo(t) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      video.onseeked = null;
      reject(Error('영상 프레임 읽기 실패'));
    }, 10000);
    video.onseeked = () => {
      clearTimeout(timeout);
      video.onseeked = null;
      resolve();
    };
    video.currentTime = t;
  });
}
run.onclick = async () => {
  if (busy) {
    cancelled = true;
    controller.abort();
    return;
  }
  controller = new AbortController();
  const fps = +$('#fps').value,
    n = Math.ceil(video.duration * fps);
  if (!Number.isFinite(n) || n < 1 || n > 3600)
    return status('3600프레임 이하로 영상을 자르거나 FPS를 낮춰 주세요.');
  pause();
  busy = true;
  cancelled = false;
  video.pause();
  video.controls = false;
  save.disabled =
    seek.disabled =
    play.disabled =
    $('#file').disabled =
    $('#fps').disabled =
    $('#weights').disabled =
      true;
  run.textContent = '취소';
  $('progress').value = 0;
  try {
    const ort = await import(runtime + 'ort.min.mjs');
    ort.env.wasm.wasmPaths = runtime;
    ort.env.wasm.numThreads = 1;
    sessions ??= await load(ort);
    const c = document.createElement('canvas');
    c.width = c.height = 256;
    const g = c.getContext('2d', { willReadFrequently: true });
    const s = 256 / Math.max(video.videoWidth, video.videoHeight);
    const w = video.videoWidth * s,
      h = video.videoHeight * s;
    const poses = [];
    for (let i = 0; i < n; i++) {
      check();
      status('관절 추출 중 · ' + (i + 1) + ' / ' + n);
      await sampleVideo(i / fps);
      g.fillRect(0, 0, 256, 256);
      g.drawImage(video, (256 - w) / 2, (256 - h) / 2, w, h);
      const pixels = g.getImageData(0, 0, 256, 256).data;
      const rgb = new Uint8Array(256 * 256 * 3);
      for (let a = 0, b = 0; a < pixels.length; a++) if (a % 4 !== 3) rgb[b++] = pixels[a];
      poses.push(await detect(ort, sessions[0], rgb));
      $('progress').value = (0.8 * (i + 1)) / n;
    }
    status('3D 자세 복원 중…');
    const result = await lift(ort, sessions[1], poses, fps, (i) => {
      check();
      $('progress').value = 0.8 + (0.2 * i) / n;
    });
    check();
    data = result;
    radius = Math.max(
      0.01,
      ...data.frames.map((f) => Math.max(...joints.map((k) => Math.hypot(...f.landmarks[k])))),
    );
    seek.max = data.frames.length - 1;
    seek.value = 0;
    show();
    $('progress').value = 1;
    $('#hint').textContent = '드래그해서 회전';
    status(data.frames.length + ' / ' + n + ' 프레임 추출 완료 · 골반 기준 3D 자세');
  } catch (e) {
    status(cancelled ? '취소했습니다.' : e.message);
  } finally {
    busy = false;
    run.textContent = '모션 추출';
    video.controls = true;
    $('#file').disabled = $('#fps').disabled = $('#weights').disabled = false;
    save.disabled = seek.disabled = play.disabled = !data;
  }
};
save.onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
  a.download = file.name + '.pose.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
