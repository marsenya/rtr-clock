'use strict';
(async () => {
const $ = id => document.getElementById(id);
const canvas = $('screen'), video = $('bg'), bar = $('bar');
const fail = text => { $('error').textContent = text; $('error').hidden = false; };

if (location.protocol === 'file:')
  return fail('Открывайте сайт через хостинг или локальный сервер (python -m http.server), а не двойным щелчком.');

/* ---------- графика ---------- */
const gl = canvas.getContext('webgl', {antialias: false, alpha: false});
if (!gl) return fail('В этом браузере не работает WebGL.');

const [vs, fs] = await Promise.all(['shaders/clock.vert', 'shaders/clock.frag']
  .map(u => fetch(u).then(r => r.text())));

const poster = new Image();
poster.src = 'assets/poster.jpg';
await poster.decode().catch(() => {});

let U;
function initGL() {
  const prog = gl.createProgram();
  [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]].forEach(([type, src]) => {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  });
  gl.linkProgram(prog); gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
  for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
  U = {};
  for (const n of ['uRes','uCenter','uScale','uInv','uTime']) U[n] = gl.getUniformLocation(prog, n);
  gl.uniformMatrix3fv(U.uInv, false, invert([
    185.914351, -41.931637, 441.181737,
    -77.321093, 185.988935, 340.778505,
    -0.08977867, -0.08691857, 1]));
  upload(poster);
}
function invert([a,b,c,d,e,f,g,h,i]) {       // результат по столбцам, как ждёт WebGL
  const A = e*i-f*h, B = f*g-d*i, C = d*h-e*g, det = a*A + b*B + c*C;
  return new Float32Array([A, B, C, c*h-b*i, a*i-c*g, b*g-a*h, b*f-c*e, c*d-a*f, a*e-b*d]
    .map(x => x/det));
}
function upload(source) {
  if (source === poster && !poster.naturalWidth) return;
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth*dpr), h = Math.round(canvas.clientHeight*dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  // заполняем экран, но часы всегда видны целиком
  const s = Math.min(Math.max(w/960, h/720), w/540, h/510);
  const fit = (want, size, view) => view >= size ? size/2 : Math.min(Math.max(want, view/2), size - view/2);
  gl.viewport(0, 0, w, h);
  gl.uniform2f(U.uRes, w, h);
  gl.uniform1f(U.uScale, s);
  gl.uniform2f(U.uCenter, fit(465, 960, w/s), fit(360, 720, h/s));
}

let lastFrame = -1;
function draw() {
  resize();
  if (video.readyState >= 2 && video.currentTime !== lastFrame) {
    lastFrame = video.currentTime; upload(video);
  }
  const t = new Date();
  const sec = t.getSeconds() + t.getMilliseconds()/1000;
  const min = t.getMinutes() + sec/60;
  const hour = t.getHours()%12 + min/60;
  const TAU = Math.PI*2;
  gl.uniform3f(U.uTime, hour/12*TAU, min/60*TAU, sec/60*TAU);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  requestAnimationFrame(draw);
}
initGL();
canvas.addEventListener('webglcontextlost', e => e.preventDefault());
canvas.addEventListener('webglcontextrestored', () => { initGL(); lastFrame = -1; });
requestAnimationFrame(draw);

/* ---------- звук ---------- */
const TICK_SHIFT = 0.02;       // щелчок в записи чуть позже начала секунды
const FIRST_STRIKE = 2.04;     // первый удар перезвона от начала файла
const CHIME_LEN = 14;
let ctx, buffers, tick, tickGain, on = false, loading;
let chimeNode = null, chimeBooked = 0, anchor = 0;

const wall = () => Date.now()/1000;

async function loadAudio() {
  if (navigator.audioSession) navigator.audioSession.type = 'playback';   // iPhone в беззвучном режиме
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume();
  buffers = await Promise.all(['assets/tick.wav', 'assets/chime.m4a'].map(async u =>
    ctx.decodeAudioData(await (await fetch(u)).arrayBuffer())));
  tickGain = ctx.createGain();
  tickGain.connect(ctx.destination);
}
function startTicks() {
  stopTicks();
  tick = ctx.createBufferSource();
  tick.buffer = buffers[0]; tick.loop = true; tick.connect(tickGain);
  const when = ctx.currentTime + 0.05, at = wall() + 0.05 + (ctx.outputLatency || 0);
  tick.start(when, (at + TICK_SHIFT) % buffers[0].duration);
  anchor = wall() - ctx.currentTime;
}
function stopTicks() { if (tick) { tick.stop(); tick = null; } }

function chime(delay) {
  if (chimeNode) chimeNode.stop();
  const node = ctx.createBufferSource(), g = ctx.createGain();
  node.buffer = buffers[1]; node.connect(g).connect(ctx.destination);
  const t0 = ctx.currentTime + Math.max(delay, 0);
  // в записи перезвона уже есть тиканье - на это время глушим основной цикл
  tickGain.gain.cancelScheduledValues(ctx.currentTime);
  tickGain.gain.setValueAtTime(1, t0);
  tickGain.gain.linearRampToValueAtTime(0, t0 + 0.3);
  tickGain.gain.setValueAtTime(0, t0 + CHIME_LEN - 1.2);
  tickGain.gain.linearRampToValueAtTime(1, t0 + CHIME_LEN);
  node.start(t0, Math.max(-delay, 0));
  node.onended = () => { if (chimeNode === node) chimeNode = null; };
  chimeNode = node;
}

const MODES = [['каждый час', 3600], ['каждые 15 мин', 900], ['выкл.', 0]];
let mode = 0;
try { mode = (+localStorage.getItem('chimeMode') || 0) % MODES.length; } catch {}
const showMode = () => $('mode').textContent = '🔔 Перезвон: ' + MODES[mode][0];
showMode();

setInterval(() => {
  if (!on || ctx.state !== 'running') return;
  if (Math.abs(wall() - ctx.currentTime - anchor) > 0.06) startTicks();   // подстройка под системные часы
  const period = MODES[mode][1];
  if (!period) return;
  const next = Math.ceil((wall() - 1)/period)*period;       // границы часа/четверти
  const delay = next - FIRST_STRIKE - wall();
  if (next !== chimeBooked && delay < 1.5 && delay > -FIRST_STRIKE) {
    chimeBooked = next;
    chime(delay);
  }
}, 250);

async function setSound(state) {
  if (!ctx) loading = loadAudio();
  try { await loading; } catch { loading = ctx = null; return fail('Не удалось загрузить звук. Обновите страницу.'); }
  on = state;
  if (on) { await ctx.resume(); startTicks(); }
  else { stopTicks(); if (chimeNode) chimeNode.stop(); await ctx.suspend(); }
  $('sound').textContent = on ? '🔊 Звук включён' : '🔇 Включить звук';
}

/* ---------- управление ---------- */
$('sound').onclick = () => setSound(!on);
$('mode').onclick = () => {
  mode = (mode + 1) % MODES.length; chimeBooked = 0; showMode();
  try { localStorage.setItem('chimeMode', mode); } catch {}
};
$('play').onclick = async () => {
  if (!on) await setSound(true);
  if (on) chime(1 - (wall() % 1));          // с начала секунды, чтобы тики совпали
};

const root = document.documentElement;
const goFull = root.requestFullscreen || root.webkitRequestFullscreen;
if (!goFull) $('full').hidden = true;
$('full').onclick = () => (document.fullscreenElement || document.webkitFullscreenElement)
  ? (document.exitFullscreen || document.webkitExitFullscreen).call(document)
  : goFull.call(root);

let hideTimer, wake;
function poke() {
  bar.classList.remove('hidden');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => bar.classList.add('hidden'), 4000);
}
async function keepAwake() {
  try { wake = await navigator.wakeLock.request('screen'); } catch {}
}
const resume = () => { video.play().catch(() => {}); if (on) ctx.resume().then(startTicks); keepAwake(); };
['pointermove','pointerdown','keydown'].forEach(e => addEventListener(e, poke));
addEventListener('pointerdown', () => { if (video.paused) video.play().catch(() => {}); if (!wake || wake.released) keepAwake(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
poke(); resume();
})();
