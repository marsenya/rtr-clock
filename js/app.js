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

const [photo, mean] = await Promise.all(['assets/background.jpg', 'assets/mean.jpg'].map(async src => {
  const img = new Image();
  img.src = src;
  await img.decode().catch(() => {});
  return img;
}));
if (!photo.naturalWidth || !mean.naturalWidth) return fail('Не загрузились картинки из папки assets.');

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
  [['uTex', photo], ['uMean', mean], ['uVideo', mean]].forEach(([name, img], unit) => {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    upload(img);                       // пока видео не пошло, движения просто нет
    gl.uniform1i(gl.getUniformLocation(prog, name), unit);
  });
  U = {};
  for (const n of ['uRes','uCenter','uScale','uInv','uTime']) U[n] = gl.getUniformLocation(prog, n);
  gl.uniformMatrix3fv(U.uInv, false, invert([
    132.662637, -45.825641, 662.677653,
    -67.54048, 155.393403, 362.967552,
    -0.07571937, -0.06951252, 1]));
}
function invert([a,b,c,d,e,f,g,h,i]) {       // результат по столбцам, как ждёт WebGL
  const A = e*i-f*h, B = f*g-d*i, C = d*h-e*g, det = a*A + b*B + c*C;
  return new Float32Array([A, B, C, c*h-b*i, a*i-c*g, b*g-a*h, b*f-c*e, c*d-a*f, a*e-b*d]
    .map(x => x/det));
}
function upload(source) {          // в активный слот; последним активен слот видео
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
}

function resize() {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(canvas.clientWidth*dpr), h = Math.round(canvas.clientHeight*dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  // заполняем экран, но часы всегда видны целиком
  const s = Math.min(Math.max(w/1376, h/768), w/420, h/430);
  const fit = (want, size, view) => view >= size ? size/2 : Math.min(Math.max(want, view/2), size - view/2);
  gl.viewport(0, 0, w, h);
  gl.uniform2f(U.uRes, w, h);
  gl.uniform1f(U.uScale, s);
  gl.uniform2f(U.uCenter, fit(680, 1376, w/s), fit(377, 768, h/s));
}

let lastFrame = -1;
function draw() {
  resize();
  if (video.readyState >= 2 && video.currentTime !== lastFrame) {
    lastFrame = video.currentTime; upload(video);
  }
  // выбранный пояс: сдвигаем время и читаем его как UTC
  const off = $('zone').value;
  const t = new Date(off === '' ? Date.now() : Date.now() + off*3600000);
  const sec = off === '' ? t.getSeconds() : t.getUTCSeconds();       // целое - секунда идёт рывками
  const min = (off === '' ? t.getMinutes() : t.getUTCMinutes()) + sec/60;
  const hour = (off === '' ? t.getHours() : t.getUTCHours())%12 + min/60;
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
// Одна минута из записи: тиканье, перезвон на 45-й секунде, конец на 60-й
const LENGTH = 60;
const TICK_SHIFT = 0.02;      // щелчок в записи чуть позже начала секунды
let ctx, buffer, loading, node = null, booked = 0;

const wall = () => Date.now()/1000;

async function loadAudio() {
  if (navigator.audioSession) navigator.audioSession.type = 'playback';   // iPhone в беззвучном режиме
  ctx = new (window.AudioContext || window.webkitAudioContext)();
  ctx.resume();
  buffer = await ctx.decodeAudioData(await (await fetch('assets/music.m4a')).arrayBuffer());
}
async function unlock() {
  if (!loading) loading = loadAudio();
  try { await loading; await ctx.resume(); return true; }
  catch { loading = null; fail('Не удалось загрузить звук. Обновите страницу.'); return false; }
}
function label() { $('sound').textContent = node ? '⏹ Остановить' : '▶ Звук (1 минута)'; }
function stop() {
  if (node) { node.onended = null; node.stop(); node = null; }
  label();
}
// delay - через сколько секунд начать, offset - с какого места записи
function play(delay, offset) {
  stop();
  node = ctx.createBufferSource();
  node.buffer = buffer;
  node.connect(ctx.destination);
  node.start(ctx.currentTime + delay, offset + TICK_SHIFT, LENGTH - offset - TICK_SHIFT);
  node.onended = () => { node = null; label(); };
  label();
}

const MODES = [['перед каждым часом', 3600], ['каждые 15 мин', 900], ['каждую минуту', 60], ['выкл.', 0]];
let mode = 0;
try { mode = (+localStorage.getItem('autoMode') || 0) % MODES.length; } catch {}
const showMode = () => $('mode').textContent = '⏰ Авто: ' + MODES[mode][0];
showMode(); label();

// авто: минута звука заканчивается ровно на границе часа / четверти / минуты
setInterval(() => {
  const period = MODES[mode][1];
  if (!period || !ctx || !buffer || ctx.state !== 'running') return;
  const now = wall();
  const end = Math.ceil((now + 0.5)/period)*period;
  const delay = end - LENGTH - now;
  if (end !== booked && !node && delay < 1.5 && delay > -LENGTH + 2) {
    booked = end;
    const lead = Math.max(delay, 0.05 + (1 - (now + 0.05) % 1) % 1);
    play(lead, Math.max(0, Math.round(now + lead - (end - LENGTH))));
  }
}, 250);

/* ---------- управление ---------- */
$('sound').onclick = async () => {
  if (node) return stop();
  if (await unlock()) play(1 - (wall() % 1), 0);     // с начала секунды, чтобы тики совпали
};
$('mode').onclick = async () => {
  mode = (mode + 1) % MODES.length; booked = 0; showMode();
  try { localStorage.setItem('autoMode', mode); } catch {}
  await unlock();
};
try { $('zone').value = localStorage.getItem('zone') || ''; } catch {}
$('zone').onchange = () => { $('zone').blur(); try { localStorage.setItem('zone', $('zone').value); } catch {} };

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
  hideTimer = setTimeout(() => { if (document.activeElement !== $('zone')) bar.classList.add('hidden'); else poke(); }, 4000);
}
async function keepAwake() {
  try { wake = await navigator.wakeLock.request('screen'); } catch {}
}
const resume = () => { video.play().catch(() => {}); if (ctx) ctx.resume(); keepAwake(); };
['pointermove','pointerdown','keydown'].forEach(e => addEventListener(e, poke));
addEventListener('pointerdown', () => { if (video.paused) video.play().catch(() => {}); if (!wake || wake.released) keepAwake(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) resume(); });
poke(); resume();
})();
