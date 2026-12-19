// Lens front page hero: a glass lens refracting one beam into three.
// Plain WebGL 1, no libraries, no network. Progressive enhancement over the
// static SVG in index.html: if WebGL or the shader is unavailable, nothing
// changes and the SVG stays. Under prefers-reduced-motion one still frame is
// drawn and the animation never runs. Rendering pauses off-screen and in
// hidden tabs.
(function () {
  'use strict';

  var figure = document.getElementById('hero-art');
  var canvas = document.getElementById('hero-canvas');
  if (!figure || !canvas || !window.WebGLRenderingContext) return;

  var gl;
  try {
    gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
  } catch (e) { gl = null; }
  if (!gl) return;

  var VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

  // Scene, in canvas units (y in -0.5..0.5, x scaled by aspect):
  // a white beam enters from the left, meets a biconvex lens at the origin and
  // leaves as three coloured beams. The lens is ray-traced analytically as the
  // intersection of two spheres, refracting the beams behind it per channel
  // (slight dispersion) and reflecting a soft studio light.
  var FRAG = [
    'precision highp float;',
    'uniform vec2 uRes;',
    'uniform float uTime;',
    'uniform float uDark;',
    'uniform vec3 uBg0, uBg1, uWhite, uC0, uC1, uC2;',
    'const float CAM = 2.4;',
    'const float FOC = 1.7;',
    'const float ZB = -0.9;',          // background plane behind the lens
    'const float R = 0.78;',           // sphere radius
    'const float C = 0.63;',           // sphere centre offset along lens axis
    'mat3 rotY(float a){float c=cos(a),s=sin(a);return mat3(c,0.,-s, 0.,1.,0., s,0.,c);}',
    'mat3 rotX(float a){float c=cos(a),s=sin(a);return mat3(1.,0.,0., 0.,c,s, 0.,-s,c);}',
    'mat3 rotZ(float a){float c=cos(a),s=sin(a);return mat3(c,s,0., -s,c,0., 0.,0.,1.);}',

    'float beam(vec2 p, float ang, float w0, float grow, float side){',
    '  vec2 d = vec2(cos(ang), sin(ang));',
    '  float t = dot(p, d) * side;',
    '  float dist = abs(p.x*d.y - p.y*d.x);',
    '  float w = w0 + max(t,0.) * grow;',
    '  float core = exp(-dist*dist/(w*w));',
    '  float halo = exp(-dist*dist/(9.*w*w)) * 0.25;',
    '  return (core + halo) * smoothstep(-0.02, 0.06, t) * (w0 / w + 0.15);',
    '}',

    'vec3 scene(vec2 p){',
    '  float v = p.y + 0.5;',
    '  vec3 col = mix(uBg1, uBg0, smoothstep(0., 1., v));',
    '  float br = 0.9 + 0.1*sin(uTime*0.7);',
    '  float a = 0.20 + 0.012*sin(uTime*0.35);',
    '  float bw = beam(p, 3.14159265, 0.010, 0.010, 1.) * br;',
    '  float b0 = beam(p,  a, 0.010, 0.07, 1.);',
    '  float b1 = beam(p, 0., 0.010, 0.07, 1.);',
    '  float b2 = beam(p, -a, 0.010, 0.07, 1.);',
    '  float glow = exp(-dot(p,p)*70.) * 0.45;',
    '  vec3 add = uWhite*(bw + glow) + uC0*b0 + uC1*b1 + uC2*b2;',
    '  float cover = clamp(bw + glow + b0 + b1 + b2, 0., 1.);',
    '  vec3 lightMode = mix(col, (uWhite*(bw+glow) + uC0*b0 + uC1*b1 + uC2*b2) / max(bw+glow+b0+b1+b2, 1e-3), cover*0.85);',
    '  return mix(lightMode, col + add, uDark);',
    '}',

    'vec2 sph(vec3 ro, vec3 rd, vec3 c){',
    '  vec3 oc = ro - c; float b = dot(oc, rd); float h = b*b - dot(oc,oc) + R*R;',
    '  if (h < 0.) return vec2(1e9, -1e9);',
    '  h = sqrt(h); return vec2(-b - h, -b + h);',
    '}',

    // Object-space trace; returns entry/exit distances and the normal sphere ids.
    'vec4 lensHit(vec3 ro, vec3 rd){',
    '  vec3 c1 = vec3(C,0.,0.), c2 = vec3(-C,0.,0.);',
    '  vec2 s1 = sph(ro, rd, c1), s2 = sph(ro, rd, c2);',
    '  float tn = max(s1.x, s2.x); float tf = min(s1.y, s2.y);',
    '  return vec4(tn, tf, s1.x > s2.x ? 1. : 2., s1.y < s2.y ? 1. : 2.);',
    '}',
    'vec3 nrm(vec3 p, float id){ return normalize(p - (id < 1.5 ? vec3(C,0.,0.) : vec3(-C,0.,0.))); }',

    'vec3 env(vec3 r){',
    '  float sky = 0.5 + 0.5*r.y;',
    '  vec3 base = mix(uBg1, uBg0, sky) * (0.6 + 0.4*uDark);',
    '  float box = smoothstep(0.55, 0.9, r.y) * (1. - smoothstep(0.1, 0.7, abs(r.x + 0.25)));',
    '  float side = smoothstep(0.75, 0.98, -r.x) * 0.5;',
    '  return base + vec3(1.) * (box * 1.1 + side);',
    '}',

    // Refract through the lens for one index of refraction; returns where the
    // exiting ray meets the background plane, in screen units.
    'vec2 through(vec3 ro, vec3 rd, mat3 M, mat3 Mi, float ior, out float len){',
    '  vec3 o = Mi*ro, d = Mi*rd;',
    '  vec4 h = lensHit(o, d);',
    '  vec3 p = o + d*h.x; vec3 n = nrm(p, h.z);',
    '  vec3 d1 = refract(d, n, 1./ior);',
    '  vec4 h2 = lensHit(p + d1*1e-3, d1);',
    '  vec3 q = p + d1*(1e-3 + h2.y); vec3 n2 = nrm(q, h2.w);',
    '  vec3 d2 = refract(d1, -n2, ior);',
    '  if (dot(d2,d2) < 0.5) d2 = reflect(d1, -n2);',
    '  len = h2.y;',
    '  vec3 wo = M*q, wd = M*d2;',
    '  float s = (ZB - wo.z) / min(wd.z, -1e-3);',
    '  vec3 hit = wo + wd*s;',
    '  return hit.xy * FOC / (CAM - ZB);',
    '}',

    'void main(){',
    '  vec2 p = (gl_FragCoord.xy - 0.5*uRes) / uRes.y;',
    '  vec3 bg = scene(p);',
    '  vec3 ro = vec3(0.,0.,CAM);',
    '  vec3 rd = normalize(vec3(p, -FOC));',
    '  float yaw = -0.82 + 0.18*sin(uTime*0.23);',
    '  float tilt = 0.18*sin(uTime*0.17 + 1.3);',
    '  mat3 M = rotZ(tilt) * rotY(yaw) * rotX(0.25);',
    '  mat3 Mi = rotX(-0.25) * rotY(-yaw) * rotZ(-tilt);',
    '  vec4 h = lensHit(Mi*ro, Mi*rd);',
    '  float span = h.y - h.x;',
    '  if (span <= 0.) { gl_FragColor = vec4(pow(bg, vec3(1./2.2)), 1.); return; }',
    '  float cover = smoothstep(0., 0.012, span);',
    '  vec3 po = Mi*ro + (Mi*rd)*h.x;',
    '  vec3 n = M * nrm(po, h.z);',
    '  float l0, l1, l2;',
    '  vec2 qr = through(ro, rd, M, Mi, 1.47, l0);',
    '  vec2 qg = through(ro, rd, M, Mi, 1.50, l1);',
    '  vec2 qb = through(ro, rd, M, Mi, 1.53, l2);',
    '  vec3 refr = vec3(scene(qr).r, scene(qg).g, scene(qb).b);',
    '  vec3 tint = mix(vec3(0.82,0.88,0.97), vec3(0.88,0.93,1.0), uDark);',
    '  refr *= mix(vec3(1.), tint, clamp(l1*2.2, 0., 1.));',
    '  float fres = 0.04 + 0.96*pow(1. - max(dot(-rd, n), 0.), 5.);',
    '  vec3 refl = env(reflect(rd, n));',
    '  vec3 L = normalize(vec3(-0.5, 0.7, 0.6));',
    '  float spec = pow(max(dot(reflect(rd, n), L), 0.), 120.) * 2.0;',
    '  float rim = (1. - smoothstep(0.0, 0.05, span)) * 0.35;',
    '  vec3 glass = mix(refr, refl, fres) + spec + rim*mix(vec3(0.), vec3(1.), uDark + 0.4);',
    '  float edge = 1. - smoothstep(0.0, 0.3, span);',
    '  glass *= mix(vec3(1.), vec3(0.80,0.84,0.92), edge*(1.-uDark));',
    '  vec3 col = mix(bg, glass, cover);',
    '  gl_FragColor = vec4(pow(max(col, 0.), vec3(1./2.2)), 1.);',
    '}'
  ].join('\n');

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) { gl.deleteShader(s); return null; }
    return s;
  }

  var vs = compile(gl.VERTEX_SHADER, VERT);
  var fs = compile(gl.FRAGMENT_SHADER, FRAG);
  if (!vs || !fs) return;
  var prog = gl.createProgram();
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;
  gl.useProgram(prog);

  var buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  var loc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

  var U = {};
  ['uRes', 'uTime', 'uDark', 'uBg0', 'uBg1', 'uWhite', 'uC0', 'uC1', 'uC2'].forEach(function (n) {
    U[n] = gl.getUniformLocation(prog, n);
  });

  // Palette, in OKLCH like home.css. Background stops match the page's
  // --bg and --bg-deep so the canvas blends into the hero. Beams match the
  // --beam-* tokens (dark values are brighter so they glow additively).
  var PALETTE = {
    light: { bg0: [98.5, 0.004, 250], bg1: [95.5, 0.012, 260], white: [72, 0.03, 255],
             c0: [58, 0.16, 255], c1: [58, 0.19, 330], c2: [64, 0.14, 170] },
    dark:  { bg0: [17, 0.012, 260], bg1: [14, 0.016, 265], white: [80, 0.01, 255],
             c0: [62, 0.14, 255], c1: [60, 0.16, 330], c2: [70, 0.13, 170] }
  };

  // OKLCH (L in %, C, h in degrees) → linear sRGB, clamped. Björn Ottosson's matrices.
  function oklchToLinear(lch) {
    var L = lch[0] / 100, C = lch[1], h = lch[2] * Math.PI / 180;
    var a = C * Math.cos(h), b = C * Math.sin(h);
    var l = Math.pow(L + 0.3963377774 * a + 0.2158037573 * b, 3);
    var m = Math.pow(L - 0.1055613458 * a - 0.0638541728 * b, 3);
    var s = Math.pow(L - 0.0894841775 * a - 1.2914855480 * b, 3);
    return [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    ].map(function (v) { return Math.min(1, Math.max(0, v)); });
  }

  var darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
  var motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  function applyPalette() {
    var dark = darkQuery.matches;
    var p = dark ? PALETTE.dark : PALETTE.light;
    gl.uniform1f(U.uDark, dark ? 1 : 0);
    gl.uniform3fv(U.uBg0, oklchToLinear(p.bg0));
    gl.uniform3fv(U.uBg1, oklchToLinear(p.bg1));
    gl.uniform3fv(U.uWhite, oklchToLinear(p.white));
    gl.uniform3fv(U.uC0, oklchToLinear(p.c0));
    gl.uniform3fv(U.uC1, oklchToLinear(p.c1));
    gl.uniform3fv(U.uC2, oklchToLinear(p.c2));
  }

  // Keep the drawing buffer modest: cap the pixel ratio and total pixels so
  // phones and integrated GPUs stay cool.
  function resize() {
    var rect = canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    var w = Math.max(1, Math.round(rect.width * dpr));
    var h = Math.max(1, Math.round(rect.height * dpr));
    var max = 1200 * 1000;
    if (w * h > max) { var k = Math.sqrt(max / (w * h)); w = Math.round(w * k); h = Math.round(h * k); }
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w; canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
    gl.uniform2f(U.uRes, w, h);
  }

  var STILL_TIME = 4.0;   // a pleasing pose for the reduced-motion frame
  var start = performance.now();
  var raf = 0, visible = true, ready = false, lost = false;

  function draw(t) {
    if (lost) return;
    gl.uniform1f(U.uTime, t);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    if (!ready) { ready = true; figure.classList.add('gl-ready'); }
  }

  function frame(now) {
    raf = 0;
    draw(STILL_TIME + (now - start) / 1000);
    schedule();
  }

  function schedule() {
    if (raf || lost) return;
    if (motionQuery.matches || !visible || document.hidden) return;
    raf = requestAnimationFrame(frame);
  }

  function redraw() {
    resize();
    if (motionQuery.matches || !visible || document.hidden) draw(STILL_TIME);
    schedule();
  }

  applyPalette();
  resize();
  redraw();

  if (window.ResizeObserver) new ResizeObserver(redraw).observe(canvas);
  else window.addEventListener('resize', redraw);

  if (window.IntersectionObserver) {
    new IntersectionObserver(function (entries) {
      visible = entries[entries.length - 1].isIntersecting;
      schedule();
    }).observe(canvas);
  }
  document.addEventListener('visibilitychange', schedule);

  function onChange(q, fn) {
    if (q.addEventListener) q.addEventListener('change', fn); else q.addListener(fn);
  }
  onChange(darkQuery, function () { applyPalette(); redraw(); });
  onChange(motionQuery, function () {
    if (motionQuery.matches && raf) { cancelAnimationFrame(raf); raf = 0; }
    start = performance.now();
    redraw();
  });

  // If the GPU drops the context, fall back to the static SVG.
  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    lost = true;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    figure.classList.remove('gl-ready');
  });
})();
