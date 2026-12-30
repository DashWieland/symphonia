import type { Colour } from "./figure";
import type { Break } from "./schedule";
import { BG, HUB } from "./figure";

// How the circle gets onto the glass. figure.ts and body.ts draw a clean picture, and this prints it in coarse bits, with a
// different screen for every preset, and lets the sound break it. When a hit stutters, its step on the picture is cut into the
// same number of repeats. When one is dropped, there's a hole. Everything that sounds also leaves the circle as an arc and
// travels out across the page, so the page round the circle is the last few seconds of the loop.
// Without WebGL the clean picture shows instead, and nothing else changes.

const BREAKS = 12;                    // how many can show at once
const TURN = 512;                     // points round one row of the trail
const ROWS = 160;                     // how many moments back it goes
const RATE = 40;                      // moments a second
const KINDS = ["stutter", "drop", "again", "swap", "limb", "leap"] as const;
/** The dots each preset is printed in. */
const SCREENS: Record<string, number> = {
  "Bosch Hellscape": 1, //        engraved, with a second set of lines where it's bright
  "Corrupted Nostalgia": 2, //    the checked dots of old computers
  "Adult Swim Fever Dream": 3, // newspaper dots
  "Cathedral of Flesh": 4, //     grooves that follow the circle
  "VHS Purgatory": 5, //          lines across
};
/** What they are called, for choosing one yourself. */
export const PRINTS = ["Grain", "Etched", "Checks", "Dots", "Grooves", "Lines"];
export const screenOf = (preset: string) => SCREENS[preset] ?? 0;

/** The same dots as a small picture that repeats, for the controls: dark specks to lay over a colour. */
export function dotted(kind: number, strong = 0.26) {
  const n = 60;
  const c = Object.assign(document.createElement("canvas"), { width: n, height: n }).getContext("2d")!;
  const saw = (v: number) => Math.abs((((v % 1) + 1) % 1) * 2 - 1);
  const grit = (x: number, y: number) => (52.9829 * ((0.06711056 * x + 0.00583715 * y) % 1)) % 1;
  const at = (x: number, y: number) => {
    if (kind === 1) return saw((x + y) / 5);
    if (kind === 2) return ((x >> 1) ^ (y >> 1)) & 1;
    if (kind === 3) return 0.5 + 0.25 * (Math.cos(x * 1.0472) + Math.cos(y * 1.0472));
    if (kind === 4) return saw(y / 5);
    if (kind === 5) return saw(y / 4) * 0.7 + grit(x, y) * 0.3;
    return grit(x, y);
  };
  c.fillStyle = `rgba(0,0,0,${strong})`;
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (at(x, y) > 0.62) c.fillRect(x, y, 1, 1);
  return c.canvas.toDataURL();
}

const DOTS = `
float saw(float v) { return abs(fract(v) * 2. - 1.); }
float grit(vec2 p) { return fract(52.9829 * fract(dot(p, vec2(.06711056, .00583715)))); }
float dots(int kind, vec2 p, float r) {
  if (kind == 1) return min(saw((p.x + p.y) / 5.), .55 + .45 * saw((p.x - p.y) / 5.));
  if (kind == 2) { ivec2 q = ivec2(p) & 3; int a = q.x ^ q.y; return (float(((a & 1) << 3) | ((q.y & 1) << 2) | (a & 2) | ((q.y & 2) >> 1)) + .5) / 16.; }
  if (kind == 3) return .5 + .245 * (cos((p.x + p.y) * 1.0472) + cos((p.x - p.y) * 1.0472));
  if (kind == 4) return saw(r / 4.5) * .85 + grit(p) * .15;
  if (kind == 5) return saw(p.y / 4.) * .7 + grit(p) * .3;
  return grit(p);
}`;
const CORNERS = `#version 300 es
void main() { gl_Position = vec4(vec2((gl_VertexID << 1) & 2, gl_VertexID & 2) * 2. - 1., 0, 1); }`;
const BREAK_IT = `#version 300 es
precision highp float;
uniform sampler2D fig, before, trail;
uniform vec2 size;
uniform vec3 disc, bg;
uniform float mood[5], wind, time, calm, keep, row, side, still;
uniform vec4 where_[${BREAKS}], what[${BREAKS}];
out vec4 colour;
const float TAU = 6.2831853;
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec2 to(float r, float a) { return vec2(sin(a * TAU), -cos(a * TAU)) * r; }
vec3 clean(vec2 u) { vec4 s = texture(fig, u / 1000. + .5); return bg * (1. - s.a) + s.rgb; }
void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 u = (px - disc.xy) / disc.z;
  float loose = (1. - calm) * (1. - still);
  // Corrupt: blocks of the picture are read from the wrong place
  float beat = floor(time * 7.);
  vec2 block = floor(u / vec2(110., 26.));
  if (length(u) > ${HUB + 10}. && hash(block + beat) < mood[2] * mood[2] * .11 * loose) u.x += (hash(block + beat + 7.) - .5) * 90.;
  // Decay: worn tape, so lines wander, and now and then a crease climbs through
  float line = floor(u.y / 5.);
  float crease = smoothstep(46., 0., abs(u.y - 620. + mod(time * 150., 1900.)));
  u.x += mood[1] * loose * (7. * sin(u.y * .013 + time * 1.1) + 5. * (hash(vec2(line, beat)) - .5) + crease * 34. * (hash(vec2(line, beat + 3.)) - .2));
  // Tension: winds in through the bar and lets go on beat one
  float tight = mood[3] * wind * loose;
  u *= 1. + .05 * tight;
  float r = length(u), a = fract(atan(u.x, -u.y) / TAU + 1.);
  float free = smoothstep(${HUB}., ${HUB + 40}., r);
  a += free * tight * .0022 * sin(r * 1.1 + time * 70.);
  // Grotesque: it swells and leans
  a += free * mood[0] * loose * .011 * sin(r * .021 + time * .6);
  r += free * mood[0] * loose * 7. * sin(a * TAU * 5. - time * .8);
  float hole = 0., extra = -1.;
  float across = r;
  for (int i = 0; i < ${BREAKS}; i++) {
    float left = what[i].z;
    if (left <= 0.) continue;
    float q = fract(a - where_[i].x + 1.) / where_[i].y;
    if (q >= 1. || r < where_[i].z || (r > where_[i].w && r < 505.)) continue;
    if (hash(vec2(floor(r / 9.), what[i].w)) > left * 1.6) continue; // it heals a line at a time
    int kind = int(what[i].x);
    float n = what[i].y;
    if (kind == 0) a = where_[i].x + mod(q, 1. / n) * where_[i].y;
    else if (kind == 1) hole = 1.;
    else if (kind == 2) a -= n * where_[i].y;
    else if (kind == 3) across = r + n;
    else if (kind == 4) extra = a - n * where_[i].y;
    else across = r - n;
  }
  vec3 c;
  if (r < 505.) {
    // Grotesque again: the colours are printed out of line with each other
    float slip = free * mood[0] * loose * 3.;
    vec2 at = to(across, a);
    c = clean(at);
    if (slip > .3) { c.r = clean(at + vec2(slip, slip * .5)).r; c.b = clean(at - vec2(slip, 0)).b; }
    if (extra > -1.) c = max(c, clean(to(across, extra)) * .85);
    if (hole > 0.) c = bg + .14 * step(.72, hash(px + beat));
  } else {
    float out_ = r - 505.;
    vec3 w = texture(trail, vec2(a, (row - out_ / ${(260 / RATE).toFixed(3)}) / ${ROWS}.)).rgb;
    float fade = exp(-out_ / 480.) * .85 * smoothstep(0., 70., size.y - px.y);
    c = bg + w * w * fade * (px.x > side ? .45 : 1.);
  }
  // What was there a moment ago: longer with Dread, and sinking inward
  vec2 v = (px - disc.xy) * (1. + mood[4] * .012 * (1. - still)) + vec2(mood[1] * .8 * loose, 0) + disc.xy;
  vec3 old = texture(before, vec2(v.x, size.y - v.y) / size).rgb;
  colour = vec4(max(c, mix(bg, old, keep) - .003), 1);
}`;
const PRINT = `#version 300 es
precision highp float;
uniform sampler2D before;
uniform vec2 size;
uniform vec3 disc, bg;
uniform int screen;
out vec4 colour;
${DOTS}
void main() {
  vec3 c = texelFetch(before, ivec2(gl_FragCoord.xy), 0).rgb;
  vec3 d = c - bg;
  float m = max(max(d.r, d.g), max(d.b, 0.));
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  float v = sqrt(m) * 5.;
  float w = floor(v + dots(screen, floor(px), length(px - disc.xy))) / 5.;
  colour = vec4(m < .004 ? bg : bg + d * (w * w / m), 1);
}`;

interface Sound { from: number; wide: number; colour: Colour; loud: number; at: number; long: number; cuts: number }
interface Scar { where: [number, number, number, number]; what: [number, number, number, number]; at: number; long: number }

/** What the moods and the pointer are doing to the picture right now. */
export interface Weather { moods: number[]; wind: number; calm: number; screen: number; still: boolean }

export function printer(glass: HTMLCanvasElement, fig: HTMLCanvasElement) {
  const gl = glass.getContext("webgl2", { alpha: false, antialias: false, depth: false });
  if (!gl) return null;
  const shader = (kind: number, text: string) => {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, text);
    gl.compileShader(s);
    return s;
  };
  const program = (text: string) => {
    const made = gl.createProgram();
    gl.attachShader(made, shader(gl.VERTEX_SHADER, CORNERS));
    const s = shader(gl.FRAGMENT_SHADER, text);
    gl.attachShader(made, s);
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) {
      console.error(gl.getShaderInfoLog(s) || gl.getProgramInfoLog(made));
      return null;
    }
    const known = new Map<string, WebGLUniformLocation | null>();
    return {
      use: () => gl.useProgram(made),
      at: (name: string) => {
        if (!known.has(name)) known.set(name, gl.getUniformLocation(made, name));
        return known.get(name)!;
      },
    };
  };
  const [breakIt, print] = [program(BREAK_IT), program(PRINT)];
  if (!breakIt || !print) return null;

  const texture = (filter: number, wrap: number) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    return t;
  };
  const picture = texture(gl.LINEAR, gl.CLAMP_TO_EDGE);
  const trail = texture(gl.LINEAR, gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, TURN, ROWS, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(TURN * ROWS * 4));
  let pages = [0, 1].map(() => ({ t: texture(gl.LINEAR, gl.CLAMP_TO_EDGE), f: gl.createFramebuffer() }));
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  let disc = [0, 0, 1];
  let side = 1e6;
  let row = 0;
  let clock = 0;
  let sounds: Sound[] = [];
  let scars: Scar[] = [];
  const line = new Uint8Array(TURN * 4);
  let lost = false;
  glass.addEventListener("webglcontextlost", () => { lost = true; });

  /** Write one moment of the trail: every sound still going, over its own part of the turn. */
  const moment = (t: number) => {
    line.fill(0);
    sounds = sounds.filter(s => t < s.at + s.long);
    for (const s of sounds) {
      const q = (t - s.at) / s.long;
      if (q < 0 || (s.cuts > 1 && (q * s.cuts) % 1 > 0.6)) continue;
      const v = Math.sqrt(s.loud) * (1 - q * 0.6);
      const from = Math.round(s.from * TURN);
      for (let i = 0; i < s.wide * TURN; i++) {
        const o = ((from + i + TURN) % TURN) * 4;
        for (let j = 0; j < 3; j++) line[o + j] = Math.max(line[o + j]!, Math.sqrt(s.colour[j]! / 255) * 255 * v);
      }
    }
    for (let o = 3; o < line.length; o += 4) line[o] = 255; // or the colours would be multiplied by nothing on the way in
    gl.bindTexture(gl.TEXTURE_2D, trail);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row % ROWS, TURN, 1, gl.RGBA, gl.UNSIGNED_BYTE, line);
  };

  return {
    lost: () => lost,
    /** Fit the glass over the page. Everything is in page pixels: its own size, the circle's centre and width, and where the controls begin. */
    fit(wide: number, tall: number, x: number, y: number, across: number, controls: number, cell: number) {
      const w = Math.ceil(wide / cell), h = Math.ceil(tall / cell);
      disc = [x / cell, y / cell, across / cell / 1000];
      side = controls / cell;
      if (glass.width === w && glass.height === h) return;
      glass.width = w;
      glass.height = h;
      for (const { t, f } of pages) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, f);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      }
    },
    /** Something sounds, from this part of the turn. `long` is in seconds. */
    sound(from: number, wide: number, colour: Colour, loud: number, long: number, cuts = 1) {
      sounds.push({ from, wide, colour, loud, at: clock, long, cuts });
    },
    /** A mood broke what a ring plays. `inner` and `outer` are where the ring is, and `shift` how far a swap or leap reaches. */
    scar({ kind, amount }: Break, from: number, wide: number, inner: number, outer: number, shift: number, long: number) {
      const n = kind === "swap" || kind === "leap" ? shift : amount;
      scars.push({ where: [from, wide, inner, outer], what: [KINDS.indexOf(kind), n, 1, Math.random() * 99], at: clock, long });
      if (scars.length > BREAKS) scars.shift();
    },
    draw(dt: number, { moods, wind, calm, screen, still }: Weather) {
      if (lost || !glass.width) return;
      clock += dt;
      for (const goal = Math.floor(clock * RATE); row < goal; ) {
        row++;
        moment(row / RATE);
      }
      gl.bindTexture(gl.TEXTURE_2D, picture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, fig);
      const bg = BG.map(v => v / 255) as [number, number, number];
      const [from, to] = pages as [typeof pages[0], typeof pages[0]];
      const read = (unit: number, t: WebGLTexture, spot: WebGLUniformLocation | null) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.uniform1i(spot, unit);
      };
      const common = (q: typeof breakIt) => {
        gl.uniform2f(q.at("size"), glass.width, glass.height);
        gl.uniform3f(q.at("disc"), ...(disc as [number, number, number]));
        gl.uniform3f(q.at("bg"), ...bg);
      };
      gl.viewport(0, 0, glass.width, glass.height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.f);
      breakIt.use();
      common(breakIt);
      read(1, from.t, breakIt.at("before"));
      read(2, trail, breakIt.at("trail"));
      read(0, picture, breakIt.at("fig"));
      gl.uniform1fv(breakIt.at("mood"), moods);
      for (const [name, v] of Object.entries({
        wind, calm, time: clock % 1000, side, still: +still,
        row: ((clock * RATE) % ROWS) + ROWS, keep: still ? 0 : (0.72 + 0.23 * moods[4]!) ** (dt * 60),
      })) gl.uniform1f(breakIt.at(name), v);
      scars = scars.filter(s => clock < s.at + s.long);
      const [wheres, whats] = [new Float32Array(BREAKS * 4), new Float32Array(BREAKS * 4)];
      scars.forEach((s, i) => {
        wheres.set(s.where, i * 4);
        whats.set(s.what, i * 4);
        whats[i * 4 + 2] = still ? 0 : 1 - (clock - s.at) / s.long;
      });
      gl.uniform4fv(breakIt.at("where_"), wheres);
      gl.uniform4fv(breakIt.at("what"), whats);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      print.use();
      common(print);
      gl.uniform1i(print.at("screen"), screen);
      read(0, to.t, print.at("before"));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      pages = [to, from];
    },
  };
}
