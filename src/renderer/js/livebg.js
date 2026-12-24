'use strict';

/*
 * Живые фоны главного окна (mainBg.mode = 'anim', mainBg.anim = id).
 *
 * Рисуются шейдером WebGL прямо в приложении, а не видеофайлом: цвет берётся из mainBg.color,
 * петля без шва, весят ноль байт. Чтобы фон можно было держать включённым весь день:
 *  - холст в пониженном разрешении (≈0,5 Мп, растягивается браузером — линии мягкие сами по себе)
 *    и не чаще 30 кадров в секунду (20, когда окно не в фокусе);
 *  - ничего не крутится, когда выбран другой фон, окно свёрнуто или скрыто, открыт полноэкранный
 *    плеер или идёт интро; при смене фона контекст WebGL отдаётся системе (loseContext), холст удаляется;
 *  - «Уменьшить движение» в системе — один неподвижный кадр.
 * Нет WebGL — тихо остаётся тёмный фон в цвете (body.anim-fallback).
 */
(function () {
  const V = window.V;
  const { ui, bus, settings } = V;
  const { h } = ui;

  const LIST = [
    ['topo', 'Рельеф', 'Светящиеся линии высот медленно перетекают, как живая карта'],
    ['night', 'Ночь', 'Месяц, мерцающие звёзды и редкие падающие'],
    ['wind', 'Ветер', 'Тонкие струи воздуха, по которым бегут порывы'],
    ['sun', 'Солнце', 'Тёплое солнце в углу и расходящиеся от него круги'],
    ['petals', 'Лепестки', 'Медленно падают лепестки и цветы, как на значке ReMusic'],
  ];
  const DEFAULT_ID = 'topo';
  const DEFAULT_COLOR = '#f0a640'; // золото: в нём задуман «Рельеф»
  const SWATCHES = ['#f0a640', '#ff7a59', '#f2a6cc', '#b48cff', '#6fb7ff', '#5fd3b0', '#e8e4dc'];
  const PIXEL_BUDGET = 520000; // пикселей холста при любом размере окна
  const FPS = 30;
  const FPS_BLUR = 20;
  const reducedMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  const validId = (id) => (LIST.some(([x]) => x === id) ? id : DEFAULT_ID);

  // ---------- Цвета ----------

  function palette(hex) {
    const C = V.color;
    const rgb = (C && C.hexToRgb(hex)) || C.hexToRgb(DEFAULT_COLOR);
    let [hue, s, l] = C.rgbToHsl(...rgb);
    const gray = s < 0.12;
    if (!gray) s = Math.max(s, 0.55);
    l = Math.min(0.7, Math.max(0.58, l));
    const toVec = (x) => C.hexToRgb(x).map((v) => v / 255);
    const hs = (dh, ds, dl) => toVec(C.hslHex(((hue + dh) % 360 + 360) % 360, Math.max(0, Math.min(1, s * ds)), Math.max(0, Math.min(0.9, l + dl))));
    // c0 — сам цвет (самые яркие места), c1 — соседний тёплый оттенок, c2 — приглушённый «пыльный» дальний.
    return gray
      ? [hs(0, 1, 0.12), hs(0, 1, 0), hs(0, 1, -0.14)]
      : [hs(6, 1, 0.07), hs(-16, 1, -0.02), hs(-56, 0.5, 0.0)];
  }

  // ---------- Шейдеры ----------

  const VERT = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

  const HEAD = `#extension GL_OES_standard_derivatives : enable
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 u_res; uniform float u_t; uniform vec3 u_c0; uniform vec3 u_c1; uniform vec3 u_c2;
vec3 mod289(vec3 x){return x-floor(x*(1./289.))*289.;}
vec2 mod289(vec2 x){return x-floor(x*(1./289.))*289.;}
vec3 perm(vec3 x){return mod289(((x*34.)+1.)*x);}
float snoise(vec2 v){
  const vec4 C=vec4(.211324865405187,.366025403784439,-.577350269189626,.024390243902439);
  vec2 i=floor(v+dot(v,C.yy)); vec2 x0=v-i+dot(i,C.xx);
  vec2 i1=(x0.x>x0.y)?vec2(1.,0.):vec2(0.,1.);
  vec4 x12=x0.xyxy+C.xxzz; x12.xy-=i1; i=mod289(i);
  vec3 p=perm(perm(i.y+vec3(0.,i1.y,1.))+i.x+vec3(0.,i1.x,1.));
  vec3 m=max(.5-vec3(dot(x0,x0),dot(x12.xy,x12.xy),dot(x12.zw,x12.zw)),0.); m=m*m; m=m*m;
  vec3 x=2.*fract(p*C.www)-1.; vec3 hh=abs(x)-.5; vec3 ox=floor(x+.5); vec3 a0=x-ox;
  m*=1.79284291400159-.85373472095314*(a0*a0+hh*hh);
  vec3 g; g.x=a0.x*x0.x+hh.x*x0.y; g.yz=a0.yz*x12.xz+hh.yz*x12.yw;
  return 130.*dot(m,g);
}
float fbm(vec2 p){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*snoise(p);p=p*2.03+vec2(17.1,9.7);a*=.5;}return s;}
float fbm3(vec2 p){return .58*snoise(p)+.28*snoise(p*2.03+vec2(17.1,9.7))+.12*snoise(p*4.1+vec2(3.3,1.7));}
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
vec2 hash2(vec2 p){float n=hash(p);return vec2(n,hash(p+n+3.1));}
vec3 pal(float s){s=clamp(s,0.,1.);return mix(mix(u_c2,u_c1,clamp(s*2.,0.,1.)),u_c0,clamp(s*2.-1.,0.,1.));}
vec3 ground(vec2 uv){return vec3(.042,.033,.035)+u_c2*.018*(1.-uv.y);}
float gw(float v){return max(length(vec2(dFdx(v),dFdy(v))),1e-4);}
float aaLine(float v,float width){float d=abs(fract(v+.5)-.5);float fw=gw(v);return 1.-smoothstep(width*.5,width*.5+1.,d/fw);}
float aaGlow(float v,float spread){float d=abs(fract(v+.5)-.5);float fw=gw(v);return exp(-d/fw/spread);}
vec3 finish(vec3 c,vec2 uv){vec2 q=uv-.5;c*=1.-.55*dot(q,q);c+=(hash(gl_FragCoord.xy+fract(u_t)*61.)-.5)/160.;return c;}
`;

  const FRAG = {
    // Рельеф: линии высот поля шума, которое медленно перетекает (домен «плывёт» во времени).
    topo: `float field(vec2 p,vec2 w,float t){return fbm3(p*.5+w*.45+vec2(0.,t*.35));}
void main(){
  vec2 uv=gl_FragCoord.xy/u_res; vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y*2.;
  float t=u_t*.025; float px=2./u_res.y;
  // Наклон поля считаем по соседним пикселям, а не dFdx: так линии ровные, без «ступенек» блоками 2×2.
  vec2 w=vec2(snoise(p*.33+vec2(t,-t*.7)),snoise(p*.33+vec2(-t*.8,t)+7.3)); // искажение плавное — одно на пиксель и соседей
  float hgt=field(p,w,t); float hx=field(p+vec2(px,0.),w,t); float hy=field(p+vec2(0.,px),w,t);
  float v=hgt*6.;
  float g=max(length(vec2(hx-hgt,hy-hgt))*6.,1e-4);
  float dpx=abs(fract(v+.5)-.5)/g;
  float m=smoothstep(-.1,.6,hgt+.25*snoise(p*.22-t*.6));
  float core=1.-smoothstep(.65,1.65,dpx), glow=exp(-dpx/5.);
  float s=clamp(m*.9+.15*sin(p.x*.5+p.y*.3+t*2.)-.05,0.,1.);
  vec3 col=ground(uv)+pal(s)*.03*m;
  col+=pal(s)*(core*(.26+1.25*m*m)+glow*(.12+.55*m*m));
  gl_FragColor=vec4(finish(col,uv),1.);
}`,
    // Ночь: месяц, три слоя звёзд с мерцанием, лёгкий туман внизу, падающая звезда раз в ~11 с.
    night: `float stars(vec2 p,float sc,float seed,float t){
  vec2 g=p*sc; vec2 id=floor(g); vec2 f=fract(g)-.5; vec2 r=hash2(id+seed);
  if(r.x<.5) return 0.;
  vec2 o=(r-.5)*.7; float d=length(f-o)*sc/u_res.y*900.;
  float tw=.55+.45*sin(t*(1.2+r.y*2.6)+r.x*40.);
  return tw*(smoothstep(2.6,0.,d)+exp(-d*.45)*.45)*(.5+.6*r.y);
}
void main(){
  vec2 uv=gl_FragCoord.xy/u_res; vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y;
  float t=u_t;
  vec3 col=vec3(.022,.022,.036)+u_c2*.035*(1.-uv.y)+u_c1*.02*uv.y;
  vec2 drift=vec2(t*.004,t*.0015);
  float st=stars(p+drift,26.,1.,t)+stars(p+drift*.6,48.,7.,t)*.7+stars(p+drift*.35,80.,13.,t)*.45;
  col+=mix(vec3(1.),u_c0,.3)*st*1.1;
  vec2 mp=vec2(.5*u_res.x/u_res.y-.62,.36); vec2 q=p-mp; float r=length(q);
  float disc=smoothstep(.062,.058,r); float cut=smoothstep(.058,.054,length(q-vec2(.026,.016)));
  float moon=disc*(1.-cut);
  col+=mix(u_c0,vec3(1.),.5)*moon;
  col+=u_c0*exp(-r*6.)*.16+u_c1*exp(-r*2.)*.06;
  float mist=fbm(vec2(p.x*1.3+t*.012,p.y*2.5-t*.004));
  col+=pal(.3+.4*uv.x)*smoothstep(.15,-.5,p.y)*(.05+.06*mist);
  float k=floor(t/11.); float s=t-k*11.;
  if(s<1.3){
    vec2 h=hash2(vec2(k,3.7)); vec2 a=vec2((h.x-.3)*u_res.x/u_res.y,.18+h.y*.3); vec2 dir=normalize(vec2(-.8,-.45));
    float prog=s/1.3; vec2 head=a+dir*prog*.7; vec2 pa=p-head; float along=dot(pa,-dir); float across=length(pa+dir*along);
    float tail=smoothstep(.18,0.,along)*step(0.,along)*smoothstep(.0035,0.,across);
    col+=mix(vec3(1.),u_c0,.4)*tail*sin(prog*3.14159)*.9;
  }
  gl_FragColor=vec4(finish(col,uv),1.);
}`,
    // Ветер: струи-линии, изогнутые шумом; вдоль каждой бегут порывы со своей скоростью.
    wind: `void main(){
  vec2 uv=gl_FragCoord.xy/u_res; vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y;
  float t=u_t;
  float bend=fbm(vec2(p.x*.9-t*.05,p.y*1.4+t*.012));
  float y=p.y+.16*bend+.03*sin(p.x*2.2-t*.25);
  float v=y*26.;
  float id=floor(v+.5); float r=hash(vec2(id,4.2));
  float gust=.5+.5*sin(p.x*(2.+2.*r)-t*(.55+.7*r)+r*60.); gust=gust*gust*gust;
  float alive=smoothstep(.25,.85,.5+.5*snoise(vec2(id*.31,t*.035)));
  float core=aaLine(v,1.), glow=aaGlow(v,3.5);
  float s=clamp(uv.x*.75+r*.25+.1*bend,0.,1.);
  vec3 col=ground(uv)+pal(s)*.03*(.5+.5*bend);
  col+=pal(s)*(core*1.1+glow*.45)*(.12+1.2*gust)*alive;
  gl_FragColor=vec4(finish(col,uv),1.);
}`,
    // Солнце: мягкое солнце в правом верхнем углу, от него медленно расходятся тонкие круги и лучи.
    sun: `void main(){
  vec2 uv=gl_FragCoord.xy/u_res; vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y;
  float t=u_t;
  vec2 sp=vec2(.5*u_res.x/u_res.y-.12,.36); vec2 q=p-sp; float r=length(q); float a=atan(q.y,q.x);
  float rw=r+.025*snoise(q*2.2+vec2(t*.04,-t*.03));
  float v=rw*9.-t*.09;
  float fade=exp(-r*1.15);
  float core=aaLine(v,1.1), glow=aaGlow(v,4.);
  float s=clamp(1.-r*.75,0.,1.);
  vec3 col=ground(uv)+pal(s)*exp(-r*1.6)*.10;
  col+=pal(s)*(core*.55+glow*.28)*fade*smoothstep(.12,.3,r);
  float rays=pow(.5+.5*sin(a*11.+t*.03+1.5*snoise(vec2(a*2.,t*.05))),10.);
  col+=u_c1*rays*exp(-r*1.4)*.07*smoothstep(.1,.35,r);
  float disc=smoothstep(.115,.105,r);
  col+=mix(u_c0,vec3(1.,.97,.9),.35)*disc*.55+u_c0*exp(-r*9.)*.25;
  gl_FragColor=vec4(finish(col,uv),1.);
}`,
    // Лепестки: три слоя глубины, ближние крупнее и чётче; часть — пятилепестковые цветы, как значок ReMusic.
    petals: `vec2 rot(vec2 v,float a){float c=cos(a),s=sin(a);return vec2(c*v.x-s*v.y,s*v.x+c*v.y);}
vec4 layer(vec2 p,float sc,float speed,float blur,float seed,float t){
  vec2 g=p*sc; g.y+=t*speed; g.x+=sin(t*.21+seed)*.6;
  vec2 id=floor(g); vec2 f=fract(g)-.5; vec2 r=hash2(id+seed);
  if(r.x<.55) return vec4(0.);
  vec2 o=(hash2(id+seed+5.)-.5)*.45+vec2(sin(t*.6+r.y*6.28)*.1,0.);
  vec2 l=rot(f-o,t*(.25+.5*r.y)*(r.x>.72?1.:-1.)+r.x*6.28);
  float d; float ed=(blur+fwidth(g.x)*1.5);
  if(r.y<.22){ float an=atan(l.y,l.x); float rr=.15*(.45+.55*abs(cos(2.5*an))); d=length(l)-rr; }
  else { vec2 e=l*vec2(1.,2.3); d=length(e)-.11+.06*smoothstep(.0,.13,l.x)*smoothstep(.03,0.,abs(l.y)); }
  float al=smoothstep(ed,-ed,d);
  float inner=smoothstep(.15,0.,length(l));
  vec3 c=pal(.35+.65*hash(id+seed+9.))*(.65+.5*inner);
  return vec4(c,al);
}
void main(){
  vec2 uv=gl_FragCoord.xy/u_res; vec2 p=(gl_FragCoord.xy-.5*u_res)/u_res.y;
  float t=u_t;
  vec3 col=ground(uv)+pal(.4)*.04*(1.-uv.y)+pal(.9)*.025*uv.y;
  vec4 a=layer(p,9.,.18,.05,1.,t); col=mix(col,a.rgb*.32,a.a*.8);
  vec4 b=layer(p,5.5,.13,.025,7.,t); col=mix(col,b.rgb*.55,b.a*.9);
  vec4 c=layer(p,3.2,.09,.012,13.,t); col=mix(col,c.rgb*.85,c.a);
  gl_FragColor=vec4(finish(col,uv),1.);
}`,
  };

  // ---------- Отрисовщик ----------

  function createRenderer(canvas) {
    const opts = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false, powerPreference: 'low-power' };
    const gl = canvas.getContext('webgl', opts);
    if (!gl) return null;
    gl.getExtension('OES_standard_derivatives');
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const progs = {};
    const compile = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
        console.warn('[livebg] shader', gl.getShaderInfoLog(s));
        gl.deleteShader(s);
        return null;
      }
      return s;
    };
    const program = (id) => {
      if (progs[id] !== undefined) return progs[id];
      const vs = compile(gl.VERTEX_SHADER, VERT);
      const fs = compile(gl.FRAGMENT_SHADER, HEAD + FRAG[id]);
      let p = null;
      if (vs && fs) {
        p = gl.createProgram();
        gl.attachShader(p, vs);
        gl.attachShader(p, fs);
        gl.bindAttribLocation(p, 0, 'a');
        gl.linkProgram(p);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
          console.warn('[livebg] link', gl.getProgramInfoLog(p));
          gl.deleteProgram(p);
          p = null;
        }
      }
      progs[id] = p && {
        p,
        res: gl.getUniformLocation(p, 'u_res'),
        t: gl.getUniformLocation(p, 'u_t'),
        c: ['u_c0', 'u_c1', 'u_c2'].map((n) => gl.getUniformLocation(p, n)),
      };
      return progs[id];
    };
    return {
      gl,
      draw(id, time, cols) {
        const pr = program(id);
        if (!pr) return false;
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.useProgram(pr.p);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
        gl.uniform2f(pr.res, canvas.width, canvas.height);
        gl.uniform1f(pr.t, time);
        cols.forEach((c, i) => gl.uniform3f(pr.c[i], c[0], c[1], c[2]));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        return true;
      },
      dispose() {
        if (gl.isContextLost()) return;
        for (const k of Object.keys(progs)) if (progs[k]) gl.deleteProgram(progs[k].p);
        gl.deleteBuffer(buf);
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      },
    };
  }

  // ---------- Живой фон в окне ----------

  const st = {
    canvas: null, r: null, id: DEFAULT_ID, color: DEFAULT_COLOR, cols: null,
    raf: 0, time: 0, last: 0, fsOpen: false, ro: null,
    frames: 0, drawMs: 0, since: 0,
  };

  // V.perf.hidden (js/perf.js) знает и про свёрнутое окно, у которого document.hidden остался false.
  const windowHidden = () => (V.perf ? V.perf.hidden : document.hidden);
  const underIntro = () => document.body.classList.contains('intro-on'); // заставка закрывает фон целиком
  const visible = () => !!st.canvas && !windowHidden() && !st.fsOpen && !underIntro();
  const animating = () => visible() && !reducedMotion.matches;

  function fitCanvas() {
    const c = st.canvas;
    if (!c) return false;
    const w = c.clientWidth || innerWidth;
    const hgt = c.clientHeight || innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const scale = Math.min(dpr, Math.sqrt(PIXEL_BUDGET / Math.max(1, w * hgt)));
    const W = Math.max(64, Math.round(w * scale));
    const H = Math.max(64, Math.round(hgt * scale));
    if (c.width === W && c.height === H) return false;
    c.width = W;
    c.height = H;
    return true;
  }

  function drawOnce() {
    if (!st.r || st.r.gl.isContextLost()) return;
    const t0 = performance.now();
    st.r.draw(st.id, st.time, st.cols);
    st.drawMs += performance.now() - t0;
    st.frames += 1;
  }

  function frame(now) {
    st.raf = 0;
    if (!animating()) return;
    st.raf = requestAnimationFrame(frame);
    const fps = document.hasFocus() ? FPS : FPS_BLUR;
    const gap = now - st.last;
    if (gap < 1000 / fps - 3) return;
    st.time += Math.min(gap, 100) / 1000;
    st.last = now;
    drawOnce();
  }

  function wake() {
    if (!st.r) return;
    if (animating()) {
      if (!st.raf) {
        st.last = performance.now();
        st.raf = requestAnimationFrame(frame);
      }
    } else {
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
      if (visible()) drawOnce(); // «уменьшить движение» — один неподвижный кадр
    }
  }

  function start(layer) {
    const c = h('canvas', { class: 'bg-anim', 'aria-hidden': 'true' });
    layer.insertBefore(c, layer.querySelector('.bg-dim'));
    st.canvas = c;
    st.r = createRenderer(c);
    document.body.classList.toggle('anim-fallback', !st.r);
    if (!st.r) return;
    c.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      if (st.raf) cancelAnimationFrame(st.raf);
      st.raf = 0;
    });
    c.addEventListener('webglcontextrestored', () => {
      if (st.canvas !== c) return;
      st.r = createRenderer(c);
      document.body.classList.toggle('anim-fallback', !st.r);
      wake();
    });
    fitCanvas();
    st.ro = new ResizeObserver(() => {
      if (fitCanvas() && !st.raf) drawOnce();
    });
    st.ro.observe(c);
    st.since = performance.now();
    st.frames = 0;
    st.drawMs = 0;
    drawOnce();
    wake();
  }

  function stop() {
    if (st.raf) cancelAnimationFrame(st.raf);
    st.raf = 0;
    if (st.ro) st.ro.disconnect();
    st.ro = null;
    if (st.r) st.r.dispose();
    st.r = null;
    if (st.canvas) {
      st.canvas.width = 1; // отдаём память холста сразу, не дожидаясь сборщика
      st.canvas.height = 1;
      st.canvas.remove();
    }
    st.canvas = null;
    document.body.classList.remove('anim-fallback');
  }

  /** Привести фон к настройке mainBg: включить, сменить рисунок или цвет, выключить. */
  function sync() {
    const cfg = settings.get('mainBg') || {};
    const layer = document.getElementById('bg-layer');
    if (cfg.mode !== 'anim' || !layer) return stop();
    const id = validId(cfg.anim);
    const color = ui.safeColor(cfg.color) || DEFAULT_COLOR;
    if (id !== st.id) st.time = Math.random() * 600; // каждый рисунок с нового места, не с нуля
    st.id = id;
    if (color !== st.color || !st.cols) st.cols = palette(color);
    st.color = color;
    document.body.dataset.anim = id;
    if (!st.canvas) start(layer);
    else if (!st.raf) drawOnce();
    wake();
  }

  function stats() {
    const secs = Math.max(0.001, (performance.now() - st.since) / 1000);
    return {
      on: !!st.canvas,
      gl: !!st.r,
      running: !!st.raf,
      id: st.id,
      width: st.canvas ? st.canvas.width : 0,
      height: st.canvas ? st.canvas.height : 0,
      frames: st.frames,
      fps: st.frames / secs,
      drawMsAvg: st.frames ? st.drawMs / st.frames : 0,
    };
  }
  function resetStats() {
    st.since = performance.now();
    st.frames = 0;
    st.drawMs = 0;
  }

  // ---------- Превью для настроек ----------

  const previewCache = new Map();
  /** Неподвижные картинки всех фонов в цвете color: один временный контекст, сразу отдаётся. */
  function previews(color, w = 176, hgt = 104) {
    const key = `${color}|${w}x${hgt}`;
    if (previewCache.has(key)) return previewCache.get(key);
    const out = {};
    const c = document.createElement('canvas');
    c.width = w * 2;
    c.height = hgt * 2;
    const r = createRenderer(c);
    if (r) {
      const cols = palette(color);
      for (const [id] of LIST) {
        if (r.draw(id, 137, cols)) out[id] = c.toDataURL('image/jpeg', 0.86);
      }
      r.dispose();
    }
    c.width = 1;
    c.height = 1;
    if (previewCache.size > 8) previewCache.clear();
    previewCache.set(key, out);
    return out;
  }

  /** Строки настроек «Фон окна → Живой»: выбор рисунка и цвет. helpers — row и colorControl из settings.js. */
  function settingsRows({ row, colorControl }) {
    const cfg = () => settings.get('mainBg') || {};
    const put = (p) => settings.patch('mainBg', p);
    const tiles = h('div', { class: 'lbg-tiles', role: 'radiogroup', 'aria-label': 'Живой фон' });
    const paint = () => {
      const c = cfg();
      const id = validId(c.anim);
      const pics = previews(ui.safeColor(c.color) || DEFAULT_COLOR);
      tiles.querySelectorAll('.lbg-tile').forEach((b) => {
        const on = b.dataset.anim === id;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
        const img = b.querySelector('img');
        if (pics[b.dataset.anim] && img.src !== pics[b.dataset.anim]) img.src = pics[b.dataset.anim];
      });
    };
    for (const [id, label, hint] of LIST) {
      tiles.append(h('button', {
        type: 'button', class: 'lbg-tile', role: 'radio', title: hint, dataset: { anim: id },
        onclick: () => { put({ anim: id }); paint(); },
      }, h('img', { alt: '', draggable: 'false' }), h('span', null, label)));
    }
    const repaint = ui.debounce(() => {
      if (!tiles.isConnected) return off();
      paint();
    }, 250);
    const off = bus.on('settings', ({ key }) => { if (key === 'mainBg') repaint(); });
    paint();
    return [
      row('Рисунок', 'Рисуется прямо в приложении и останавливается, когда окно свёрнуто', tiles, { sub: true, wide: true }),
      row('Цвет', 'Линии и свет фона', colorControl(cfg().color, (v) => put({ color: v }), SWATCHES, DEFAULT_COLOR), { sub: true, wide: true }),
    ];
  }

  /** Что записать в mainBg при выборе «Живой»: тёмный цвет от сплошного фона превращаем в золото. */
  function modePatch(cfg = {}) {
    const p = { mode: 'anim' };
    if (!cfg.anim) {
      p.anim = DEFAULT_ID;
      p.dim = 10; // первый раз: фон и так тёмный, сильное затемнение гасит линии
    }
    const c = ui.safeColor(cfg.color);
    if (!c || V.color.luminance(c) < 0.06) p.color = DEFAULT_COLOR;
    return p;
  }

  document.addEventListener('visibilitychange', wake);
  bus.on('perf:visibility', wake);
  for (const ev of ['intro:start', 'intro:reveal', 'intro:end']) bus.on(ev, wake);
  window.addEventListener('focus', wake);
  if (reducedMotion.addEventListener) reducedMotion.addEventListener('change', wake);
  bus.on('fullscreen', (open) => {
    st.fsOpen = !!open;
    wake();
  });
  bus.on('settings', ({ key }) => { if (key === 'mainBg') sync(); });

  V.livebg = { LIST, DEFAULT_ID, DEFAULT_COLOR, sync, stats, resetStats, previews, settingsRows, modePatch, palette };
  sync();
})();
