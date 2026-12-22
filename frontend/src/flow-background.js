// Scene shaders adapted from GradientsHub's export and https://github.com/kubai087/glasswork.
/*! MIT License

Copyright (c) 2026 Kubai087

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/

const VERTEX = `#version 300 es
void main() {
  vec2 point = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(point * 2.0 - 1.0, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
uniform vec2 uRes;
uniform float uTime;
uniform vec3 palette[5];
uniform vec4 uSurface;
uniform float vignette;
out vec4 outColor;

#define softness uSurface.x
#define rim uSurface.y
#define glow uSurface.z
#define shadow uSurface.w
const float warp = .65;
const float focus = 1.4 + 64.0 / 25.0;
const float grain = 4.0 / 500.0;

vec2 point() {
  return gl_FragCoord.xy / uRes;
}

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  mat2 m = mat2(1.6, 1.2, -1.2, 1.6);
  for (int i = 0; i < 5; i++) {
    v += a * noise(p);
    p = m * p;
    a *= 0.5;
  }
  return v;
}

float bell(float distance, float width) {
  float x = distance / width;
  return exp(-x * x);
}

float mask(float distance, float width) {
  return smoothstep(-width, width, distance);
}

void finish(vec3 color) {
  vec2 edge = point() - .5;
  color *= 1. - vignette * dot(edge, edge) * 1.75;
  color += (hash(gl_FragCoord.xy) - .5) * grain;
  outColor = vec4(clamp(color, 0., 1.), 1.);
}
`;

const TIDE = `
void main() {
  vec2 uv = point();
  float x = uv.x, y = 1. - uv.y, t = uTime * .17;
  float a = x - .45;
  float swell = .08 * warp * sin(t + a * 4.);
  float horizon = .39 + .048 * cos(a * 5. + t * .35) + swell;
  vec3 c = mix(palette[0], palette[1], smoothstep(-.08, .37, y));
  float peak = horizon - .158 * bell(a + .12 + .08 * sin(t), .157);
  vec3 hill = mix(palette[2], palette[4], smoothstep(-.29, .15, a));
  c = mix(c, hill, mask(y - peak, .025 + softness * .16));
  float d = y - horizon;
  vec3 sea = mix(palette[2], palette[4], smoothstep(.32, 1.05, y + .09 * cos(a * 7. - t)));
  sea = mix(sea, palette[3], .66 * bell(a - .14, .38) * bell(d, .22));
  c = mix(c, sea, mask(d, .015 + softness * .065));
  c += vec3(1., .52, .47) * glow * .7 * bell(d, .016 + softness * .02) * bell(a + .06, .29);
  float arc = .49 + .19 * sin(a * 3.7 + .52 + .34 * sin(t)) + .07 * warp * sin(a * 6. - t);
  float v = y - arc;
  vec3 veil = mix(palette[3], palette[2], smoothstep(.22, .89, x));
  c = mix(c, veil, mask(d, .03) * mask(-v, .025) * (.34 + .49 * bell(a + .18, .27)));
  c += vec3(.85, .94, 1.) * rim * bell(v, .0018 + softness * .006) * bell(a + .19, .43);
  c += glow * .24 * bell(v, .078);
  c = mix(c, palette[3], .6 * mask(y - .88 + .14 * cos(a * 7. + t), .12) * smoothstep(.2, .52, abs(a)));
  finish(c);
}`;

const REEDS = `
void main() {
  vec2 p = point();
  float t = uTime * .17;
  float n = 21.;
  float col = floor((p.x - .5) * n + .5);
  float x = col / n;
  float peak = .18 + .13 * warp * sin(t + 3. * x) + .61 * exp(-10. * pow(abs(x - .11 * cos(t)), 1.7));
  float v = peak - p.y + .04 * warp * sin(col * .86 + t * 2.);
  float f = .75 + softness * .57;
  vec3 c = mix(palette[0], palette[1], smoothstep(-.13, .22 * f, v));
  c = mix(c, palette[2], smoothstep(.08, .39 * f, v));
  c = mix(c, palette[3], smoothstep(.27, .56 * f, v) * (.7 + .34 * glow));
  c = mix(c, palette[4], smoothstep(.39, .72 * f, v));
  float stripe = fract((p.x - .5) * n + .5);
  c += bell(v - .28, .23) * (.055 * rim * stripe - .055 * shadow * (1. - stripe));
  finish(c);
}`;

const PEARL = `
void main() {
  vec2 p = point();
  float t = uTime * .18;
  float u = p.x - p.y * .38 * warp;
  float f = fract(u * 7. + .15 * sin(t));
  float x = u + .17 * f;
  float v = .49 + .31 * sin(8. * x + t) * cos(4. * p.y - t * .6) + .22 * sin(10. * p.y + 4. * x + t);
  v += .27 * glow * f - .26 * shadow * (1. - f);
  vec3 c = mix(palette[0], palette[1], smoothstep(-.2, .44, v));
  c = mix(c, palette[2], smoothstep(.22, .73, v));
  c = mix(c, palette[3], smoothstep(.58, 1., v));
  finish(mix(c, palette[4], rim * .6 * bell(f - 1., .02 + softness * .24)));
}`;

const ORBIT = `
void main() {
  vec2 p = point();
  float t = uTime * .12;
  float x = p.x + .08 * sin(t);
  float y = p.y - .78 - .1 * cos(t);
  float r = length(vec2(x + .55, y * (.6 + warp)));
  float f = fract(r * 6. - .24 * t);
  float v = clamp(.09 + .61 * (1. - p.y) + .31 * bell(x - .76, .54) - .27 * p.y
    + .26 * cos(x * 3. + .42) + .12 * (1. - p.y), 0., 1.);
  v += .11 * glow * bell(f - .88, .23) - shadow * .13 * (1. - f);
  vec3 c = mix(palette[0], palette[1], smoothstep(.06, .52, v));
  c = mix(c, palette[2], smoothstep(.37, .71, v));
  c = mix(c, palette[3], smoothstep(.64, .92, v));
  c = mix(c, palette[4], smoothstep(.84, 1.1, v));
  c += rim * .22 * bell(f - .973, .008 + softness * .15) * smoothstep(.02, .54, v);
  finish(c);
}`;

const MESH = `
void main() {
  float ar = uRes.x / uRes.y;
  vec2 p = gl_FragCoord.xy / uRes.y;
  float t = uTime * .12;
  vec2 q = p + warp * vec2(fbm(p * 1.2 + t), fbm(p * 1.2 - t + 3.1)) - warp * .5;
  vec3 color = vec3(0.);
  float total = 0.;
  for (int i = 0; i < 5; i++) {
    float fi = float(i);
    vec2 center = vec2(.5 * ar, .5) + vec2(cos(t * (.7 + .13 * fi) + fi * 1.7) * .46 * ar,
      sin(t * (.9 + .11 * fi) + fi * 2.3) * .42);
    float d = length(q - center);
    float weight = 1. / (pow(d, focus) + .015);
    color += weight * palette[i];
    total += weight;
  }
  color /= total;
  color *= .94 + .1 * fbm(p * 2. - t);
  finish(color);
}`;

const AURORA = `
void main() {
  vec2 p = point();
  float t = uTime * .13;
  float x = p.x;
  float bend = .32 + warp * (.22 * sin(6.3 * x + .43 * t) + .054 * cos(12. * x + t));
  float d = p.y - bend;
  float streak = fbm(vec2(48. * x + .85 * d, t));
  float rays = .5 + streak * .84 + .32 * noise(vec2(x * 195. + d, t));
  float core = bell(x - .46 - .16 * cos(t), .065 + .04 * softness);
  vec3 c = mix(palette[1], palette[0], p.y);
  vec3 tint = mix(palette[2], palette[3], streak);
  float fog = bell(d, d < 0. ? .025 + softness * .10 : .14 + softness * .24);
  c += tint * fog * (.16 + .65 * core) * mix(1., rays, warp) * glow;
  c += palette[4] * rim * bell(d, .055 + .08 * softness) * (.16 + core) * rays;
  c += step(.99938, hash(floor(gl_FragCoord.xy))) * (.33 + .23 * sin(t * 6. + gl_FragCoord.x)) * shadow;
  finish(c);
}`;

const MIST = `
void main() {
  vec2 p = point();
  float t = uTime * .065;
  vec2 q = p * 1.75;
  float n = fbm(q + vec2(t, -t));
  float h = p.y + warp * (fbm(q * 1.45 + n + t * .54) - .48);
  vec3 c = mix(palette[0], palette[1], smoothstep(.32, 1., h));
  c = mix(palette[2], c, smoothstep(.16, .75, h));
  c = mix(palette[3], c, smoothstep(-.1, .35, h));
  float sun = length((p - vec2(.37 + .16 * sin(t), .48 + .07 * cos(t))) * vec2(uRes.x / uRes.y, 1.));
  c = mix(c, palette[4], bell(sun, .085 + .35 * softness) * (.65 + glow * .32));
  c += rim * .26 * bell(h - .5, .09);
  c *= 1. - shadow * .55 * (1. - n);
  finish(c);
}`;

const GLASS = `
// Broad emissive curves behind the fluted sheet.
vec3 glassLight(vec2 p, float t, float blur) {
  float x = p.x, y = p.y;
  float warm = y - .52 + .29 * sin(3.9 * x + .6 * t - 1.4);
  float cool = y - .40 - .26 * cos(4.8 * x - .76 * t + 2.);
  float falloff = bell(x - .15 - .14 * cos(t), .55);
  vec3 c = mix(palette[0], palette[1], .16 + .69 * bell(y - .32, .46));
  c = mix(c, palette[4], .86 * bell(cool, .14 + blur) * bell(x - .75, .62));
  c = mix(c, palette[2], falloff * bell(warm, .16 + blur));
  c += glow * (palette[3] * falloff * bell(warm + .037, .032 + blur) * .85
    + palette[4] * bell(cool - .046, .022 + blur) * .56);
  return c;
}

void main() {
  vec2 p = point();
  float t = uTime * .14;
  float phase = p.x * clamp(17. * uRes.x / uRes.y, 12., 38.);
  float x = fract(phase) * 2. - 1.;
  float aa = fwidth(phase);
  float detail = 1. - smoothstep(.16, .55, aa);
  // Cylindrical normals bend the transmitted rays more at the shoulders.
  vec3 normal = normalize(vec3(x * .94, 0., sqrt(max(.001, 1. - x * x * .884))));
  vec3 ray = refract(vec3(0., 0., -1.), normal, 1. / 1.49);
  float bend = ray.x / (-ray.z) * warp * detail;
  vec2 q = p + vec2(bend * .48, bend * .085 * sin(4. * p.y + t));
  float blur = .009 + softness * .112;
  vec3 c = glassLight(q, t, blur);
  c.r = glassLight(q + vec2(bend * .046, 0.), t, blur).r;
  float edge = pow(abs(x), 5.);
  float reflection = .18 + .82 * bell(p.y - .48 - .28 * cos(p.x * 4. + t), .24);
  float spec = bell(x - .72 + .11 * sin(3. * p.y + t), .043 + .11 * softness + aa);
  float seam = bell(x + .90, .064 + aa);
  float stripe = bell(x + .48, .2 + .15 * softness);
  c *= 1. - detail * shadow * (.62 * seam + .32 * stripe);
  c += detail * rim * reflection * (vec3(.89, .94, 1.) * (spec * .87 + .24 * edge) + palette[3] * .24 * stripe);
  c += detail * glow * .12 * bell(abs(x) - .96, .033 + aa);
  float peak = max(c.r, max(c.g, c.b));
  if (peak > .72) c *= (.72 + .28 * (1. - exp(-3.57 * (peak - .72)))) / peak;
  finish(c);
}`;

const JADE = `
vec3 sheet(vec3 under, vec3 tint, float d, float blur) {
  vec3 base = under * (1. - shadow * .48 * bell(d + .028, .075));
  vec3 c = mix(base, tint, mask(d, blur) * .94);
  c += rim * vec3(.88, .92, 1.) * bell(d, .001 + softness * .005) * .72;
  return c + glow * .22 * bell(d, .055);
}

void main() {
  vec2 uv = point();
  float x = uv.x, y = 1. - uv.y, t = uTime * .14;
  vec3 c = mix(palette[0], palette[1], smoothstep(0., 1., x + .25 * y));
  for (int i = 0; i < 4; i++) {
    float k = float(i);
    float a = x - .5;
    float d = y - .11 - k * .24 + .58 * a * cos(k * 2.7 + .17 * t)
      + warp * .25 * sin(a * 4. + t + k * 1.6);
    vec3 tint = mix(palette[i + 1], palette[i], smoothstep(-.08, .78, d + .18 * sin(x * 5. + t)));
    c = sheet(c, tint, d, .001 + softness * .08);
  }
  finish(c);
}`;

const toRgb = (colors) => new Float32Array(colors.flatMap((color) =>
  color.slice(1).match(/../g).map((component) => Number.parseInt(component, 16) / 255)));

// GradientsHub's light and dark palettes share the same default scene settings.
export const FLOW_SCENES = {
  tide: {
    label: '潮汐', shader: TIDE, surface: [.34, .82, .74, 0], vignette: .1,
    light: ['#abbddd', '#ffe6af', '#00acf0', '#d4efff', '#0739c8'],
    dark: ['#060f38', '#8762ac', '#0977bc', '#75dffc', '#101561'],
  },
  reeds: {
    label: '芦苇', shader: REEDS, surface: [.35, .12, .88, .12], vignette: 0,
    light: ['#25473e', '#537f53', '#b8c86a', '#e2dfa5', '#f6efcf'],
    dark: ['#101e24', '#29594b', '#7da160', '#b0d46c', '#eeeea4'],
  },
  pearl: {
    label: '珠光', shader: PEARL, surface: [.38, .72, .62, .57], vignette: 0,
    light: ['#657d96', '#bbcbd7', '#ebf0f5', '#fffdfb', '#ffffff'],
    dark: ['#101625', '#526076', '#a3bdd4', '#dadfea', '#ffffff'],
  },
  orbit: {
    label: '轨道', shader: ORBIT, surface: [.21, .45, .52, .44], vignette: .1,
    light: ['#172996', '#3079ed', '#87cdff', '#f2edff', '#fffaff'],
    dark: ['#010619', '#003f9c', '#1088ff', '#bcdfff', '#ffe8ff'],
  },
  mesh: {
    label: '网格渐变', shader: MESH, surface: [0, 0, 0, 0], vignette: .1,
    light: ['#94edff', '#267fff', '#34bcff', '#c6efff', '#0351ce'],
    dark: ['#001939', '#135eda', '#008cb8', '#052860', '#0077e3'],
  },
  aurora: {
    label: '极光', shader: AURORA, surface: [.45, .62, .77, .86], vignette: .1,
    light: ['#96bbdd', '#e7f5ff', '#15659f', '#28bacb', '#85edff'],
    dark: ['#152044', '#19274b', '#318fba', '#89d9ff', '#c2ffff'],
  },
  mist: {
    label: '薄雾', shader: MIST, surface: [.45, .24, .65, .17], vignette: .1,
    light: ['#f8c7ac', '#7b9bce', '#d48ca1', '#6462b7', '#fff5bd'],
    dark: ['#784181', '#151631', '#ef8a78', '#220e49', '#ffd694'],
  },
  glass: {
    label: '玻璃', shader: GLASS, surface: [.36, .74, .78, .64], vignette: 0,
    light: ['#646e8c', '#95acdc', '#ff9c73', '#ffe6da', '#b7e3ff'],
    dark: ['#1c2136', '#324c78', '#ff8057', '#ffd0bd', '#80baff'],
  },
  jade: {
    label: '翡翠', shader: JADE, surface: [.12, .17, .15, .34], vignette: .1,
    light: ['#c2f892', '#8ee9ac', '#36bb76', '#087e58', '#6bdf91'],
    dark: ['#05322c', '#127257', '#74d890', '#176d42', '#0b463b'],
  },
};

export function createFlowBackground(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, preserveDrawingBuffer: true });
  if (!gl) return null;

  const scenes = new Map();
  function compile(type, source) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    gl.deleteShader(shader);
    return null;
  }

  function createScene({ shader, light, dark, surface, vignette }) {
    const program = gl.createProgram();
    if (!program) return null;
    const vertex = compile(gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl.FRAGMENT_SHADER, HEADER + shader);
    if (vertex && fragment) {
      gl.attachShader(program, vertex);
      gl.attachShader(program, fragment);
      gl.linkProgram(program);
    }
    if (vertex) gl.deleteShader(vertex);
    if (fragment) gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    const uniform = (name) => gl.getUniformLocation(program, name);
    return {
      program, surface, vignette, colors: { light: toRgb(light), dark: toRgb(dark) },
      size: uniform('uRes'), time: uniform('uTime'), palette: uniform('palette[0]'),
      material: uniform('uSurface'), fade: uniform('vignette'),
    };
  }

  return {
    draw(name, theme, time, width, height) {
      if (gl.isContextLost()) return false;
      if (!scenes.has(name)) scenes.set(name, createScene(FLOW_SCENES[name]));
      const scene = scenes.get(name);
      if (!scene) return false;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      gl.viewport(0, 0, width, height);
      gl.useProgram(scene.program);
      gl.uniform2f(scene.size, width, height);
      gl.uniform1f(scene.time, time);
      gl.uniform3fv(scene.palette, scene.colors[theme]);
      gl.uniform4fv(scene.material, scene.surface);
      gl.uniform1f(scene.fade, scene.vignette);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    },
    dispose() {
      for (const scene of scenes.values()) if (scene) gl.deleteProgram(scene.program);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
}
