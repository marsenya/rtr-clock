#!/usr/bin/env python3
"""Сборка ассетов из исходной записи: python3 build_assets.py запись.mp4 ../assets
Нужны ffmpeg и numpy. Убирает из кадров старые стрелки и секундный сектор, режет звук."""
import sys, subprocess, numpy as np

src, out = sys.argv[1], sys.argv[2].rstrip('/')
W, Hh, FPS = 960, 720, 25
import os, tempfile
# кадры держим на диске (около 4,5 ГБ), чтобы не занимать оперативную память
tmp = tempfile.NamedTemporaryFile(suffix='.raw', delete=False).name
subprocess.run(['ffmpeg','-v','error','-y','-i',src,'-pix_fmt','rgb24','-f','rawvideo',tmp], check=True)
v = np.memmap(tmp, np.uint8, 'r').reshape(-1, Hh, W, 3)

# перспектива циферблата: единичный круг -> пиксели кадра
H = np.array([[185.914351, -41.931637, 441.181737],
              [-77.321093, 185.988935, 340.778505],
              [-0.08977867, -0.08691857, 1.0]])
Hi = np.linalg.inv(H)
yy, xx = np.mgrid[0:Hh, 0:W]
w = Hi[2,0]*xx + Hi[2,1]*yy + Hi[2,2]
U = (Hi[0,0]*xx + Hi[0,1]*yy + Hi[0,2]) / w
V = (Hi[1,0]*xx + Hi[1,1]*yy + Hi[1,2]) / w
face = np.hypot(U, V) < 0.935
ys, xs = np.nonzero(face)
u, vv = U[ys,xs], V[ys,xs]

def to_px(x, y):
    d = H[2,0]*x + H[2,1]*y + 1
    px = np.rint((H[0,0]*x + H[0,1]*y + H[0,2]) / d).astype(int)
    py = np.rint((H[1,0]*x + H[1,1]*y + H[1,2]) / d).astype(int)
    return np.clip(px,0,W-1), np.clip(py,0,Hh-1)

PIV = (-0.044, -0.050)          # ось стрелок
SW = (-0.022, -0.025)           # центр сектора

def seg(a, b, a0, a1, r):
    return np.hypot(a - np.clip(a, a0, a1), b) - r

def hands_mask(x, y, t):
    dx, dy = x - PIV[0], y - PIV[1]
    m = np.hypot(dx, dy) < 0.068
    for deg, long, ring, rr in ((-18.7 + t*0.1, 0.855, 0.54, 0.075), (147.3 + t/120, 0.74, 0.505, 0.080)):
        r = np.radians(deg)
        a = dx*np.sin(r) - dy*np.cos(r)
        b = dx*np.cos(r) + dy*np.sin(r)
        m |= seg(a, b, -0.24, ring, 0.052) < 0
        m |= seg(a, b, ring, long, 0.034) < 0
        for c, q in ((ring, rr), (-0.27, 0.070), (0.70 if long > 0.8 else 0.60, 0.047)):
            m |= np.hypot(a - c, b) < q
    return m

GD = [0,20,40,60,80,100,118,130,360]
GV = [1.66,1.61,1.48,1.33,1.17,0.98,0.85,0.80,0.80]

def gain(delta):
    d = (delta + 180) % 360 - 180
    k = np.clip((d - 0.0) / 2.0, 0, 1)      # резкий передний край
    return 0.80 + (np.interp(d % 360, GD, GV) - 0.80)*k

mean = np.zeros((Hh, W, 3), np.float32)
for i in range(1500):
    mean += v[i]
mean /= 1500
bright = mean.sum(2) > 250               # цифры и точки - из них не заполняем

def fill_map(t):
    """Для пикселей под стрелками: откуда взять фон (поворот вокруг оси в обе стороны)."""
    idx = np.nonzero(hands_mask(u, vv, t))[0]
    dx, dy = u[idx] - PIV[0], vv[idx] - PIV[1]
    # у самой оси вокруг только стрелки - берём фон чуть дальше от центра
    rad = np.hypot(dx, dy) + 1e-6
    k0 = np.maximum(1, 0.095/rad)
    dx, dy = dx*k0, dy*k0
    res = []
    for s in (1, -1):
        px, py = xs[idx].copy(), ys[idx].copy()
        dist = np.full(len(idx), 999.0)
        for k in range(2, 120):
            a = s*np.radians(k*1.5)
            x = PIV[0] + dx*np.cos(a) - dy*np.sin(a)
            y = PIV[1] + dx*np.sin(a) + dy*np.cos(a)
            qx, qy = to_px(x, y)
            ok = (dist == 999) & ~hands_mask(x, y, t) & ~bright[qy, qx]
            px[ok], py[ok], dist[ok] = qx[ok], qy[ok], k
        res.append((px, py, dist))
    return idx, res

phi = np.degrees(np.arctan2(u - SW[0], -(vv - SW[1])))
lum_w = 1 - np.clip((mean[ys,xs].mean(1) - 90)/70, 0, 1)   # белые детали не трогаем
maps = {}

def clean(i):
    t = i / FPS
    f = v[i].astype(np.float32)
    delta = t*6 - 1.0 - phi
    g = 1 + (gain(delta) - 1)*lum_w
    f[ys, xs] = np.clip(f[ys, xs] / g[:, None], 0, 255)
    # шов на переднем крае сектора сглаживаем соседями по углу
    d = (delta + 180) % 360 - 180
    band = np.nonzero((d > -1.5) & (d < 3.5) & (lum_w > 0.5) & (np.hypot(u,vv) > 0.04))[0]
    if len(band):
        acc = 0
        for target in (-2.5, 4.5):
            a = np.radians(d[band] - target)
            dx, dy = u[band] - SW[0], vv[band] - SW[1]
            qx, qy = to_px(SW[0] + dx*np.cos(a) - dy*np.sin(a), SW[1] + dx*np.sin(a) + dy*np.cos(a))
            acc = acc + f[qy, qx]*0.5
        f[ys[band], xs[band]] = acc
    key = i // 25
    if key not in maps:
        maps[key] = fill_map(key + 0.5)
    idx, ((x1,y1,d1), (x2,y2,d2)) = maps[key]
    w1 = (d2 / (d1 + d2))[:, None]
    f[ys[idx], xs[idx]] = f[y1, x1]*w1 + f[y2, x2]*(1 - w1)
    return f

N, X = 2125, 75                  # петля 85 с с кроссфейдом 3 с
enc = subprocess.Popen(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{Hh}',
    '-r',str(FPS),'-i','-','-c:v','libx264','-preset','slow','-crf','26','-pix_fmt','yuv420p',
    '-g','50','-movflags','+faststart',f'{out}/background.mp4'], stdin=subprocess.PIPE)
for n in range(N):
    i = n + X
    f = clean(i)
    k = (i - N) / X
    if k > 0:
        f = f*(1-k) + clean(i - N)*k
    b = np.clip(f + 0.5, 0, 255).astype(np.uint8)
    if n == 0:
        subprocess.run(['ffmpeg','-v','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s',f'{W}x{Hh}',
                        '-i','-','-q:v','3',f'{out}/poster.jpg'], input=b.tobytes(), check=True)
    enc.stdin.write(b.tobytes())
enc.stdin.close(); enc.wait()

# звук: 30 тиков по кругу (начало каждого тика ровно на целой секунде) и перезвон
def cut(a, d, name, extra=()):
    subprocess.run(['ffmpeg','-v','error','-y','-ss',str(a),'-t',str(d),'-i',src,'-vn','-ac','1',
                    '-ar','32000',*extra,f'{out}/{name}'], check=True)
cut(3.0, 30.0, 'tick.wav')
cut(46.0, 14.0, 'chime.m4a', ['-af','afade=t=in:d=0.3,afade=t=out:st=12.8:d=1.2','-b:a','128k'])
del v
os.remove(tmp)
