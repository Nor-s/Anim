import { models, detect, lift } from './pose.mjs?v=21fb9f7c7aad';

const runtime = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/';
const sessions = [];
// Byte lengths for the two pinned, checksum-verified revisions in pose.mjs.
const sizes = [25067197, 169607146];

async function download(i, signal, status) {
  const response = await fetch('https://huggingface.co/' + models[i][1], { signal });
  if (!response.ok) throw Error('Model download failed. Choose local weights below.');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(sizes[i]);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) {
      await reader.cancel();
      throw Error('Unexpected model size.');
    }
    bytes.set(value, offset);
    offset += value.length;
    const fraction = offset / bytes.length;
    status('Loading ' + labels[i] + ' · ' + Math.floor(fraction * 100) + '%', fraction);
  }
  if (offset !== bytes.length) throw Error('Incomplete download. Try again.');
  return bytes.buffer;
}

const labels = ['MoveNet', 'MotionBERT'];

async function prepare(ort, weights, signal, status) {
  const files = Array.from(weights).sort((a, b) => a.size - b.size);
  if (files.length && files.length !== 2) throw Error('Select both ONNX files together.');
  for (let i = 0; i < models.length; ++i) {
    if (sessions[i]) continue;
    signal.throwIfAborted();
    status('Loading ' + labels[i] + '…');
    const bytes = files.length ? await files[i].arrayBuffer() : await download(i, signal, status);
    status('Preparing ' + labels[i] + '…');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (Array.from(hash, (x) => x.toString(16).padStart(2, '0')).join('') !== models[i][2])
      throw Error('Invalid ' + labels[i] + ' model.');
    signal.throwIfAborted();
    sessions[i] = await ort.InferenceSession.create(new Uint8Array(bytes), {
      executionProviders: ['wasm'],
    });
  }
}

function waitFor(video, event, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const cleanup = new AbortController();
    const options = { signal: cleanup.signal };
    const timer = setTimeout(fail, 15000);
    function finish() {
      clearTimeout(timer);
      cleanup.abort();
    }
    function fail() {
      finish();
      reject(Error('Cannot decode this video. Try an H.264 MP4.'));
    }
    video.addEventListener(
      event,
      () => {
        finish();
        resolve();
      },
      options,
    );
    video.addEventListener('error', fail, options);
    signal.addEventListener('abort', fail, options);
  });
}

async function extract(file, fps, weights, signal, status) {
  if (/\.json$/i.test(file.name)) {
    if (file.size > 16000000) throw Error('Pose file too large.');
    return file.text();
  }
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(file);
  try {
    video.src = url;
    await waitFor(video, 'loadeddata', signal);
    const n = Math.ceil(video.duration * fps);
    if (!Number.isFinite(n) || n < 1 || n > 3600)
      throw Error('Use a shorter video or lower FPS. Maximum 3,600 frames.');
    status('Loading ONNX Runtime…');
    const ort = await import(runtime + 'ort.min.mjs');
    ort.env.wasm.wasmPaths = runtime;
    ort.env.wasm.numThreads = 1;
    await prepare(ort, weights, signal, status);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    const scale = 256 / Math.max(video.videoWidth, video.videoHeight);
    const w = video.videoWidth * scale,
      h = video.videoHeight * scale;
    const poses = [],
      rgb = new Uint8Array(256 * 256 * 3);
    for (let i = 0; i < n; ++i) {
      signal.throwIfAborted();
      status('Tracking joints · ' + (i + 1) + ' / ' + n, (0.8 * i) / n);
      // The decoder can discard the initial frame while the models download.
      video.currentTime = i / fps;
      await waitFor(video, 'seeked', signal);
      g.fillRect(0, 0, 256, 256);
      g.drawImage(video, (256 - w) / 2, (256 - h) / 2, w, h);
      const pixels = g.getImageData(0, 0, 256, 256).data;
      for (let a = 0, b = 0; a < pixels.length; a++) if (a % 4 !== 3) rgb[b++] = pixels[a];
      poses.push(await detect(ort, sessions[0], rgb));
    }
    status('Reconstructing 3D pose…', 0.8);
    const result = await lift(ort, sessions[1], poses, fps, (i) => {
      signal.throwIfAborted();
      status('Reconstructing 3D pose…', 0.8 + (0.2 * i) / n);
    });
    return JSON.stringify(result);
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}

export function openVideo(job, actor) {
  const dialog = document.createElement('dialog');
  dialog.id = 'video-motion';
  dialog.innerHTML = `
    <style>
    #video-motion {color-scheme:dark;background:#222532;color:#f1f2fa;border:1px solid #4a5066;
      border-radius:14px;padding:24px;width:min(410px,80vw);font:14px/1.5 system-ui;box-shadow:0 16px 60px #0008}
    #video-motion::backdrop {background:#090b13a6}
    #video-motion h2 {font-size:19px;margin:0}
    #video-motion p,#video-motion details {color:#bfc3d5;font-size:13px}
    #video-motion strong {color:#c5b6ff;overflow-wrap:anywhere}
    #video-motion [hidden] {display:none}
    #video-motion label {display:block;margin:16px 0 5px}
    #video-motion input {box-sizing:border-box;max-width:100%;border:1px solid #484e62;background:#171a25;padding:9px;border-radius:6px}
    #video-motion input[type=file],#video-motion progress {width:100%}
    #video-motion input[type=number] {width:76px;margin-left:10px}
    #video-motion progress {accent-color:#ac96fe}
    #video-motion button {padding:9px 15px;border:0;border-radius:7px;font:600 13px system-ui;cursor:pointer}
    #video-motion button:disabled {opacity:.45;cursor:default}
    #video-motion button[type=submit] {background:#b9a5ff;color:#191529}
    #video-motion footer {display:flex;justify-content:flex-end;gap:8px;margin-top:20px}
    #video-motion summary {cursor:pointer}
    #video-motion [role=status] {overflow-wrap:anywhere;color:#ded7ff}
    </style>
    <form>
      <h2>Video to Motion</h2>
      <p>New clip for <strong></strong></p>
      <label for="source">Video or .pose.json</label>
      <input id="source" type="file" accept="video/*,.json" required>
      <label>Sample FPS <input id="fps" type="number" min="1" max="60" value="24" required></label>
      <p>Use a full-body video of one person. Up to 3,600 frames. Processing stays in this browser.</p>
      <label id="export"><input type="checkbox"> Also save a .pose.json copy</label>
      <details><summary>Local ONNX models (optional)</summary>
      <p>Select MoveNet Thunder and MotionBERT together.</p>
      <input id="weights" type="file" accept=".onnx" multiple></details>
      <p role="status"></p><progress max="1" hidden></progress>
      <footer><button type="button">Cancel</button><button type="submit" disabled>Import as new clip</button></footer>
    </form>`;
  const find = (s) => dialog.querySelector(s);
  const source = find('#source'),
    weights = find('#weights'),
    fps = find('#fps');
  const submit = find('[type=submit]'),
    progress = find('progress');
  const controller = new AbortController();
  const status = (message, fraction) => {
    find('[role=status]').textContent = message;
    progress.hidden = fraction === undefined;
    if (!progress.hidden) progress.value = fraction;
  };
  find('strong').textContent = actor;
  const refresh = () => {
    const file = source.files[0];
    fps.disabled = /\.json$/i.test(file?.name);
    find('#export').hidden = fps.disabled;
    submit.disabled = !file;
    status(
      fps.disabled
        ? 'Using the frame rate stored in the pose file.'
        : sessions.length === 2
          ? 'Models ready.'
          : 'First video import downloads about 195 MB of model weights.',
    );
  };
  source.onchange = refresh;
  refresh();
  const cancel = () => {
    controller.abort();
    job.state = -1;
    dialog.close();
    dialog.remove();
  };
  dialog.oncancel = cancel;
  find('[type=button]').onclick = cancel;
  find('form').onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const file = source.files[0];
    source.disabled = weights.disabled = fps.disabled = submit.disabled = true;
    try {
      job.json = await extract(file, Number(fps.value), weights.files, controller.signal, status);
      controller.signal.throwIfAborted();
      job.name = file.name.replace(/(\.pose)?\.[^.]+$/i, '') || 'Take';
      if (!/\.json$/i.test(file.name) && find('#export input').checked) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([job.json], { type: 'application/json' }));
        a.download = job.name + '.pose.json';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      }
      job.state = 2;
      dialog.close();
      dialog.remove();
    } catch (e) {
      if (controller.signal.aborted) return;
      source.disabled = weights.disabled = false;
      refresh();
      status(e.message);
    }
  };
  document.body.append(dialog);
  dialog.showModal();
}
