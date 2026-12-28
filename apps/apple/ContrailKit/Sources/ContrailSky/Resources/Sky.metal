// Made by apps/apple/scripts/sky-shader.mjs from the sky of the receiver for Linux, whose files say what every line is
// for: apps/receiver-linux/ui/screens/sky/scene/painted.js and shaders.js. Change those, not this one.
#include <metal_stdlib>
using namespace metal;

constexpr sampler smooth_round(filter::linear, address::repeat);
constexpr sampler exact_round(filter::nearest, address::repeat);
constexpr sampler smooth_edge(filter::linear, address::clamp_to_edge);

// In these two WebGL and Metal do not agree: the sign of a remainder, and an edge that falls instead of rising.
static float2 floor_mod(float2 a, float b) { return a - b * floor(a / b); }
static float rise(float from, float to, float x) { float t = clamp((x - from) / (to - from), 0.0f, 1.0f); return t * t * (3.0f - 2.0f * t); }

constant float EARTH = 4200.0;
constant float2 HEAPS = float2(0.0, 0.0), EDGES = float2(256.0, 0.0);
constant float RISE = 0.42, MID = 3.2, HIGH = 7.0, STRIDE = 0.0019;
constant float2 FLOCK = float2(512.0, 0.0);

// The sky itself

struct SkyNumbers {
    float4 uRes;
    float4 uTan;
    float4 uCam;
    float4 uTurn;
    float4 uSunFlat;
    float4 uLightLay;
    float4 uUnit;
    float4 uSky[5];
    float4 uGround;
    float4 uGlow;
    float4 uSunCol;
    float4 uSunDisc;
    float4 uLowLit;
    float4 uLowShade;
    float4 uHighLit;
    float4 uHighShade;
    float4 uMoonX;
    float4 uMoonY;
    float4 uFlash;
    float4 uStarX;
    float4 uStarY;
    float4 uStarZ;
    float4 uSun;
    float4 uSunLook;
    float4 uGlowLook;
    float4 uMoon;
    float4 uMoonLook;
    float4 uLight;
    float4 uCloud;
    float4 uHeap;
    float4 uWet;
    float4 uDrift;
    float4 uDrift2;
    float4 uTime;
    float4 uNight;
};

struct SkySeen {
    float4 place [[position]];
};

vertex SkySeen sky_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    SkySeen out;
    out.place = float4(a, 0.0, 1.0);
    return out;
}

struct Sky {
    float4 gl_FragCoord, gl_FragColor;
    float2 uRes;
    float2 uTan;
    float2 uCam;
    float2 uTurn;
    float2 uSunFlat;
    float2 uLightLay;
    float uUnit;
    float3 uSky[5];
    float3 uGround;
    float3 uGlow;
    float3 uSunCol;
    float3 uSunDisc;
    float3 uLowLit;
    float3 uLowShade;
    float3 uHighLit;
    float3 uHighShade;
    float3 uMoonX;
    float3 uMoonY;
    float3 uFlash;
    float3 uStarX;
    float3 uStarY;
    float3 uStarZ;
    float4 uSun;
    float4 uSunLook;
    float4 uGlowLook;
    float4 uMoon;
    float4 uMoonLook;
    float4 uLight;
    float4 uCloud;
    float4 uHeap;
    float4 uWet;
    float4 uDrift;
    float4 uDrift2;
    float4 uTime;
    float4 uNight;
    texture2d<float> uNoise;
    texture2d<float> uMoonTex;
    texture2d<float> uShape;

    float4 cell(float2 g) { return uNoise.sample(smooth_round, (g + 0.5) / 256.0, metal::level(0.0)); }
    float n2(float2 p) { float2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return uNoise.sample(smooth_round, (i + f + 0.5) / 256.0, metal::level(0.0)).b; }
    float n3(float3 p) {
      float3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      float2 rg = uNoise.sample(smooth_round, (i.xy + float2(37.0, 17.0) * i.z + f.xy + 0.5) / 256.0, metal::level(0.0)).rg;
      return mix(rg.x, rg.y, f.z);
    }
    float fbm3(float2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++) { s += a * n2(p); p = p * 2.0 + float2(13.7, 7.1); a *= 0.5; } return s / 0.875; }
    float fbm5(float2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * n2(p); p = p * 2.0 + float2(13.7, 7.1); a *= 0.5; } return s / 0.96875; }
    float2 fbm32(float2 p) { float a = 0.5; float2 s = float2(0.0); for (int i = 0; i < 5; i++) { s += a * n2(p) * (i < 3 ? float2(1.0, 0.0) : float2(0.0, 1.0)); p = p * 2.0 + float2(13.7, 7.1); a *= 0.5; } return s; }
    float kern(float x) { x = abs(x); return x < 1.0 ? (1.5 * x - 2.5) * x * x + 1.0 : x < 2.0 ? ((-0.5 * x + 2.5) * x - 4.0) * x + 2.0 : 0.0; }
    float3 ramp(float u) {
      float3 c = (2.0 * uSky[0] - uSky[1]) * kern(u + 1.0) + (2.0 * uSky[4] - uSky[3]) * kern(u - 5.0);
      for (int i = 0; i < 5; i++) c += uSky[i] * kern(u - float(i));
      return max(c, 0.0);
    }
    float3 airAt(float up, float lobe) {
      float3 col = ramp(4.0 * pow(min(up / 0.82, 1.0), 0.75));
      col = mix(col, mix(uGlow, float3(1.0, 0.93, 0.7), 0.35), uGlowLook.x * 0.42 * lobe * exp(-up / (uGlowLook.y * 2.6)));
      return mix(col, uGlow, min(1.0, uGlowLook.x * mix(0.3, 1.0, lobe) * exp(-up / uGlowLook.y)));
    }
    float shell(float s, float h) { return (2.0 * EARTH * h + h * h) / (EARTH * s + sqrt(EARTH * EARTH * s * s + 2.0 * EARTH * h + h * h)); }
    float2 world(float2 p) { return float2(p.x * uTurn.x + p.y * uTurn.y, p.y * uTurn.x - p.x * uTurn.y); }
    float baked(float2 p, float2 field) {
      float2 i = floor(p), f = p - i;
      float4 s = uShape.sample(exact_round, (floor_mod(i, 256.0) + field + 0.5) / float2(1024.0, 512.0), metal::level(0.0));
      return mix(mix(s.r, s.g, f.x), mix(s.b, s.a, f.x), f.y);
    }
    float inside(float a, float th, float y) { return a - th - RISE * y * y + min(y, 0.0) * 4.0; }
    float share(float a, float b) {
      float lo = min(a, b), hi = max(a, b), c0 = clamp(lo, 0.0, 1.0), c1 = clamp(hi, 0.0, 1.0);
      return (0.5 * (c1 * c1 - c0 * c0) + max(hi - 1.0, 0.0) - max(lo - 1.0, 0.0)) / max(hi - lo, 0.0001);
    }
    float3 starsAt(float3 d) {
      float3 s = float3(dot(d, uStarX), dot(d, uStarY), dot(d, uStarZ)), m = abs(s);
      float3 u = m.x > m.y && m.x > m.z ? s.yzx : m.y > m.z ? s.zxy : s;
      float side = (m.x > m.y && m.x > m.z ? 0.0 : m.y > m.z ? 2.0 : 4.0) + step(0.0, u.z);
      float2 g = floor((u.xy / abs(u.z) * 0.5 + 0.5) * 34.0);
      float4 h = cell(g + side * float2(37.0, 91.0));
      float3 star = normalize(float3((g + 0.2 + 0.6 * h.rg) / 34.0 * 2.0 - 1.0, sign(u.z)));
      float far = length(normalize(u) - star) * uRes.y / (2.0 * uTan.y);
      float band = exp(-pow(dot(s, float3(-0.8676, -0.1981, 0.4560)) / 0.24, 2.0));
      float big = pow(h.b, 9.0), r = max((0.5 + 1.1 * big) * uUnit, 0.8);
      float twinkle = 0.82 + 0.18 * sin(uTime.x * (0.4 + 1.4 * h.a) + h.a * 50.0);
      float3 tint = mix(float3(0.74, 0.84, 1.0), float3(1.0, 0.88, 0.74), h.g * h.g);
      float3 lights = tint * (rise(r, r * 0.3, far) + exp(-far / (r * 1.7)) * 0.7 * big) * (0.1 + 0.25 * h.r * h.r + 0.9 * big) * (1.0 + 0.5 * band) * twinkle * step(mix(0.58, 0.08, band), h.a);
      return lights + float3(0.5, 0.58, 0.8) * band * (0.2 + 0.55 * n3(s * 5.0) + 0.55 * n3(s * 13.0 + 7.0)) * 0.12;
    }
    float4 n4(float2 p, float2 shake) { float2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return uNoise.sample(smooth_round, (i + f + 0.5 + shake) / 256.0, metal::level(0.0)); }
    float4 underside(float2 q, float grain, float2 shake) {
      float2 pa = q * float2(2.0, 2.5), pb = float2x2(float2(0.8, 0.6), float2( -0.6, 0.8)) * (q * float2(4.0, 5.0)), warp = float2(0.0);
      float4 sum = float4(0.0);
      float size = 0.4, amp = 0.5, fine = 0.5;
      for (int i = 0; i < 7; i++) {
        float seen = rise(1.2, 3.2, size / grain);
        if (seen <= 0.0) break;
        float4 n = n4(pa + warp + float(i) * float2(13.7, 7.1), shake);
        float pillow = (2.0 * n.b - 1.0) * (2.0 * n.b - 1.0) - 0.16;
        sum += seen * float4(i == 0 ? n.b - 0.5 : 0.0, i == 1 ? 0.55 * pillow : i == 2 ? 0.45 * pillow : 0.0, i > 2 ? fine * (n.b - 0.5) : 0.0, amp * (n.a - 0.5));
        warp = (n.rg - 0.5) * 0.9;
        float2 was = pa; pa = pb; pb = was * 4.0; size *= 0.5; amp *= 0.5; fine *= i > 2 ? 0.6 : 1.0;
      }
      return sum;
    }
    void paint() {
      float2 s = (gl_FragCoord.xy / uRes * 2.0 - 1.0) * uTan;
      float3 d = normalize(float3(s.x, uCam.x + s.y * uCam.y, uCam.y - s.y * uCam.x));
      float up = max(d.y, 0.0);
      float2 flatWay = normalize(d.xz), compass = world(flatWay);
      float near = rise(0.02, 0.24, d.y);
      float ridge = 0.0034 + 0.0044 * (n2(compass * 5.0 + 20.0) - 0.5) + 0.0016 * (n2(compass * 19.0 + 3.0) - 0.5);
      float fore = -0.0125 + 0.007 * (n2(compass * 9.0 + 50.0) - 0.5);
      float land = rise(ridge + 0.0011, ridge - 0.0011, d.y), nearer = rise(fore + 0.0011, fore - 0.0011, d.y);
      float lobe = exp((dot(flatWay, uSunFlat) - 1.0) * 2.6);
      float3 col = airAt(up, lobe);
      float3 fromSun = d - uSun.xyz * dot(d, uSun.xyz);
      float away = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), shine = uSun.w * (1.0 - land);
      col += uSunCol * shine * uSunLook.z * (exp(-away * 13.0) * 0.3 + exp(-away * 4.2) * 0.11 + exp(-away * 1.6) * 0.08) * (1.0 - col);
      float lowSun = uGlowLook.z * uSunLook.w * (1.0 - land), hot = rise(-0.01, 0.045, uSun.y);
      float wide = sqrt(dot(fromSun, fromSun) + fromSun.y * fromSun.y * 1.6 * (1.0 - hot)) + step(dot(d, uSun.xyz), 0.0) * 9.0;
      col += mix(uSunCol, float3(1.0, 0.86, 0.56), 0.45) * lowSun * (exp(-wide * 20.0) * 0.3 + exp(-wide * 9.0) * (0.42 + 0.3 * hot) + exp(-wide * 3.4) * 0.26) * (1.0 - col);
      float3 air = col;
      if (uNight.x > 0.01) col += starsAt(d) * uNight.x * rise(0.01, 0.3, d.y);
      float2 P = world(d.xz / max(d.y, 0.02));
      float toLight = max(dot(d, uLight.xyz), 0.0);
      float wisp = 0.0;
      if (uCloud.z > 0.01) {
        float th = shell(up, HIGH);
        float2 q = float2x2(float2(0.92, -0.39), float2( 0.39, 0.92)) * (d.xz * th * (0.5 / HIGH)) * float2(0.34, 1.25) + uDrift.zw;
        float bank = fbm3(q * float2(2.2, 1.0) + 4.0);
        q += (float2(bank, n2(q * 0.55 + 19.0)) - 0.5) * float2(1.6, 0.7);
        q.y += (n2(q * float2(4.0, 0.6) + 31.0) - 0.5) * 0.26;
        float2 sizes = fbm32(q * float2(1.5, 3.0)); float fine = near, f = (sizes.x + sizes.y * 2.5 * fine) / (0.875 + 0.234375 * fine);
        wisp = rise(0.5, 0.82, f) * rise(0.52 - 0.2 * uCloud.z, 0.7 - 0.2 * uCloud.z, bank) * (0.3 + 0.6 * uCloud.z) * rise(0.035, 0.13, d.y);
        float3 c = mix(uHighShade, uHighLit, 0.55 + 0.45 * rise(0.5, 0.8, f)) + uSunCol * shine * exp(-away * 3.0) * 0.25;
        col = mix(col, c, wisp * 0.8 * exp(-th * 0.1 / uHeap.w));
      }
      float discAway = sqrt(dot(fromSun, fromSun) + fromSun.y * fromSun.y * uSunLook.y) + step(dot(d, uSun.xyz), 0.0) * 9.0;
      float disc = rise(uSunLook.x, uSunLook.x * 0.86, discAway) * uSunLook.w * (1.0 - land);
      col += uSunDisc * (exp(-away * 70.0) * 0.8 + exp(-away * 26.0) * 0.3) * uSunLook.z * uSunLook.w * (1.0 - land) * (1.0 - 0.25 * wisp) * (1.0 - col);
      col = mix(col, mix(uSunDisc, float3(1.0, 0.97, 0.9), 0.5 * (1.0 - discAway / uSunLook.x)), disc * (1.0 - 0.2 * wisp) * (1.0 - 0.75 * hot * uGlowLook.z));
      col += mix(uSunDisc, float3(1.0, 0.98, 0.92), 0.6 * hot) * lowSun * (exp(-wide * 30.0) * (0.3 + 1.1 * hot)) * (1.0 - 0.25 * wisp) * (1.0 - col);
      col += uSunDisc * exp(-away * 55.0) * 1.4 * rise(0.55, 1.0, uSunLook.z) * uSunLook.w * (1.0 - land) * (1.0 - 0.25 * wisp);
      float tall = 0.5 + 0.9 * uHeap.z, strong = uHeap.y - 0.05 * rise(0.5, 0.15, uCloud.x);
      float need = strong - 0.04 * rise(0.24, 0.06, d.y) + 0.25 * rise(0.32, 0.8, d.y) + 0.22 * uGlowLook.z * rise(0.972, 0.998, dot(flatWay, uSunFlat)) * rise(0.2, 0.07, d.y);
      need += 0.045 * rise(0.1, 0.5, abs(s.x / uTan.x)) * rise(0.36, 0.24, d.y) * rise(0.06, 0.14, d.y);
      need -= 0.07 * uNight.w * rise(0.5, 0.2, d.y);
      float lay = uHeap.x * 8.0; float2 slid = uDrift.xy * 8.0;
      float veil = 0.0;
      if (uCloud.x > 0.05 && uMoonLook.y > 0.01) {
        float2 m = world(uMoon.xz) * lay;
        float h = max(uMoon.y, 0.02);
        float spread = strong - 0.07 * uNight.w * rise(0.5, 0.2, h);
        veil = rise(-0.04, 0.1, max(inside(baked(m * shell(h, 1.0 + 0.2 * tall) + slid, HEAPS), spread, 0.2), inside(baked(m * shell(h, 1.0 + 0.5 * tall) + slid, HEAPS), spread, 0.5))) * rise(0.05, 0.12, uCloud.x);
      }
      float alpha = 0.0, tone = 0.0, ripple = 0.0;
      float sheets = rise(0.26, 0.62, uCloud.x) * (1.0 - uCloud.y);
      if (sheets > 0.01 && d.y > 0.22) {
        float tm = shell(d.y, MID);
        float2 u = world(d.xz) * 0.42 * tm + uDrift2.xy, lift = world(d.xz) * (0.42 * 0.03 / sqrt(d.y * d.y + 2.0 * MID / EARTH));
        float grainy = tm * 1.06 / (uRes.y * d.y), seen1 = rise(0.1, 0.04, grainy);
        float patch = baked(u * 36.0 + 60.0, HEAPS);
        float3 f = float3(baked((u - lift) * 190.0, FLOCK), baked(u * 190.0, FLOCK), baked((u + lift) * 190.0, FLOCK));
        float fray = (baked(u * 300.0 + 31.0, EDGES) - 0.5) * 1.1 + (baked(u * 760.0 + 11.0, EDGES) - 0.5) * 0.5;
        float2 mid = s / uTan;
        float needs = 1.05 - clamp((patch - mix(0.74, 0.6, sheets)) * 18.0, 0.0, 0.85) + 0.6 * rise(0.46, 0.28, d.y)
          + 0.45 * rise(0.8, 0.3, abs(mid.x)) * rise(0.75, 0.3, abs(mid.y - 0.05));
        float3 m = (mix(float3(0.3), f * 0.72 + fray * 0.62 + 0.1, seen1) - needs - float3(0.15, 0.0, 0.15)) / (0.34 + 0.3 * rise(0.38, 0.24, d.y));
        float part = 1.0 - exp(-(share(m.x, m.y) + share(m.y, m.z)) * 0.6 / max(d.y, 0.2));
        if (part > 0.002) {
          float moony = rise(-0.1, -0.2, uSun.y), moonUp = rise(-0.02, 0.06, uMoon.y);
          float3 lamp = mix(float3(world(uSunFlat) * sqrt(1.0 - uSun.y * uSun.y), uSun.y), float3(world(uMoon.xz) * moonUp, mix(1.0, uMoon.y, moonUp)), moony);
          float thick = clamp(m.y * 0.4, 0.0, 1.0), from = rise(-0.03, 0.1, lamp.z);
          float lit = clamp(mix(0.55 + 0.45 * thick, 1.0 - 0.7 * thick, from) + ((f.y - baked(u * 190.0 + lamp.xy * (3.5 / (0.5 + length(lamp.xy))), FLOCK)) * (1.5 + 1.5 * from) + fray * 0.25) * seen1, 0.0, 1.0);
          float moonlit = uNight.y * pow(max(dot(d, uMoon.xyz), 0.0), 6.0);
          lit = mix(lit, 0.3 + 0.3 * lit + 0.4 * moonlit, uNight.w);
          part *= mix(1.0, 0.3 + 0.6 * moonlit, uNight.w);
          float3 c = mix(mix(uLowShade, uHighShade, 0.2 + 0.45 * rise(0.3, 0.0, uSun.y)), mix(uLowLit, uHighLit, 0.55), lit) + uSunCol * shine * exp(-away * 3.0) * 0.3;
          float seen = exp(-tm * 0.36 / uHeap.w);
          part *= rise(0.0, 0.4, sheets) * (0.5 + 0.5 * seen) * seen1 * rise(0.22, 0.42, d.y) * rise(0.95, 0.7, needs);
          col = mix(col, mix(air, c, seen), part); alpha = part * 0.7; tone = lit; ripple = part;
        }
      }
      if (uCloud.y > 0.01) {
        float drizzle = rise(0.1, 0.3, uWet.x) * rise(0.62, 0.4, uWet.x), pour = rise(0.4, 0.62, uWet.x), storm = uWet.w, snowy = rise(0.0, 0.35, uWet.y);
        float sy = max(d.y, 0.004), level = 1.0 - 0.3 * drizzle - 0.15 * pour, t = shell(sy, level), pixel = 2.0 * uTan.y / uRes.y * 0.42 / sy;
        float2 over = world(d.xz) * 0.42, q = over * t + uDrift2.xy, bearing = world(normalize(d.xz));
        float2 w = q * 3.14159265;
        float swell = 0.5 * sin(w.x * 0.7 + w.y * 0.4 + 1.3 * sin(w.y * 0.5 - w.x * 0.3 + 2.0)) + 0.5 * sin(w.y * 0.9 - w.x * 0.5 + 1.1 * sin(w.x * 0.6 + w.y * 0.2 + 5.0));
        float2 shake = (fract(float2(dot(gl_FragCoord.xy, float2(0.7548776662, 0.5698402910)), dot(gl_FragCoord.xy, float2(0.3819660113, 0.2360679775)))) - 0.5) / 256.0;
        float4 under = underside(q, pixel * t * (1.0 + 3.0 * max(drizzle, snowy) + 2.0 * pour * (1.0 - storm)), shake);
        float rainward = 0.5 + 0.5 * (bearing.x * bearing.x - bearing.y * bearing.y), far = rise(0.3, 0.05, d.y);
        float shutness = 0.19 + 0.12 * drizzle + 0.25 * pour * (1.0 - storm) + 0.06 * storm + 0.3 * storm * rainward * far;
        float thick = (under.y + 0.16) * max(1.0 + (0.5 + 0.4 * storm) * swell + 1.3 * under.x, 0.3) + 0.7 * under.z + 0.25 * storm * max(swell, -0.3) + shutness;
        float seam = (1.0 - rise(-0.02, 0.3, thick)) * rise(0.06, 0.4, d.y), belly = rise(0.1, 0.9, thick);
        tone = clamp(0.6 - thick * 0.9, 0.0, 1.0);
        float3 mean = ramp(4.0 * pow(min(max(d.y, 0.0) / 0.82, 1.0), 0.75));
        float flatness = 1.0 - 0.6 * drizzle - 0.35 * pour * (1.0 - storm) - 0.65 * snowy - 0.5 * uWet.z;
        float above = max(uNight.z, 0.3 * (1.0 - uNight.w)), below = uNight.w * (0.12 + 0.88 * exp(-d.y * (5.0 - 2.0 * max(pour, storm))));
        float awaySun = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), awayMoon = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uMoon.xyz)));
        float tear = storm * (1.0 - rainward) * rise(0.015, 0.05, d.y) * rise(0.24, 0.1, d.y) * (1.0 - rise(0.1, 0.42, thick));
        float shade = belly * 0.6 + clamp(thick - 0.4, 0.0, 1.0) * 0.5 - (0.5 * under.z + 0.9 * under.w * belly);
        float lit = ((seam * 0.7 - shade + 0.12) * above - 0.8 * (seam * 0.7 - shade + 0.12) * below) * flatness * rise(0.03, 0.36, d.y);
        float3 sheet = mix(mix(mean, uLowShade, clamp(-lit, 0.0, 1.0)), uLowLit, clamp(lit, 0.0, 1.0));
        sheet = mix(sheet, mix(mean, uLowLit, 0.4 + 0.5 * above) + float3(0.01, 0.03, 0.07) * uNight.w, tear * 0.8);
        float moonUp = uMoonLook.y / ((1.0 - 0.96 * uCloud.y) * (1.0 - 0.45 * uNight.z)), full = 0.5 - 0.5 * cos(6.2832 * uMoon.w);
        float thin = 1.0 - 0.35 * drizzle - 0.9 * pour - 0.75 * snowy;
        sheet += uSunCol * uSunLook.w / (1.0 - 0.96 * uCloud.y) * (0.3 + 0.7 * thin) * exp(-awaySun * 3.5) * 0.3 * (1.0 - sheet);
        sheet += float3(0.56, 0.62, 0.78) * moonUp * full * uNight.w * thin * (exp(-awayMoon * 3.2) * (0.1 + 0.55 * seam * flatness) + exp(-awayMoon * 9.0) * 0.22 * (1.0 - 0.6 * belly * flatness) + exp(-awayMoon * 1.1) * (0.05 + 0.12 * drizzle)) * (1.0 - sheet);
        if (pour + storm > 0.01) {
          float t2 = shell(sy, 0.5 * level);
          float shred = rise(0.0, 0.22, (fbm3((over * t2 + uDrift2.xy) * 2.0 + 40.0) - 0.5) * 1.7 + under.z * 0.6 + under.w * 0.4 - 0.12) * max(pour, storm) * rise(0.03, 0.1, d.y) * exp(-t2 * 0.12) * 0.8;
          float3 scud = mix(mean, uLowShade, (0.55 + 0.35 * shred) * above + 0.2 * (1.0 - below)) + (uLowLit - mean) * below * 0.9;
          sheet = mix(sheet, scud, shred); tone *= 1.0 - shred;
        }
        float3 foot = mix(uSky[0], uLowLit, 0.5 - 0.3 * storm);
        sheet = mix(sheet, foot, rise(0.24, 0.02, d.y) * 0.6);
        sheet = mix(sheet, foot, rise(0.07, 0.015, d.y));
        float shut = uCloud.y * rise(-0.01, 0.03, d.y);
        col = mix(col, sheet, shut); alpha = 1.0 - (1.0 - alpha) * (1.0 - shut);
      }
      if (uCloud.x > 0.05 && d.y > 0.003) {
        float t0 = shell(d.y, 1.0), t1 = min(shell(d.y, 1.0 + tall), t0 + 34.0);
        if (t0 < 56.0) {
          float2 look = float2(atan2(compass.x, compass.y), 0.5 * log((1.0 + d.y) / (1.0 - d.y))) * 40.7437;
          float size = log2(clamp(1.3 * t0, 1.0, 256.0)), n = exp2(floor(size)), finer = size - floor(size);
          float3 lean = uLight.xyz - d * dot(uLight.xyz, d), across = normalize(float3(d.z, 0.0, -d.x));
          float2 lit2 = float2(dot(lean, across), dot(lean, cross(d, across))) / (length(lean) + 0.001) * 3.0;
          float2 at1 = look * n + float2(37.0, 37.0 - uTime.y * n), at2 = look * n * 2.0 + float2(37.0, 37.0 - uTime.y * 2.0 * n);
          float2 e1 = float2(baked(at1, EDGES), baked(at1 + lit2, EDGES)), e2 = float2(baked(at2, EDGES), baked(at2 + lit2, EDGES));
          float2 e = (mix(e1, e2, finer) - 0.5) / sqrt(1.0 - 2.0 * finer * (1.0 - finer));
          float wisp1 = baked(look * n * 8.0 + 11.0, EDGES), wisp2 = baked(look * n * 16.0 + 11.0, EDGES);
          float fray = e.x * 0.3 + (mix(wisp1, wisp2, finer) - 0.5) / sqrt(1.0 - 2.0 * finer * (1.0 - finer)) * 0.08, relief = e.x - e.y;
          float3 sunLean = uSun.xyz - d * dot(uSun.xyz, d);
          float2 sun2 = float2(dot(sunLean, across), dot(sunLean, cross(d, across))) / (length(sunLean) + 0.001) * 3.0;
          float sunward = mix(e1.x - baked(at1 + sun2, EDGES), e2.x - baked(at2 + sun2, EDGES), finer) / sqrt(1.0 - 2.0 * finer * (1.0 - finer));
          float curve = (1.0 - d.y * d.y) / (2.0 * EARTH);
          float2 way = world(d.xz) * lay;
          float3 lamp = float3(uLightLay * lay, uLight.y / tall) * 0.26;
          float k = ceil(sqrt(t0 / STRIDE)), t = t0, tWas = t0;
          float clear = 1.0, light = 0.0, far = 0.0, high = 0.0, deep = 0.0, through = 0.0, mWas = -1.0, lWas = 0.0;
          for (int i = 0; i < 34; i++) {
            float y = (d.y * t + curve * t * t - 1.0) / tall, dt = t - tWas;
            float2 q = way * t + slid;
            float m = inside(baked(q, HEAPS), need, y) + fray;
            float lit = inside(baked(q + lamp.xy, HEAPS), need, y + lamp.z);
            float l = 1.0 - rise(-0.05, 0.3, lit);
            float soft = 0.03 + 0.012 * dt;
            float u0 = min(mWas, m) / soft, u1 = max(mWas, m) / soft, c0 = clamp(u0, 0.0, 1.0), c1 = clamp(u1, 0.0, 1.0);
            float full = (0.5 * (c1 * c1 - c0 * c0) + max(u1 - 1.0, 0.0) - max(u0 - 1.0, 0.0)) / max(u1 - u0, 0.0001);
            float thick = full * 26.0 / (1.0 + 0.5 * dt) * dt * rise(-0.02, 0.16, y - 0.5 * dt * d.y / tall), part = clear * (1.0 - exp(-thick));
            float cut = clamp(mWas / (mWas - m), 0.0, 1.0), from = mWas < 0.0 ? (m > 0.0 ? cut : 1.0) : 0.0, to = m < 0.0 ? (mWas > 0.0 ? cut : from) : 1.0;
            float at = from + (to - from) * 0.5 / (1.0 + 0.5 * thick);
            light += part * mix(lWas, l, at); far += part * (t - dt * (1.0 - at)); high += part * (y - dt * d.y / tall * (1.0 - at)); deep += part * max(mix(mWas, m, at), 0.0);
            clear -= part; through += thick; mWas = m; lWas = l;
            if (t > t1 || clear < 0.015) break;
            tWas = t; t = STRIDE * k * k; k += 1.0;
          }
          float part = 1.0 - clear;
          if (part > 0.002) {
            far /= part; high = clamp(high / part, 0.0, 1.0);
            float direct = clamp(light / part * (0.8 + 0.4 * e.x) + relief * 1.2, 0.0, 1.0);
            float dusk = rise(0.12, -0.03, uSun.y) * rise(-0.3, -0.16, uSun.y);
            float lit = clamp(0.75 * direct + (0.2 + 0.25 * high) * (1.0 - dusk), 0.0, 1.0);
            float under = max(0.0, 1.0 - 2.0 * high), thin = 1.0 - 0.8 * rise(0.02, 0.24, deep / part);
            float gone = rise(0.035, -0.07, uSun.y), facing = (0.3 + 0.7 * lobe) * (0.25 + 0.75 * under);
            lit *= mix(1.0, facing * rise(-0.12, -0.06, uSun.y) + rise(-0.125, -0.2, uSun.y), gone);
            gone *= rise(-0.3, -0.16, uSun.y);
            float3 shade = uLowShade * (0.86 + 0.2 * high + 0.12 * dusk * high) * (1.0 - 0.14 * gone);
            shade += uGlow * uGlowLook.x * (0.4 + 0.6 * lobe) * (1.0 - 0.6 * high) * (0.22 - 0.12 * gone) * (1.0 - shade);
            float3 heapCol = mix(shade, uLowLit, lit * (1.0 - 0.6 * uCloud.y));
            heapCol = mix(heapCol, mix(uGlow, float3(1.0, 0.64, 0.56), 0.34), rise(-0.2, -0.08, uSun.y) * rise(0.08, 0.0, uSun.y) * under * under * thin * (0.5 + 0.5 * lobe) * clamp(0.55 + 0.5 * e.x + 3.0 * sunward, 0.0, 1.3) * (1.0 - 0.45 * gone) * (1.0 - uCloud.y));
            heapCol += uSunCol * shine * pow(toLight, 6.0) * (max(exp(-through * 0.5) - 0.1225, 0.0) * 0.57 + (1.0 - part) * 0.3);
            float byMoon = uNight.y * pow(max(dot(d, uMoon.xyz), 0.0), 5.0);
            heapCol += float3(0.62, 0.72, 1.0) * byMoon * (0.09 + max(exp(-through * 0.5) - 0.1225, 0.0) * 0.26 + (1.0 - part) * 0.12) * (1.0 - heapCol);
            float seen = exp(-far / (uHeap.w * mix(0.8, 1.5, high))) * mix(0.58, 1.0, rise(0.04, 0.3, d.y));
            part *= rise(54.0, 36.0, far) * rise(0.05, 0.12, uCloud.x) * (1.0 - 0.45 * uCloud.y);
            col = mix(col, mix(mix(air, col, alpha), heapCol, seen), part);
            alpha = 1.0 - (1.0 - alpha) * (1.0 - part); tone = mix(tone, lit, part);
          }
        }
      }
      if (uMoonLook.y > 0.01) {
        float facing = dot(d, uMoon.xyz); float3 off = d - uMoon.xyz * facing;
        float2 m = float2(dot(off, uMoonX), dot(off, uMoonY)) / uMoonLook.x; float dm = length(m) + step(facing, 0.0) * 99.0;
        float full = (1.0 - cos(6.2832 * uMoon.w)) * 0.5, seen = uMoonLook.y * (1.0 - land) * (1.0 - 0.3 * wisp) * (1.0 - 0.4 * ripple) * (1.0 - uCloud.y);
        float halo = (exp(-max(dm - 1.0, 0.0) * mix(0.55, 0.3, veil)) * mix(0.26, 0.34, veil) + exp(-dm * 0.12) * 0.15) * rise(0.0, 0.35, facing);
        col += float3(0.62, 0.72, 1.0) * seen * (1.0 - uMoonLook.w) * (0.1 + 0.6 * full) * halo * (1.0 - 0.5 * alpha * (1.0 - veil)) * (1.0 - col);
        if (dm < 1.05) {
          float z = sqrt(max(0.0, 1.0 - dot(m, m))), ph = 6.2832 * uMoon.w;
          float lam = rise(-0.03, 0.2, dot(float3(m, z), float3(sin(ph), 0.0, -cos(ph))));
          float3 face = uMoonLook.z > 0.5 ? uMoonTex.sample(smooth_edge, m * float2(0.5, -0.5) + 0.5, metal::level(0.0)).rgb * 1.35 + 0.06 : float3(0.8 - 0.22 * rise(0.46, 0.6, fbm3(m * 2.2 + 5.0)));
          float3 warm = mix(float3(1.0, 0.74, 0.5), float3(1.0, 0.985, 0.95), rise(0.02, 0.3, uMoon.y));
          float3 night = face * warm * (1.22 * lam * (0.82 + 0.18 * z)) + col * 0.8 * (1.0 - lam) + face * 0.03;
          float3 day = air + (face * 0.9 + 0.1) * lam * (0.82 + 0.18 * z) * 0.62 * (1.0 - air);
          float3 shown = mix(mix(night, day, uMoonLook.w), col + (float3(0.86, 0.9, 1.0) - col) * lam * 0.7, veil * 0.85);
          col = mix(col, shown, rise(1.05, mix(0.96, 0.7, veil), dm) * seen * (1.0 - 0.45 * veil));
        }
      }
      float cover = alpha;
      float4 rainOnLand = float4(0.0); float3 rainOnSky = col;
      if (uWet.x + uWet.y > 0.01) {
        float drizzle = rise(0.1, 0.3, uWet.x) * rise(0.62, 0.4, uWet.x), pour = rise(0.4, 0.62, uWet.x), snowy = rise(0.0, 0.35, uWet.y), e = max(d.y, 0.0);
        float2 bearing = world(normalize(d.xz));
        float lean = 0.7 * e + 1.2 * e * e + 0.05 * sin(e * 21.0 + bearing.x * 4.0 + bearing.y * 7.0);
        float2 at = float2(bearing.x * cos(lean) - bearing.y * sin(lean), bearing.x * sin(lean) + bearing.y * cos(lean));
        float3 p = float3(at * 2.6 + uDrift2.zw, e * 2.4);
        float hang = 0.0, a = 0.5;
        for (int i = 0; i < 3; i++) { hang += a * n3(p); p = p * 2.0 + float3(13.7, 7.1, 3.3); a *= 0.5; if (pour < 0.01) break; }
        hang /= 0.875;
        float rainward = 0.5 + 0.5 * (bearing.x * bearing.x - bearing.y * bearing.y), heavy = mix(1.0, 0.3 + 1.1 * rainward, uWet.w);
        float curtain = rise(0.4, 0.78, hang + 0.12 * (heavy - 1.0)) * rise(0.26, 0.06, e - 0.3 * (hang - 0.5)) * pour;
        float low = rise(0.3, 0.0, e), hung = clamp((0.6 * drizzle + pour * (0.3 + 0.7 * uWet.x) * mix(1.0, heavy, 0.5)) * (0.2 + 0.7 * low) + 0.4 * curtain + snowy * (0.15 + 0.6 * low), 0.0, 0.92);
        float3 foot = mix(uSky[0], uLowLit, 0.5 - 0.3 * uWet.w), veil = mix(foot, uSky[1], rise(0.0, 0.14, e) * (1.0 - snowy));
        veil = mix(veil, uLowShade, (0.42 * curtain + 0.35 * uWet.w * rainward) * uNight.z) + (uLowLit - uSky[1]) * 0.22 * curtain * uNight.w * exp(-e * 5.0);
        col = mix(col, veil, hung); cover = max(cover, hung);
        rainOnLand = float4(veil, hung); rainOnSky = col;
      }
      if (land > 0.0) {
        float3 low = mix(airAt(0.0, lobe), mix(uSky[0], uLowLit, 0.5), uCloud.y);
        float3 hills = mix(low, uGround, 0.2 + 0.1 * rise(ridge, ridge - 0.012, d.y));
        hills = mix(hills, mix(low, uGround, 0.4 + 0.16 * rise(fore, fore - 0.03, d.y)), nearer);
        col = mix(col, hills, land); cover = max(cover, land);
      }
      col = mix(col, mix(rainOnSky, rainOnLand.rgb, land), rainOnLand.a);
      if (uWet.z > 0.01) {
        float bank = fbm3(float2(s.x * 1.1, s.y * 2.4) + uDrift2.zw + 6.0);
        float3 mist = mix(uLowShade, uLowLit, 0.5 + 0.3 * rise(-0.1, 0.75, d.y) * uNight.z + 0.3 * rise(0.5, -0.05, d.y) * uNight.w + (bank - 0.5) * 0.45);
        float thickness = uWet.z * clamp(0.94 + 0.12 * bank - 0.5 * rise(0.06, 0.7, d.y), 0.0, 0.96);
        mist = mix(mist, dot(mist, float3(0.3, 0.6, 0.1)) * mix(float3(0.84, 0.99, 1.3), float3(0.93, 1.0, 1.1), uNight.z), 0.75) * (1.0 + 0.1 * rise(0.35, 0.02, d.y) * uNight.z);
        col = mix(col, mist, thickness); cover = max(cover, thickness);
        for (int i = 0; i < 3; i++) {
          float k = float(i), top = 0.19 - 0.068 * k + (fbm5(compass * (2.6 + 1.5 * k) + 17.0 * k + 5.0) - 0.5) * (0.26 - 0.06 * k) + (n2(compass * (90.0 + 70.0 * k)) - 0.5) * 0.0012 * (k + 1.0);
          float under = top - d.y, there = rise(-0.002, 0.018 - 0.006 * k, under) * exp(-max(under, 0.0) * (9.0 - k));
          col *= 1.0 - uWet.z * there * (0.075 + 0.065 * k) * float3(1.2, 1.0, 0.76);
        }
        float sunAway = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uSun.xyz))), moonAway = sqrt(max(0.0, 2.0 - 2.0 * dot(d, uMoon.xyz)));
        float sunUp = uSunLook.w / (1.0 - 0.96 * uCloud.y), moonUp = uMoonLook.y / ((1.0 - 0.96 * uCloud.y) * (1.0 - 0.45 * uNight.z)) * (0.5 - 0.5 * cos(6.2832 * uMoon.w)) * uNight.w;
        col += uWet.z * (float3(1.0, 0.98, 0.94) * sunUp * (rise(uSunLook.x * 2.2, uSunLook.x * 0.6, sunAway) * 0.55 + exp(-sunAway * 9.0) * 0.3 + exp(-sunAway * 2.2) * 0.22 + exp(-sunAway * 1.1) * 0.3)
          + float3(0.8, 0.86, 1.0) * moonUp * (rise(uMoonLook.x * 2.0, uMoonLook.x * 0.6, moonAway) * 0.4 + exp(-moonAway * 9.0) * 0.2 + exp(-moonAway * 2.2) * 0.12)) * (1.0 - col);
      }
      float struck = length(world(d.xz) * shell(max(d.y, 0.004), 1.0) - uFlash.xy);
      col += uFlash.z * float3(0.62, 0.72, 1.0) * ((0.45 + 0.9 * tone) * exp(-struck * 0.55) + 0.3 * exp(-struck * 0.18)) * alpha * (1.0 - col);
      float4 grain = cell(gl_FragCoord.xy);
      gl_FragColor = float4(col + (grain.b + grain.a - 1.0) / 255.0, cover);
    }
};

fragment float4 sky_fragment(SkySeen in [[stage_in]], constant SkyNumbers &numbers [[buffer(0)]], texture2d<float> uNoise [[texture(0)]], texture2d<float> uMoonTex [[texture(1)]], texture2d<float> uShape [[texture(2)]]) {
    Sky it;
    it.uRes = numbers.uRes.xy;
    it.uTan = numbers.uTan.xy;
    it.uCam = numbers.uCam.xy;
    it.uTurn = numbers.uTurn.xy;
    it.uSunFlat = numbers.uSunFlat.xy;
    it.uLightLay = numbers.uLightLay.xy;
    it.uUnit = numbers.uUnit.x;
    for (int i = 0; i < 5; i++) it.uSky[i] = numbers.uSky[i].xyz;
    it.uGround = numbers.uGround.xyz;
    it.uGlow = numbers.uGlow.xyz;
    it.uSunCol = numbers.uSunCol.xyz;
    it.uSunDisc = numbers.uSunDisc.xyz;
    it.uLowLit = numbers.uLowLit.xyz;
    it.uLowShade = numbers.uLowShade.xyz;
    it.uHighLit = numbers.uHighLit.xyz;
    it.uHighShade = numbers.uHighShade.xyz;
    it.uMoonX = numbers.uMoonX.xyz;
    it.uMoonY = numbers.uMoonY.xyz;
    it.uFlash = numbers.uFlash.xyz;
    it.uStarX = numbers.uStarX.xyz;
    it.uStarY = numbers.uStarY.xyz;
    it.uStarZ = numbers.uStarZ.xyz;
    it.uSun = numbers.uSun;
    it.uSunLook = numbers.uSunLook;
    it.uGlowLook = numbers.uGlowLook;
    it.uMoon = numbers.uMoon;
    it.uMoonLook = numbers.uMoonLook;
    it.uLight = numbers.uLight;
    it.uCloud = numbers.uCloud;
    it.uHeap = numbers.uHeap;
    it.uWet = numbers.uWet;
    it.uDrift = numbers.uDrift;
    it.uDrift2 = numbers.uDrift2;
    it.uTime = numbers.uTime;
    it.uNight = numbers.uNight;
    it.uNoise = uNoise;
    it.uMoonTex = uMoonTex;
    it.uShape = uShape;
    it.gl_FragCoord = in.place;
    it.paint();
    return it.gl_FragColor;
}

// Smaller and blurred copies of it

struct SmallerNumbers {
    float4 uStep;
};

struct SmallerSeen {
    float4 place [[position]];
    float2 vAt;
};

vertex SmallerSeen smaller_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    SmallerSeen out;
    out.vAt = float2(a.x, -a.y) * 0.5 + 0.5;
    out.place = float4(a, 0.0, 1.0);
    return out;
}

struct Smaller {
    float4 gl_FragCoord, gl_FragColor;
    float2 uStep;
    float2 vAt;
    texture2d<float> uFrom;

    void paint() {
      float4 sum = float4(0.0);
      for (int y = 0; y < 6; y++) for (int x = 0; x < 6; x++) sum += uFrom.sample(smooth_edge, vAt + (float2(float(x), float(y)) - 2.5) * uStep, metal::level(0.0));
      gl_FragColor = sum / 36.0;
    }
};

fragment float4 smaller_fragment(SmallerSeen in [[stage_in]], constant SmallerNumbers &numbers [[buffer(0)]], texture2d<float> uFrom [[texture(0)]]) {
    Smaller it;
    it.uStep = numbers.uStep.xy;
    it.uFrom = uFrom;
    it.vAt = in.vAt;
    it.gl_FragCoord = in.place;
    it.paint();
    return it.gl_FragColor;
}

struct BlurNumbers {
    float4 uStep;
    float4 uSpread;
};

struct BlurSeen {
    float4 place [[position]];
    float2 vAt;
};

vertex BlurSeen blur_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    BlurSeen out;
    out.vAt = float2(a.x, -a.y) * 0.5 + 0.5;
    out.place = float4(a, 0.0, 1.0);
    return out;
}

struct Blur {
    float4 gl_FragCoord, gl_FragColor;
    float2 uStep;
    float uSpread;
    float2 vAt;
    texture2d<float> uFrom;

    void paint() {
      float4 sum = float4(0.0); float total = 0.0;
      for (int i = -6; i <= 6; i++) { float w = exp(-float(i * i) / (2.0 * uSpread * uSpread)); sum += uFrom.sample(smooth_edge, vAt + float(i) * uStep, metal::level(0.0)) * w; total += w; }
      gl_FragColor = sum / total;
    }
};

fragment float4 blur_fragment(BlurSeen in [[stage_in]], constant BlurNumbers &numbers [[buffer(0)]], texture2d<float> uFrom [[texture(0)]]) {
    Blur it;
    it.uStep = numbers.uStep.xy;
    it.uSpread = numbers.uSpread.x;
    it.uFrom = uFrom;
    it.vAt = in.vAt;
    it.gl_FragCoord = in.place;
    it.paint();
    return it.gl_FragColor;
}

// What goes on the display: two skies mixed, with and without rain or snow in front

struct ShowNumbers {
    float4 uMix;
    float4 uHeight;
};

struct ShowSeen {
    float4 place [[position]];
    float2 vAt;
};

vertex ShowSeen show_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    ShowSeen out;
    out.vAt = float2(a.x, a.y) * 0.5 + 0.5;
    out.place = float4(a, 0.0, 1.0);
    return out;
}

struct Show {
    float4 gl_FragCoord, gl_FragColor;
    float uMix;
    float uHeight;
    float2 vAt;
    texture2d<float> uOld;
    texture2d<float> uNew;

    float grain() { return (fract(dot(gl_FragCoord.xy, float2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }
    void paint() {
      float3 col = mix(uOld.sample(smooth_edge, vAt, metal::level(0.0)).rgb, uNew.sample(smooth_edge, vAt, metal::level(0.0)).rgb, uMix);
      gl_FragColor = float4(col + grain(), 1.0);
    }
};

fragment float4 show_fragment(ShowSeen in [[stage_in]], constant ShowNumbers &numbers [[buffer(0)]], texture2d<float> uOld [[texture(0)]], texture2d<float> uNew [[texture(1)]]) {
    Show it;
    it.uMix = numbers.uMix.x;
    it.uHeight = numbers.uHeight.x;
    it.uOld = uOld;
    it.uNew = uNew;
    it.vAt = in.vAt;
    it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);
    it.paint();
    return it.gl_FragColor;
}

struct WetNumbers {
    float4 uMix;
    float4 uRes;
    float4 uLean;
    float4 uInk;
    float4 uSheet[2];
    float4 uHeight;
};

struct WetSeen {
    float4 place [[position]];
    float2 vAt;
};

vertex WetSeen wet_vertex(uint corner [[vertex_id]]) {
    float2 a = float2(corner == 1 ? 3.0 : -1.0, corner == 2 ? 3.0 : -1.0);
    WetSeen out;
    out.vAt = float2(a.x, a.y) * 0.5 + 0.5;
    out.place = float4(a, 0.0, 1.0);
    return out;
}

struct Wet {
    float4 gl_FragCoord, gl_FragColor;
    float uMix;
    float2 uRes;
    float2 uLean;
    float3 uInk;
    float4 uSheet[2];
    float uHeight;
    float2 vAt;
    texture2d<float> uOld;
    texture2d<float> uNew;
    texture2d<float> uFall;

    float grain() { return (fract(dot(gl_FragCoord.xy, float2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }
    void paint() {
      float3 col = mix(uOld.sample(smooth_edge, vAt, metal::level(0.0)).rgb, uNew.sample(smooth_edge, vAt, metal::level(0.0)).rgb, uMix);
      float2 p = (vAt - 0.5) * uRes; p = float2(p.x * uLean.x - p.y * uLean.y, p.x * uLean.y + p.y * uLean.x);
      float fall = 0.0, snow = step(uSheet[0].x, 0.0);
      for (int i = 0; i < 2; i++) {
        float wave = fract(p.y * uSheet[i].y * 1.7 + p.x * uSheet[i].x * 2.3) - 0.5;
        fall += uFall.sample(smooth_round, float2(p.x * uSheet[i].x + snow * wave * (0.5 - abs(wave)) * 0.19, p.y * uSheet[i].y + uSheet[i].z), metal::level(0.0)).r * uSheet[i].w;
      }
      col += (uInk - col) * min(fall * (1.0 + snow * (2.4 * col.g - 0.3)), 1.0);
      gl_FragColor = float4(col + grain(), 1.0);
    }
};

fragment float4 wet_fragment(WetSeen in [[stage_in]], constant WetNumbers &numbers [[buffer(0)]], texture2d<float> uOld [[texture(0)]], texture2d<float> uNew [[texture(1)]], texture2d<float> uFall [[texture(2)]]) {
    Wet it;
    it.uMix = numbers.uMix.x;
    it.uRes = numbers.uRes.xy;
    it.uLean = numbers.uLean.xy;
    it.uInk = numbers.uInk.xyz;
    for (int i = 0; i < 2; i++) it.uSheet[i] = numbers.uSheet[i];
    it.uHeight = numbers.uHeight.x;
    it.uOld = uOld;
    it.uNew = uNew;
    it.uFall = uFall;
    it.vAt = in.vAt;
    it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);
    it.paint();
    return it.gl_FragColor;
}

// The trails

struct TrailNumbers {
    float4 uShow;
    float4 uTrail;
    float4 uShade;
    float4 uView;
    float4 uTurn;
    float4 uHeight;
};

struct TrailSeen {
    float4 place [[position]];
    float4 vLie;
    float3 vAir;
    float3 vLit;
};

struct TrailCorner { float4 one, two, three; };

struct TrailCorners {
    float4 gl_Position;
    float4 uView;
    float2 uTurn;
    float2 aAt;
    float4 aLie;
    float3 aAir;
    float3 aLit;
    float4 vLie;
    float3 vAir;
    float3 vLit;

    void paint() {
      vLie = aLie; vAir = aAir; vLit = aLit;
      float2 p = float2(aAt.x * uTurn.x - aAt.y * uTurn.y, aAt.x * uTurn.y + aAt.y * uTurn.x);
      gl_Position = float4(p.x * uView.x, (uView.w - p.y * uView.z) * uView.y, 0.0, uView.z + p.y * uView.w);
    }
};

vertex TrailSeen trail_vertex(uint corner [[vertex_id]], constant TrailNumbers &numbers [[buffer(0)]], device const TrailCorner *all [[buffer(1)]]) {
    TrailCorners it;
    it.uView = numbers.uView;
    it.uTurn = numbers.uTurn.xy;
    it.aAt = all[corner].one.xy;
    it.aLie = float4(all[corner].one.zw, all[corner].two.xy);
    it.aAir = float3(all[corner].two.zw, all[corner].three.x);
    it.aLit = all[corner].three.yzw;
    it.paint();
    TrailSeen out;
    out.place = it.gl_Position;
    out.vLie = it.vLie;
    out.vAir = it.vAir;
    out.vLit = it.vLit;
    return out;
}

struct Trail {
    float4 gl_FragCoord, gl_FragColor;
    float2 uShow;
    float2 uTrail;
    float3 uShade;
    float4 uView;
    float2 uTurn;
    float uHeight;
    float4 vLie;
    float3 vAir;
    float3 vLit;
    texture2d<float> uNoise;
    texture2d<float> uNew;

     float n2(float2 p) { float2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return uNoise.sample(smooth_round, (i + f + 0.5) / 256.0, metal::level(0.0)).b; }
      float open() { return 1.0 - uNew.sample(smooth_edge, gl_FragCoord.xy / uShow, metal::level(0.0)).a; }
    float3 n2x(float2 p) { float2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return uNoise.sample(smooth_round, (i + f + 0.5) / 256.0, metal::level(0.0)).rba; }
    void paint() {
      float age = vAir.x, lean = vLie.z, born = uTrail.x - age;
      float code = floor(uTrail.y), life = fract(uTrail.y) * 1024.0, fast = floor(code / 200.0), row = code - fast * 200.0 + 0.5;
      float old = rise(10.0, 60.0, age), drawn = abs(lean) * old, way = lean < 0.0 ? -1.0 : 1.0;
      float3 slow = n2x(float2(born * 0.0125, row));
      float spent = age / life, lost = rise(0.42, 0.1, slow.x) * rise(40.0, 120.0, life) * (1.0 - 0.6 * rise(440.0, 540.0, life)) * rise(0.08, 0.4, spent);
      float going = rise(0.75, 0.93, spent), stays = (1.0 - going) * (1.0 - lost) * (1.0 - 0.6 * lost);
      float thin = 1.0 - 0.6 * going * (1.0 - old), u = vLie.x / thin;
      float3 stretch = n2x(float2(born * 0.05, row + 8.0));
      float thick = rise(0.22, 0.78, 0.5 * (slow.z + stretch.z)), far = 0.5 * (slow.y + stretch.y);
      float one = u - vLie.y / thin, other = u + vLie.y / thin, line = 0.5 * (exp(-one * one) + exp(-other * other));
      float grown = vLie.w, beside = vLie.x * grown, back = max(beside * lean, 0.0) * (0.1 + 0.6 * slow.y) * rise(1.0, 3.0, grown);
      float at = (born + (slow.x + slow.z - 1.0) * 26.0 + stretch.x * 7.0) * fast / 80.0;
      float3 lump = n2x(float2((at - back) * 0.2, row + 17.0 + beside * 0.2));
      float wisp = n2(float2((at - back * 0.5) * 0.6, row + 43.0 + beside * 0.6)), fine = n2(float2(at * 2.0, row + 101.0 + beside * 2.0));
      float grain = 0.5 + (lump.x - 0.5) * 0.5 * rise(1.5, 4.0, 5.0 * vAir.z) + (wisp - 0.5) * 0.42 * rise(1.5, 4.0, 1.67 * vAir.z) + (fine - 0.5) * 0.3 * rise(1.5, 4.0, 0.5 * vAir.z);
      float v = u + (0.8 * stretch.x + 0.5 * lump.y - 0.65) * old, side = v * way, q = v / (side > 0.0 ? 1.0 + drawn * (0.2 + 1.1 * far) : 1.0 - 0.2 * drawn), sq = q * q;
      float bell = exp(-sq * (1.0 + 1.5 * sq * drawn * step(side, 0.0)));
      float eaten = old * ((0.12 + 0.4 * lump.z) * (1.0 + 0.8 * rise(0.3, 1.2, abs(q))) + 0.4 * rise(-0.6, 1.4, q * way) * abs(lean) + 1.9 * lost + 1.5 * rise(0.42, 0.88, spent));
      float left = max(bell - eaten * (1.0 - grain) * 1.6, 0.0), streak = left * left / (left + 0.07) * (0.7 + 2.6 * thick);
      float veil = (1.0 - exp(-vAir.y * mix(line, streak, old) * stays)) * open();
      float shade = old * (0.12 + 0.3 * rise(-0.5, 1.3, q * way) * abs(lean));
      gl_FragColor = float4(mix(vLit, uShade, shade) * veil, veil);
    }
};

fragment float4 trail_fragment(TrailSeen in [[stage_in]], constant TrailNumbers &numbers [[buffer(0)]], texture2d<float> uNoise [[texture(0)]], texture2d<float> uNew [[texture(1)]]) {
    Trail it;
    it.uShow = numbers.uShow.xy;
    it.uTrail = numbers.uTrail.xy;
    it.uShade = numbers.uShade.xyz;
    it.uView = numbers.uView;
    it.uTurn = numbers.uTurn.xy;
    it.uHeight = numbers.uHeight.x;
    it.uNoise = uNoise;
    it.uNew = uNew;
    it.vLie = in.vLie;
    it.vAir = in.vAir;
    it.vLit = in.vLit;
    it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);
    it.paint();
    return it.gl_FragColor;
}

// The aircraft and their lights

struct DotNumbers {
    float4 uShow;
    float4 uRes;
    float4 uHeight;
};

struct DotSeen {
    float4 place [[position]];
    float2 vCorner;
    float4 vInk;
};

struct DotCorner { float4 one, ink; };

struct DotCorners {
    float4 gl_Position;
    float2 uRes;
    float2 aSpot;
    float2 aCorner;
    float aSize;
    float4 aInk;
    float2 vCorner;
    float4 vInk;

    void paint() {
      vCorner = aCorner; vInk = aInk;
      float2 at = (aSpot + aCorner * aSize) / uRes;
      gl_Position = float4(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0);
    }
};

vertex DotSeen dot_vertex(uint corner [[vertex_id]], constant DotNumbers &numbers [[buffer(0)]], device const DotCorner *all [[buffer(1)]]) {
    DotCorners it;
    it.uRes = numbers.uRes.xy;
    it.aSpot = all[corner].one.xy;
    it.aCorner = all[corner].one.zw;
    it.aSize = 0.0;
    it.aInk = all[corner].ink;
    it.paint();
    DotSeen out;
    out.place = it.gl_Position;
    out.vCorner = it.vCorner;
    out.vInk = it.vInk;
    return out;
}

struct Dot {
    float4 gl_FragCoord, gl_FragColor;
    float2 uShow;
    float2 uRes;
    float uHeight;
    float2 vCorner;
    float4 vInk;
    texture2d<float> uNew;

      float open() { return 1.0 - uNew.sample(smooth_edge, gl_FragCoord.xy / uShow, metal::level(0.0)).a; }
    void paint() {
      float far = dot(vCorner, vCorner);
      float f = vInk.a > 0.0 ? rise(1.0, 0.35, sqrt(far)) : exp(-far * 3.2) - 0.04;
      gl_FragColor = vInk * max(f, 0.0) * open();
    }
};

fragment float4 dot_fragment(DotSeen in [[stage_in]], constant DotNumbers &numbers [[buffer(0)]], texture2d<float> uNew [[texture(0)]]) {
    Dot it;
    it.uShow = numbers.uShow.xy;
    it.uRes = numbers.uRes.xy;
    it.uHeight = numbers.uHeight.x;
    it.uNew = uNew;
    it.vCorner = in.vCorner;
    it.vInk = in.vInk;
    it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);
    it.paint();
    return it.gl_FragColor;
}

// Frosted glass

struct PaneNumbers {
    float4 uShow;
    float4 uPane;
    float4 uRound;
    float4 uRes;
    float4 uHeight;
};

struct PaneSeen {
    float4 place [[position]];
};

struct PaneCorners {
    float4 gl_Position;
    float4 uPane;
    float2 uRes;
    float2 aAt;

    void paint() { gl_Position = float4((uPane.xy - 1.0 + aAt * (uPane.zw + 2.0)) / uRes * 2.0 - 1.0, 0.0, 1.0); }
};

vertex PaneSeen pane_vertex(uint corner [[vertex_id]], constant PaneNumbers &numbers [[buffer(0)]], device const float2 *all [[buffer(1)]]) {
    PaneCorners it;
    it.uPane = numbers.uPane;
    it.uRes = numbers.uRes.xy;
    it.aAt = all[corner];
    it.paint();
    PaneSeen out;
    out.place = it.gl_Position;
    return out;
}

struct Pane {
    float4 gl_FragCoord, gl_FragColor;
    float3 uShow;
    float4 uPane;
    float2 uRound;
    float2 uRes;
    float uHeight;
    texture2d<float> uOld;
    texture2d<float> uNew;

    float grain() { return (fract(dot(gl_FragCoord.xy, float2(0.7548776662, 0.5698402910))) - 0.5) / 255.0; }
    void paint() {
      float2 uv = gl_FragCoord.xy / uShow.xy, mid = uPane.zw * 0.5, from = abs(gl_FragCoord.xy - uPane.xy - mid) - mid + uRound.x;
      float inside = clamp(0.5 - (length(max(from, 0.0)) + min(max(from.x, from.y), 0.0) - uRound.x), 0.0, 1.0) * uRound.y;
      float3 col = mix(uOld.sample(smooth_edge, uv, metal::level(0.0)).rgb, uNew.sample(smooth_edge, uv, metal::level(0.0)).rgb, uShow.z);
      col = mix(float3(dot(col, float3(0.2126, 0.7152, 0.0722))), col, 1.3) + grain();
      gl_FragColor = float4(col * inside, inside);
    }
};

fragment float4 pane_fragment(PaneSeen in [[stage_in]], constant PaneNumbers &numbers [[buffer(0)]], texture2d<float> uOld [[texture(0)]], texture2d<float> uNew [[texture(1)]]) {
    Pane it;
    it.uShow = numbers.uShow.xyz;
    it.uPane = numbers.uPane;
    it.uRound = numbers.uRound.xy;
    it.uRes = numbers.uRes.xy;
    it.uHeight = numbers.uHeight.x;
    it.uOld = uOld;
    it.uNew = uNew;
    it.gl_FragCoord = float4(in.place.x, numbers.uHeight.x - in.place.y, 0.0, 1.0);
    it.paint();
    return it.gl_FragColor;
}
