precision highp float;

uniform sampler2D uTex;
uniform vec2  uRes;       // размер холста, px
uniform vec2  uCenter;    // какая точка кадра 960x720 в центре экрана
uniform float uScale;     // px экрана на px кадра
uniform mat3  uInv;       // px кадра -> плоскость циферблата
uniform vec3  uTime;      // углы: час, минута, секунда (радианы)

const vec2 PIVOT = vec2(-0.044, -0.050);
const vec2 SWEEP = vec2(-0.022, -0.025);

float pingpong(float d, float m){ return m - abs(mod(d, 2.0*m) - m); }

// Яркость секундного сектора, снята с оригинала
float gainAt(float d){            // d - градусы позади переднего края
  if (d <  20.0) return mix(1.66, 1.61, d/20.0);
  if (d <  40.0) return mix(1.61, 1.48, (d-20.0)/20.0);
  if (d <  60.0) return mix(1.48, 1.33, (d-40.0)/20.0);
  if (d <  80.0) return mix(1.33, 1.17, (d-60.0)/20.0);
  if (d < 100.0) return mix(1.17, 0.98, (d-80.0)/20.0);
  if (d < 118.0) return mix(0.98, 0.85, (d-100.0)/18.0);
  if (d < 130.0) return mix(0.85, 0.80, (d-118.0)/12.0);
  return 0.80;
}

float line(vec2 p, vec2 a, vec2 b){
  vec2 d = b - a;
  return length(p - a - d*clamp(dot(p - a, d)/dot(d, d), 0.0, 1.0));
}
float seg(vec2 p, float a0, float a1, float r){
  return length(vec2(p.x - clamp(p.x, a0, a1), p.y)) - r;
}
float ring(vec2 p, float at, float outer, float inner){
  float d = length(p - vec2(at, 0.0));
  return max(d - outer, inner - d);
}
// две направляющие, сходящиеся к кольцу
float rails(vec2 p, float a0, float a1, float w0, float w1, float r){
  float k = clamp((p.x - a0)/(a1 - a0), 0.0, 1.0);
  return seg(vec2(p.x, abs(p.y) - mix(w0, w1, k)), a0, a1, r);
}
vec2 local(vec2 f, float ang){     // x - вдоль стрелки, y - поперёк
  vec2 d = f - PIVOT;
  return vec2(d.x*sin(ang) - d.y*cos(ang), d.x*cos(ang) + d.y*sin(ang));
}
float minuteHand(vec2 p){
  float d = rails(p, 0.0, 0.50, 0.026, 0.019, 0.0095);
  d = min(d, ring(p, 0.540, 0.057, 0.032));
  d = min(d, seg(p, 0.592, 0.845, 0.0105));
  d = min(d, ring(p, 0.700, 0.029, 0.012));
  d = min(d, rails(p, -0.225, 0.0, 0.019, 0.026, 0.0095));
  return min(d, ring(p, -0.272, 0.053, 0.031));
}
float hourHand(vec2 p){
  float d = rails(p, 0.0, 0.45, 0.027, 0.022, 0.0100);
  d = min(d, ring(p, 0.505, 0.064, 0.037));
  d = min(d, ring(p, 0.598, 0.029, 0.012));
  d = min(d, seg(p, 0.622, 0.730, 0.0115));
  d = min(d, rails(p, -0.225, 0.0, 0.020, 0.027, 0.0100));
  return min(d, ring(p, -0.272, 0.053, 0.031));
}

void paint(inout vec3 col, float d, float aa){
  float m = 1.0 - smoothstep(-aa, aa, d);
  float edge = smoothstep(-0.010, 0.0, d);
  vec3 metal = mix(vec3(0.86, 0.93, 1.0), vec3(0.36, 0.62, 0.88), edge*0.85);
  col = mix(col, metal, m);
}
void shade(inout vec3 col, float d){
  col *= 1.0 - 0.45*(1.0 - smoothstep(-0.008, 0.018, d));
}

void main(){
  vec2 frag = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec2 p = (frag - 0.5*uRes)/uScale + uCenter;

  // за пределами кадра 4:3 продолжаем сетку зеркально, не захватывая часы
  vec2 q = p;
  if (p.x < 2.0)   q.x = 2.0   + pingpong(2.0 - p.x, 195.0);
  if (p.x > 958.0) q.x = 958.0 - pingpong(p.x - 958.0, 225.0);
  if (p.y < 10.0)  q.y = 10.0  + pingpong(10.0 - p.y, 95.0);
  if (p.y > 716.0) q.y = 716.0 - pingpong(p.y - 716.0, 100.0);
  const vec2 SIZE = vec2(960.0, 720.0);
  vec3 col = texture2D(uTex, q/SIZE).rgb;
  float outside = length(max(max(-p, p - SIZE), 0.0));
  if (outside > 0.0) {                       // мягкое размытие, чтобы повтор не бросался в глаза
    float rad = min(outside*0.12, 14.0);
    for (int i = 0; i < 12; i++) {
      float a = float(i)*2.39996, k = sqrt((float(i) + 0.5)/12.0);
      col += texture2D(uTex, (q + rad*k*vec2(cos(a), sin(a)))/SIZE).rgb;
    }
    col /= 13.0;
  }
  col *= 1.0 - 0.5*smoothstep(0.0, 450.0, outside);

  // вершина цифры V: в записи её всегда задевала часовая стрелка
  float tip = min(line(p, vec2(520.8, 466.0), vec2(524.3, 462.6)), line(p, vec2(524.3, 462.6), vec2(529.8, 466.0)));
  col = mix(col, vec3(0.64, 0.83, 0.98), 1.0 - smoothstep(0.6, 2.0, tip));

  vec3 h = uInv*vec3(p, 1.0);
  vec2 f = h.xy/h.z;
  float r = length(f);
  float aa = 1.2/(185.0*uScale);

  if (r < 0.94 && outside <= 0.0) {
    // секундный сектор
    vec2 s = f - SWEEP;
    float phi = atan(s.x, -s.y);
    float d = mod(degrees(uTime.z - phi) - 1.0, 360.0);
    float g = gainAt(d);
    g = mix(g, 0.80, smoothstep(358.5, 360.0, d));
    float lum = dot(col, vec3(0.333));
    float dark = 1.0 - smoothstep(0.35, 0.62, lum);
    float inside = 1.0 - smoothstep(0.925, 0.94, r);
    col *= 1.0 + (g - 1.0)*dark*inside;
  }

  if (r < 1.1) {
    vec2 sh = vec2(0.014, 0.016);
    shade(col, hourHand(local(f - sh, uTime.x)));
    paint(col, hourHand(local(f, uTime.x)), aa);
    shade(col, minuteHand(local(f - sh, uTime.y)));
    paint(col, minuteHand(local(f, uTime.y)), aa);
    paint(col, length(f - PIVOT) - 0.047, aa);
  }
  gl_FragColor = vec4(col, 1.0);
}
