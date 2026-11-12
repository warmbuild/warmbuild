// A flame and rising embers drawn by one fragment shader. It renders at a fraction of the CSS size
// (fire is soft, so nobody sees the upscale), caps devicePixelRatio, and runs only while the canvas
// is on screen and the tab is visible. With reduced motion it draws one still frame.

const VERT = `attribute vec2 p;void main(){gl_Position=vec4(p,0.,1.);}`;

const FRAG = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform vec2 r;uniform float t;uniform vec2 m;uniform float h;uniform float a;
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float v=0.,w=.5;for(int i=0;i<5;i++){v+=w*noise(p);p=p*2.03+vec2(1.7,9.2);w*=.5;}return v;}
vec3 ramp(float f){
vec3 c=mix(vec3(0.),vec3(.45,.05,.01),smoothstep(.0,.25,f));
c=mix(c,vec3(.95,.27,.04),smoothstep(.2,.5,f));
c=mix(c,vec3(1.,.62,.16),smoothstep(.45,.75,f));
c=mix(c,vec3(1.,.93,.7),smoothstep(.72,.98,f));
return c;}
void main(){
vec2 uv=gl_FragCoord.xy/r;float asp=r.x/r.y;vec2 q=vec2(uv.x*asp,uv.y);
vec2 mp=vec2(m.x*asp,m.y);float md=length(q-mp);
float lean=(m.x-.5)*.35*uv.y;
vec2 p=vec2(q.x-lean*asp,uv.y);
float haze=fbm(vec2(p.x*2.,p.y*1.5-t*.7));
float n=fbm(vec2(p.x*3.2+haze*.6,p.y*2.4-t*1.5));
float n2=fbm(vec2(p.x*7.+n*1.3,p.y*5.-t*2.6));
float tongues=.6+.55*fbm(vec2(p.x*1.6,-t*.25));
float near=exp(-md*md*9.)*.35;
float top=a*(.42+.22*h)*tongues+near*.25;
float f=1.-uv.y/max(top,.05);
f+=(n*.75+n2*.4-.62)*1.05;
f=clamp(f*(.85+.25*h),0.,1.);
f=pow(f,1.35);
vec3 col=ramp(f);
col+=vec3(.9,.25,.03)*near*.5*smoothstep(.0,.6,1.-uv.y);
float glow=exp(-uv.y*3.2)*.22*h;
col+=vec3(.6,.13,.02)*glow;
vec3 sp=vec3(0.);
for(int i=0;i<3;i++){
float fi=float(i);float s=9.+fi*7.;
vec2 g=q*s;
g.x+=sin(g.y*.35+t*(.8+fi*.3)+fi*7.)*.6;
g.y-=t*(1.6+fi*.9);
g+=normalize(q-mp+.0001)*exp(-md*7.)*1.2;
vec2 id=floor(g);vec2 fr=fract(g)-.5;float rn=hash(id+fi*31.);
if(rn>.86){
vec2 o=(vec2(hash(id+3.1),hash(id+7.7))-.5)*.7;
float d=length(fr-o);
float tw=.55+.45*sin(t*(3.+rn*9.)+rn*40.);
float life=smoothstep(.95,.1,uv.y)*smoothstep(-.05,.12,uv.y);
sp+=mix(vec3(1.,.42,.08),vec3(1.,.85,.55),rn)*smoothstep(.12,.0,d)*tw*life*(1.3-fi*.25);
}}
col+=sp*(.6+.5*h);
col=clamp(col,0.,1.);
float al=clamp(max(max(col.r,col.g),col.b),0.,1.);
gl_FragColor=vec4(col,al);
}`;

export interface FireOptions {
  /** Base heat: flame height and brightness. */
  readonly heat?: number;
  /** Flare up when the canvas first scrolls into view. */
  readonly burst?: boolean;
  /** Draw at this fraction of the CSS pixel size. */
  readonly scale?: number;
  /** Most pixels to draw per frame, so a full-bleed canvas on a big screen costs no more than a panel. */
  readonly budget?: number;
  /** Time multiplier: below 1 the flame moves slower and calmer. */
  readonly speed?: number;
}

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export const startFire = (canvas: HTMLCanvasElement, options: FireOptions = {}): boolean => {
  const gl = canvas.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, powerPreference: "low-power" });
  if (!gl) return false;
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return false;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, "p");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const u = (n: string) => gl.getUniformLocation(prog, n);
  const [uR, uT, uM, uH, uA] = [u("r"), u("t"), u("m"), u("h"), u("a")];

  // A software rasteriser (SwiftShader, llvmpipe) would draw every frame on the CPU: show one still
  // frame there instead of heating the user's laptop.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  const software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);

  const baseHeat = options.heat ?? 1;
  let scale = options.scale ?? 0.5;
  const budget = options.budget ?? Infinity;
  const speed = options.speed ?? 1;
  const still = reduced() || software;
  let heat = options.burst ? 0.2 : baseHeat;
  let amount = options.burst ? 0.35 : 1;
  let burstAt = -1;
  const pointer = { x: 0.5, y: 0.25, tx: 0.5, ty: 0.25 };
  let visible = false;
  let raf = 0;
  let last = performance.now();
  let time = still ? 14.0 : Math.random() * 50;
  // Slow GPU: after a second of slow frames drop the resolution, and if that is still slow, stop.
  let slow = 0;
  let frames = 0;
  let degraded = false;

  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 1.5);
    const fit = Math.min(1, Math.sqrt(budget / Math.max(1, canvas.clientWidth * canvas.clientHeight * (dpr * scale) ** 2)));
    const w = Math.max(1, Math.round(canvas.clientWidth * dpr * scale * fit));
    const h = Math.max(1, Math.round(canvas.clientHeight * dpr * scale * fit));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      gl.viewport(0, 0, w, h);
    }
  };

  const draw = () => {
    resize();
    gl.uniform2f(uR, canvas.width, canvas.height);
    gl.uniform1f(uT, time);
    gl.uniform2f(uM, pointer.x, pointer.y);
    gl.uniform1f(uH, heat);
    gl.uniform1f(uA, amount);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  const frame = (now: number) => {
    const raw = (now - last) / 1000;
    const dt = Math.min(0.05, raw);
    last = now;
    if (++frames > 10 && raw > 0.034) slow++;
    if (slow > 40) {
      slow = 0;
      if (degraded) {
        draw();
        raf = 0;
        return;
      }
      degraded = true;
      scale *= 0.6;
    }
    time += dt * speed;
    pointer.x += (pointer.tx - pointer.x) * Math.min(1, dt * 3);
    pointer.y += (pointer.ty - pointer.y) * Math.min(1, dt * 3);
    if (burstAt >= 0) {
      const k = (now - burstAt) / 1000;
      // Flare to 1.7x over 0.6 s, then settle to the base heat.
      heat = k < 0.6 ? 0.2 + (1.7 * baseHeat - 0.2) * (k / 0.6) : baseHeat + (0.7 * baseHeat) * Math.exp(-(k - 0.6) * 1.6);
      amount = Math.min(1, 0.35 + k * 1.3);
    }
    draw();
    raf = requestAnimationFrame(frame);
  };

  const run = () => {
    if (still) return draw();
    if (raf || !visible || document.hidden) return;
    last = performance.now();
    raf = requestAnimationFrame(frame);
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    raf = 0;
  };

  new IntersectionObserver(([entry]) => {
    visible = entry!.isIntersecting;
    if (visible && options.burst && burstAt < 0) {
      burstAt = performance.now();
      if (still) {
        heat = baseHeat;
        amount = 1;
      }
    }
    if (visible) run();
    else stop();
  }).observe(canvas);
  document.addEventListener("visibilitychange", () => (document.hidden ? stop() : run()));
  if (still) new ResizeObserver(() => draw()).observe(canvas);

  if (!still) {
    const host = canvas.parentElement ?? canvas;
    host.addEventListener("pointermove", (e) => {
      const b = canvas.getBoundingClientRect();
      pointer.tx = (e.clientX - b.left) / b.width;
      pointer.ty = 1 - (e.clientY - b.top) / b.height;
    });
    host.addEventListener("pointerleave", () => {
      pointer.tx = 0.5;
      pointer.ty = 0.25;
    });
  }
  canvas.classList.add("lit");
  return true;
};
