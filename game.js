'use strict';

/* ================================================================
 * HELI. — minimal one-button helicopter game
 *
 * All world coordinates are in "units" where 1 unit = viewport
 * height. Rendering multiplies by the current canvas height, so
 * the game plays identically on any screen size.
 * ================================================================ */

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

const ui = {
  hud: document.getElementById('hud'),
  dist: document.getElementById('dist'),
  bestHud: document.getElementById('best-hud'),
  start: document.getElementById('start'),
  over: document.getElementById('over'),
  score: document.getElementById('score'),
  bestStart: document.getElementById('best-start'),
  bestOver: document.getElementById('best-over'),
};

const COLOR = {
  ink: '#1B1B20',
  accent: '#FF4F30',
  paperTop: '#F8F4EC',
  paperBottom: '#EFE7D6',
  haze1: 'rgba(27, 27, 32, 0.08)',
  haze2: 'rgba(27, 27, 32, 0.16)',
};

/* ---------------- physics / tuning (units, units/s) ------------- */

const GRAVITY = 2.35;
const LIFT = -4.9;        // applied while holding (replaces gravity)
const VY_MAX = 1.05;
const SPEED_START = 0.52;
const SPEED_MAX = 1.05;
const RAMP_DIST = 240;    // distance over which difficulty maxes out
const HELI_R = 0.032;     // collision radius
const STEP = 0.055;       // terrain sample spacing
const METERS = 7;         // score meters per unit

/* ---------------------------- state ----------------------------- */

let W = 0, H = 0, ASPECT = 1, DPR = 1;
let state = 'ready';       // ready | playing | dead
let holding = false;
let dist = 0;
let speed = SPEED_START;
let heliY = 0.45, heliVY = 0;
let deadAt = 0;
let shake = 0;
let rotorPhase = 0;
let best = Number(localStorage.getItem('heli.best') || 0);

let terrain = [];          // { x, c, f } — ceiling / floor in units
let blocks = [];           // { x, y, w, h } world rects
let particles = [];
let trail = [];
let gen = null;

const HELI_SCREEN_X = () => Math.min(ASPECT * 0.3, 0.85);

/* --------------------------- resize ----------------------------- */

function resize() {
  DPR = Math.min(window.devicePixelRatio || 1, 2);
  W = window.innerWidth;
  H = window.innerHeight;
  ASPECT = W / H;
  canvas.width = Math.round(W * DPR);
  canvas.height = Math.round(H * DPR);
  ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
}
window.addEventListener('resize', resize);
resize();

/* ---------------------- terrain generation ---------------------- */

const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;

const ZONES = ['rolling', 'cave', 'canyon', 'waves', 'blocks'];

function difficulty() {
  return clamp(dist / RAMP_DIST, 0, 1);
}

function newGen() {
  gen = {
    x: -ASPECT - 0.5, // start generating off-screen left
    c: 0.06, f: 0.94,          // current ceiling / floor
    cT: 0.06, fT: 0.94,        // targets eased toward
    zone: 'intro',
    zoneLeft: Math.ceil(7 / STEP),
    sinceTarget: 0,
    targetEvery: 8,
    phase: rand(0, Math.PI * 2),
    freq: 1,
    lastZone: '',
    nextBlockAt: Infinity,
    spike: 0,
  };
}

function pickZone() {
  let z;
  do {
    z = ZONES[(Math.random() * ZONES.length) | 0];
  } while (z === gen.lastZone || (gen.zone === 'intro' && z === 'blocks'));
  gen.lastZone = gen.zone === 'intro' ? '' : gen.zone;
  gen.zone = z;
  gen.zoneLeft = Math.ceil(rand(9, 16) / STEP);
  gen.sinceTarget = 999;
  gen.spike = 0;
  gen.nextBlockAt = z === 'blocks' ? gen.x + rand(1.5, 2.5) : Infinity;
  if (z === 'waves') {
    gen.phase = rand(0, Math.PI * 2);
    gen.freq = rand(2.2, 3.4);
  }
}

function zoneGap(d) {
  const base = lerp(0.52, 0.34, d);
  switch (gen.zone) {
    case 'intro': return 0.7;
    case 'cave': return base * 0.82;
    case 'canyon': return base * 1.25;
    case 'blocks': return base * 1.3;
    default: return base;
  }
}

function retarget(d, gap) {
  const jag = lerp(0.05, 0.16, d); // vertical wildness
  switch (gen.zone) {
    case 'intro':
      gen.cT = 0.06;
      gen.fT = 0.94;
      gen.targetEvery = 10;
      break;
    case 'rolling': {
      const mid = rand(0.28, 0.72);
      gen.cT = mid - gap / 2 + rand(-jag, jag) * 0.4;
      gen.fT = mid + gap / 2 + rand(-jag, jag) * 0.4;
      gen.targetEvery = Math.round(rand(7, 12));
      break;
    }
    case 'cave': {
      const mid = rand(0.25, 0.75);
      gen.cT = mid - gap / 2;
      gen.fT = mid + gap / 2;
      gen.targetEvery = Math.round(rand(4, 8));
      break;
    }
    case 'canyon': {
      gen.cT = rand(-0.08, 0.07);
      if (gen.spike > 0) {
        gen.spike--;
        gen.fT = rand(0.38, 0.52);       // spire rising from the floor
        gen.targetEvery = 3;
      } else {
        gen.fT = rand(0.6, 0.92);
        gen.targetEvery = Math.round(rand(4, 7));
        if (Math.random() < lerp(0.25, 0.5, d)) gen.spike = 2;
      }
      break;
    }
    case 'waves':
      gen.targetEvery = 2;               // handled analytically below
      break;
    case 'blocks': {
      const mid = rand(0.35, 0.65);
      gen.cT = mid - gap / 2;
      gen.fT = mid + gap / 2;
      gen.targetEvery = Math.round(rand(8, 12));
      break;
    }
  }
}

function nextSample() {
  const d = difficulty();
  if (gen.zoneLeft-- <= 0) pickZone();
  const gap = zoneGap(d);

  if (gen.sinceTarget++ >= gen.targetEvery) {
    gen.sinceTarget = 0;
    retarget(d, gap);
  }

  if (gen.zone === 'waves') {
    const mid = 0.5 + 0.26 * Math.sin(gen.x * gen.freq + gen.phase);
    gen.cT = mid - gap / 2;
    gen.fT = mid + gap / 2;
  }

  const ease = gen.zone === 'canyon' ? 0.22 : 0.13;
  const jit = lerp(0.002, 0.012, d);
  gen.c += (gen.cT - gen.c) * ease + rand(-jit, jit);
  gen.f += (gen.fT - gen.f) * ease + rand(-jit, jit);

  // hard guarantees: never impossible, never off the page
  gen.f = clamp(gen.f, 0.2, 0.97);
  gen.c = clamp(gen.c, -0.12, gen.f);
  const minGap = Math.max(zoneGap(1) * 0.9, HELI_R * 6);
  if (gen.f - gen.c < minGap) {
    const mid = (gen.f + gen.c) / 2;
    gen.c = mid - minGap / 2;
    gen.f = mid + minGap / 2;
  }

  // floating blocks inside the tunnel
  if (gen.x >= gen.nextBlockAt) {
    gen.nextBlockAt = gen.x + lerp(rand(2.6, 3.6), rand(1.6, 2.4), d);
    const g = gen.f - gen.c;
    const h = g * rand(0.32, 0.48);
    const w = rand(0.09, 0.16);
    const attach = Math.random();
    let y;
    if (attach < 0.4) y = gen.c - 0.02;                 // hangs from ceiling
    else if (attach < 0.8) y = gen.f - h + 0.02;        // stands on floor
    else y = gen.c + (g - h) * rand(0.3, 0.7);          // floats mid-gap
    blocks.push({ x: gen.x + 0.5, y, w, h });
  }

  gen.x += STEP;
  terrain.push({ x: gen.x, c: gen.c, f: gen.f });
}

function ensureTerrain(untilX) {
  while (gen.x < untilX) nextSample();
  const cut = dist - HELI_SCREEN_X() - 1;
  while (terrain.length > 2 && terrain[1].x < cut) terrain.shift();
  while (blocks.length && blocks[0].x + blocks[0].w < cut) blocks.shift();
}

function terrainAt(x) {
  const first = terrain[0];
  const i = clamp(Math.floor((x - first.x) / STEP), 0, terrain.length - 2);
  const a = terrain[i], b = terrain[i + 1];
  const t = clamp((x - a.x) / (b.x - a.x || 1), 0, 1);
  return { c: lerp(a.c, b.c, t), f: lerp(a.f, b.f, t) };
}

/* --------------------------- game flow -------------------------- */

function reset() {
  dist = 0;
  speed = SPEED_START;
  heliY = 0.45;
  heliVY = 0;
  shake = 0;
  terrain = [];
  blocks = [];
  particles = [];
  trail = [];
  newGen();
  ensureTerrain(ASPECT + 2);
}

function startGame() {
  reset();
  state = 'playing';
  ui.start.classList.add('hidden');
  ui.over.classList.add('hidden');
  ui.hud.classList.add('on');
  ui.bestHud.textContent = best > 0 ? `BEST ${best} m` : '';
}

function die() {
  state = 'dead';
  deadAt = performance.now();
  shake = 1;
  spawnExplosion();
  const score = Math.floor(dist * METERS);
  const isRecord = score > best;
  if (isRecord) {
    best = score;
    localStorage.setItem('heli.best', String(best));
  }
  ui.score.textContent = `${score} m`;
  ui.bestOver.textContent = isRecord ? 'NEW RECORD' : `BEST ${best} m`;
  ui.bestOver.classList.toggle('record', isRecord);
  ui.hud.classList.remove('on');
  setTimeout(() => { if (state === 'dead') ui.over.classList.remove('hidden'); }, 550);
}

function showStart() {
  ui.bestStart.textContent = best > 0 ? `BEST ${best} m` : '';
  ui.start.classList.remove('hidden');
}

/* ---------------------------- input ----------------------------- */

function press() {
  holding = true;
  if (state === 'ready') startGame();
  else if (state === 'dead' && performance.now() - deadAt > 600) startGame();
}
function release() { holding = false; }

window.addEventListener('pointerdown', (e) => { e.preventDefault(); press(); });
window.addEventListener('pointerup', release);
window.addEventListener('pointercancel', release);
window.addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat) { e.preventDefault(); press(); }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') release();
});
window.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('visibilitychange', () => { if (document.hidden) holding = false; });

/* -------------------------- particles --------------------------- */

function spawnExplosion() {
  const hx = HELI_SCREEN_X(), hy = heliY;
  for (let i = 0; i < 26; i++) {
    const a = rand(0, Math.PI * 2), v = rand(0.2, 1.1);
    particles.push({
      x: hx, y: hy,
      vx: Math.cos(a) * v - 0.15,
      vy: Math.sin(a) * v - 0.3,
      r: rand(0.004, 0.013),
      life: rand(0.5, 1.1),
      t: 0,
      color: Math.random() < 0.45 ? COLOR.accent : COLOR.ink,
    });
  }
}

function updateParticles(dt) {
  for (const p of particles) {
    p.t += dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vy += 1.6 * dt;
  }
  particles = particles.filter((p) => p.t < p.life);
}

/* --------------------------- update ----------------------------- */

function update(dt) {
  rotorPhase += dt * (state === 'dead' ? 4 : 26);

  if (state === 'playing') {
    const d = difficulty();
    speed = lerp(SPEED_START, SPEED_MAX, d);
    dist += speed * dt;

    heliVY += (holding ? LIFT : GRAVITY) * dt;
    heliVY = clamp(heliVY, -VY_MAX, VY_MAX);
    heliY += heliVY * dt;

    ensureTerrain(dist + ASPECT + 1);

    trail.push({ x: dist, y: heliY, t: 0 });
    if (trail.length > 40) trail.shift();

    // collision — terrain sampled at nose / center / tail
    const hx = dist;
    for (const off of [-HELI_R * 0.8, 0, HELI_R * 0.8]) {
      const s = terrainAt(hx + off);
      if (heliY - HELI_R * 0.6 < s.c || heliY + HELI_R * 0.8 > s.f) { die(); break; }
    }
    if (state === 'playing') {
      for (const b of blocks) {
        if (hx + HELI_R > b.x && hx - HELI_R < b.x + b.w &&
            heliY + HELI_R * 0.7 > b.y && heliY - HELI_R * 0.7 < b.y + b.h) {
          die();
          break;
        }
      }
    }

    ui.dist.textContent = `${Math.floor(dist * METERS)} m`;
  }

  for (const s of trail) s.t += dt;
  updateParticles(dt);
  shake = Math.max(0, shake - dt * 2.2);
}

/* ---------------------------- render ---------------------------- */

function drawBackdrop() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, COLOR.paperTop);
  g.addColorStop(1, COLOR.paperBottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  // distant parallax ridges
  for (const [para, alpha, base, amp] of [[0.25, COLOR.haze1, 0.68, 0.1], [0.45, COLOR.haze2, 0.8, 0.13]]) {
    const off = dist * para;
    ctx.fillStyle = alpha;
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let px = 0; px <= W + 20; px += 16) {
      const u = px / H + off;
      const y = (base + amp * (Math.sin(u * 1.7) * 0.6 + Math.sin(u * 3.1 + 2) * 0.4)) * H;
      ctx.lineTo(px, y);
    }
    ctx.lineTo(W + 20, H);
    ctx.closePath();
    ctx.fill();
  }
}

function drawTerrain() {
  const left = dist - HELI_SCREEN_X();
  const toX = (wx) => (wx - left) * H;

  ctx.fillStyle = COLOR.ink;

  // ceiling
  ctx.beginPath();
  ctx.moveTo(-4, -4);
  for (const p of terrain) ctx.lineTo(toX(p.x), p.c * H);
  ctx.lineTo(toX(terrain[terrain.length - 1].x) + 4, -4);
  ctx.closePath();
  ctx.fill();

  // floor
  ctx.beginPath();
  ctx.moveTo(-4, H + 4);
  for (const p of terrain) ctx.lineTo(toX(p.x), p.f * H);
  ctx.lineTo(toX(terrain[terrain.length - 1].x) + 4, H + 4);
  ctx.closePath();
  ctx.fill();

  // blocks
  for (const b of blocks) {
    const x = toX(b.x);
    if (x > W + 40 || x + b.w * H < -40) continue;
    ctx.fillRect(x, b.y * H, b.w * H, b.h * H);
  }
}

function drawTrail() {
  const left = dist - HELI_SCREEN_X();
  ctx.fillStyle = COLOR.accent;
  for (const s of trail) {
    const a = clamp(1 - s.t / 0.9, 0, 1) * 0.28;
    if (a <= 0) continue;
    ctx.globalAlpha = a;
    const r = H * 0.004 * (1 - s.t / 1.2);
    ctx.beginPath();
    ctx.arc((s.x - left) * H - H * 0.045, s.y * H + H * 0.01, Math.max(r, 0.4), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawHeli() {
  if (state === 'dead') return;
  let x, y, tilt;
  if (state === 'ready') {
    // hover above the title, clear of the overlay text in any orientation
    x = W * 0.5;
    y = H * 0.24 + Math.sin(rotorPhase * 0.09) * H * 0.012;
    tilt = 0;
  } else {
    x = HELI_SCREEN_X() * H;
    y = heliY * H;
    tilt = clamp(heliVY * 0.4, -0.35, 0.42) + 0.08;
  }
  const s = H * 0.075; // body scale

  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);

  ctx.strokeStyle = COLOR.accent;
  ctx.fillStyle = COLOR.accent;
  ctx.lineCap = 'round';

  // tail boom + fin
  ctx.lineWidth = s * 0.13;
  ctx.beginPath();
  ctx.moveTo(-s * 0.25, -s * 0.02);
  ctx.lineTo(-s * 0.85, -s * 0.1);
  ctx.stroke();
  ctx.lineWidth = s * 0.11;
  ctx.beginPath();
  ctx.moveTo(-s * 0.85, -s * 0.1);
  ctx.lineTo(-s * 0.85, -s * 0.34);
  ctx.stroke();

  // body capsule
  ctx.beginPath();
  ctx.ellipse(0, 0, s * 0.42, s * 0.3, 0, 0, Math.PI * 2);
  ctx.fill();

  // cockpit window (paper cutout)
  ctx.fillStyle = COLOR.paperTop;
  ctx.beginPath();
  ctx.ellipse(s * 0.18, -s * 0.05, s * 0.13, s * 0.1, 0, 0, Math.PI * 2);
  ctx.fill();

  // skids
  ctx.strokeStyle = COLOR.accent;
  ctx.lineWidth = s * 0.09;
  ctx.beginPath();
  ctx.moveTo(-s * 0.16, s * 0.3); ctx.lineTo(-s * 0.2, s * 0.46);
  ctx.moveTo(s * 0.16, s * 0.3); ctx.lineTo(s * 0.2, s * 0.46);
  ctx.moveTo(-s * 0.36, s * 0.46); ctx.lineTo(s * 0.38, s * 0.46);
  ctx.stroke();

  // mast + rotor (x-scale oscillates to fake spin)
  ctx.lineWidth = s * 0.1;
  ctx.beginPath();
  ctx.moveTo(0, -s * 0.28); ctx.lineTo(0, -s * 0.44);
  ctx.stroke();
  const spin = Math.abs(Math.sin(rotorPhase));
  ctx.lineWidth = s * 0.09;
  ctx.beginPath();
  ctx.moveTo(-s * (0.25 + 0.55 * spin), -s * 0.46);
  ctx.lineTo(s * (0.25 + 0.55 * spin), -s * 0.46);
  ctx.stroke();

  ctx.restore();
}

function drawParticles() {
  for (const p of particles) {
    const a = clamp(1 - p.t / p.life, 0, 1);
    ctx.globalAlpha = a;
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x * H, p.y * H, p.r * H, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function render() {
  ctx.save();
  if (shake > 0) {
    const m = shake * shake * H * 0.02;
    ctx.translate(rand(-m, m), rand(-m, m));
  }
  drawBackdrop();
  drawTerrain();
  drawTrail();
  drawHeli();
  drawParticles();
  ctx.restore();
}

/* ----------------------------- loop ----------------------------- */

let lastT = performance.now();
function frame(now) {
  const dt = Math.min((now - lastT) / 1000, 0.033);
  lastT = now;
  update(dt);
  render();
  requestAnimationFrame(frame);
}

reset();
showStart();
requestAnimationFrame(frame);

// tiny introspection hook for automated testing
window.__heliDebug = () => ({
  state, dist, y: heliY, vy: heliVY, zone: gen.zone,
  ...terrainAt(dist + HELI_R * 4),
  blocks: blocks.filter((b) => b.x + b.w > dist - 0.1 && b.x < dist + 0.9),
});
