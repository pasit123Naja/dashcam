'use strict';
const $ = id => document.getElementById(id);
const CASES = {smoke:'รถควันดำ', plate:'ป้ายทะเบียนชำรุด/ซีดจาง/ไม่ติดป้าย', cargo:'รถบรรทุกไม่คลุมผ้า/ของล้นหรือไม่รัดกุม', light:'ไฟท้าย/ไฟเบรกผิดปกติ', overhang:'ของยื่นท้ายไม่ติดธงแดง (ทดลอง)', lock:'รถบรรทุกไม่ล็อกตู้คอนเทนเนอร์', sidewalk:'ขับขี่หรือจอดรถบนทางเท้า', redcurb:'จอดรถริมขอบทางขาวแดง (ทดลอง)', impact:'แรงกระแทก', keep:'เก็บคลิปเอง'};
const AGENCY = k => k === 'sidewalk' ? 'เทศกิจ กทม. หรือเทศบาล' : k === 'overhang' ? 'ยังไม่ยืนยัน (ถาม 1584)' : k === 'redcurb' ? 'ยังไม่ยืนยัน (ถามตำรวจจราจร 1197)' : ['impact','keep'].includes(k) ? '' : 'กรมการขนส่งทางบก 1584';
const VEH = new Set([2,3,5,7]);
const PRE = 8000, POST = 5000, SEG = 10000, MIN_PLATE = 100, NEAR = .15, NEAR_BIKE = .08, FADED = 25, FRAME_GAP = 600, REST = .4, PARK_MS = 5*60000;
const DEF = {url:'', key:'', place:'', zoom:'1', res:'2160', auto:true, clip:true, charge:true, loop:true, gb:'20', shock:true, cand:true, aiOn:false, days:'3', shots:true, pdpa:false};
let cfg = {...DEF};
try { cfg = {...DEF, ...JSON.parse(localStorage.cfg || '{}')}; } catch {}

const v = $('v'), o = $('o');
const ms = {draw: 0, det: 0, all: 0};
let running = false, stream = null, vehicle, plateModel, roadModel, roadAt = 0, judged = 0, judgeHit = 0, engine = '', tracks = [], nextId = 1, picked = null,
    pending = [], done = {}, pos = null, fps = 0, lock = null, battery = null, lastTouch = Date.now(), waiting = 0, sendErr = '';

const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
// ไม่ใช้ willReadFrequently: ภาพ 4K อยู่บน GPU ไม่ต้องดึงทั้งภาพมา CPU ทุกเฟรม (log 29 ธ.ค. ขั้นนี้ใช้ 300–540 ms ต่อเฟรม)
const g2 = c => c.getContext('2d');
const pad = (n, k = 2) => String(n).padStart(k, '0');
const thTime = t => { const d = new Date(t); return `${pad(d.getDate())}/${pad(d.getMonth()+1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const idTime = t => { const d = new Date(t); return `${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`; };
function toast(s) { const e = document.createElement('span'); e.textContent = s; $('toast').replaceChildren(e); clearTimeout(toast.t); toast.t = setTimeout(() => $('toast').replaceChildren(), 3500); }

// ---------- Log ข้อผิดพลาด: เก็บในมือถือ 1000 รายการล่าสุด (ไม่มีเน็ตหลายวันก็ไม่หาย) แล้วส่งขึ้นแท็บ "Error Log" ในชีต (ข้อความเทคนิคเท่านั้น ไม่มีภาพ ทะเบียน หรือพิกัด) ----------
let errLog = []; try { errLog = JSON.parse(localStorage.errlog || '[]'); } catch {}
function logErr(where, e) {
  let msg = String(e && (e.stack || e.message) || e).replace(/\s+/g, ' ').slice(0, 400);
  if (cfg.key) msg = msg.split(cfg.key).join('***'); msg = msg.replace(/macros\/s\/[\w-]+/g, 'macros/s/***');
  const last = errLog[errLog.length-1];
  if (last && last.where === where && last.msg === msg && Date.now() - last.t < 600000) { last.n++; last.t = Date.now(); last.sent = false; }
  else errLog.push({t:Date.now(), at:thTime(Date.now()), where, msg, n:1, sent:false});
  errLog = errLog.slice(-1000); try { localStorage.errlog = JSON.stringify(errLog); } catch {}
}
addEventListener('error', e => logErr('window', e.error || e.message));
addEventListener('unhandledrejection', e => logErr('promise', e.reason));
async function sendLog() {
  const todo = errLog.filter(x => !x.sent).slice(0, 50); if (!todo.length || !cfg.url || !cfg.key) return;
  await post({log:todo.map(({at, where, msg, n}) => ({at, where, msg, n}))}); todo.forEach(x => x.sent = true); localStorage.errlog = JSON.stringify(errLog);
}

// ---------- วัดแบตและความร้อน ----------
// เว็บอ่านอุณหภูมิเครื่องไม่ได้ จึงวัดทางอ้อม: งานขนาดเท่าเดิมแต่ใช้เวลานานขึ้น (min) = เครื่องลดความเร็วลง ซึ่งมักเกิดจากความร้อน
let heat = null, pressure = '';
const heatNew = () => ({t:Date.now(), batt:battery?.level, plug:!!battery?.charging, mixed:false, on:0, busy:0, dim:0, m:{}});
const heatAdd = (k, d) => { if (!heat) return; const q = heat.m[k] ||= [0, 0, 1e9]; q[0]++; q[1] += d; q[2] = Math.min(q[2], d); };
function heatLoop(busy, all) { if (!heat) return; heat.on += all; heat.busy += busy; if ($('dim').style.display === 'flex') heat.dim += all; if (!!battery?.charging !== heat.plug) heat.mixed = true; }
function heatLog() {                         // ชนิดงาน: [ครั้ง, เฉลี่ย ms, เร็วสุด ms, % ของเวลาทั้งหมด]
  const h = heat; heat = heatNew(); if (!h || h.on < 1000) return;
  const mins = (Date.now() - h.t)/60000, pct = x => Math.round(100*x/h.on), m = {};
  for (const [k, q] of Object.entries(h.m)) m[k] = [q[0], Math.round(q[1]/q[0]), Math.round(q[2]), pct(q[1])];
  const b = h.batt != null && battery ? [Math.round(h.batt*100), Math.round(battery.level*100)] : null;
  logErr('แบต/ความร้อน', JSON.stringify({min:+mins.toFixed(1), batt:b, perHour:b && mins >= 5 ? Math.round((b[1]-b[0])*60/mins) : null, plug:h.mixed ? 'สลับ' : h.plug, busy:pct(h.busy), dim:pct(h.dim), slow, ai:m, pressure, up:startedAt ? Math.round((Date.now() - startedAt)/60000) : null}));
}
let startedAt = 0;
// แบตหมดไปกับช่วงไหน: สะสมทั้งวันแยกตามสถานะ นับเฉพาะตอนไม่ชาร์จ (แบตอ่านได้ทีละ 1% จึงต้องสะสม) เก็บในเครื่อง ปิดแอปแล้วไม่หาย
let power = null, powerAt = 0, powerLvl = null, powerPlug = false, powerLogAt = Date.now();
const powerMode = now => parked ? 'พัก' : !running ? 'ปิดกล้อง' : !pos || now - pos.t > 60000 ? 'กล้องเปิดไม่มีGPS' : stillFor(now) > 120000 ? 'จอดกล้องเปิด' : 'ขับ';
function powerTick(now = Date.now()) {
  if (!battery) return; const day = idTime(now).slice(0, 8), lvl = Math.round(battery.level*100), plug = !!battery.charging, dt = now - powerAt;
  if (!power) try { power = JSON.parse(localStorage.power || 'null'); } catch {}
  if (power?.day !== day) power = {day, use:{}};
  if (powerAt && dt > 0) {                   // เกิน 90 วินาทีแปลว่าเว็บถูกพัก ไม่รู้ว่าระหว่างนั้นเครื่องทำอะไร
    const k = powerPlug || plug ? 'ชาร์จ' : dt > 90000 ? 'แอปถูกพัก' : powerMode(now), q = power.use[k] ||= [0, 0]; q[0] += dt/60000; q[1] += lvl - powerLvl;
  }
  powerAt = now; powerLvl = lvl; powerPlug = plug; try { localStorage.power = JSON.stringify(power); } catch {}
}
function powerLog() {                        // สถานะ: [นาที, แบตเปลี่ยนกี่ %, % ต่อชั่วโมง (null ถ้าสั้นกว่า 10 นาที)]
  powerTick(); powerLogAt = Date.now(); if (!power) return; const use = {};
  for (const [k, [m, d]] of Object.entries(power.use)) use[k] = [Math.round(m), d, m >= 10 ? Math.round(d*60/m) : null];
  logErr('พลังงานวันนี้', JSON.stringify({batt:battPct(), use}));
}
setInterval(() => { powerTick(); if (!running && Date.now() - powerLogAt > 1800000) powerLog(); }, 10000);
// งานที่กินไฟนอกจาก AI และผลการหาป้าย รอบละ 10 นาที
const actNew = () => ({t:Date.now(), v:v.getVideoPlaybackQuality?.() || null, loops:0, recMB:0, upMB:0, posts:0, postErr:0, clipSec:0, gps:0, moving:0});
const seeNew = () => ({look:0, side:0, tiny:0, found:0, px:[0, 0, 0, 0], faded:0, trig:{}});
let act = actNew(), see = seeNew();
function actLog() {
  const a = act, s = see, q = v.getVideoPlaybackQuality?.(), sec = (Date.now() - a.t)/1000, n = q && a.v ? q.totalVideoFrames - a.v.totalVideoFrames : -1, r = x => +x.toFixed(1); act = actNew(); see = seeNew();
  let light = null; if (frame) try { const c = canvas(16, 9), x = g2(c); x.drawImage(frame, 0, 0, 16, 9); const d = x.getImageData(0, 0, 16, 9).data; light = 0; for (let i = 0; i < d.length; i += 4) light += (d[i] + d[i+1] + d[i+2])/3; light = Math.round(light/(d.length/4)); } catch {}
  logErr('งานอื่น', JSON.stringify({min:r(sec/60), aiFrames:a.loops, camFps:n >= 0 ? r(n/sec) : null, drop:n >= 0 ? q.droppedVideoFrames - a.v.droppedVideoFrames : null, recMB:r(a.recMB), upMB:r(a.upMB), posts:a.posts, postErr:a.postErr, clipSec:r(a.clipSec), gps:a.gps, movePct:a.gps ? Math.round(100*a.moving/a.gps) : null, light, memMB:performance.memory ? Math.round(performance.memory.usedJSHeapSize/1e6) : null, net:navigator.connection?.type || ''}));
  logErr('หาป้าย', JSON.stringify(s));       // px: ป้ายกว้าง <60, 60-99, 100-159, 160+ จุด / side เห็นด้านข้าง / tiny รถเล็กไป / trig เริ่มเก็บแต่ละเรื่องกี่ครั้ง
}
try { if (window.PressureObserver) new PressureObserver(r => pressure = r[r.length-1].state).observe('cpu', {sampleInterval:10000})?.catch?.(() => {}); } catch {}

// ---------- AI ----------
// ONNX บนเว็บรันได้ทีละงาน ถ้าสั่งซ้อนกันจะเกิด "Session mismatch" จึงต่อคิวทุกโมเดล
let inferQ = Promise.resolve();
const mdl = k => k === 'det' ? vehicle : k === 'plate' ? plateModel : roadModel, setMdl = (k, v) => k === 'det' ? vehicle = v : k === 'plate' ? plateModel = v : roadModel = v;
const MODEL = {det:['vehicle.onnx', 640], plate:['plate.onnx', 384], road:['road.onnx', 640]}, onGpu = {}, shadow = {};
const make = (k, ep) => ort.InferenceSession.create(MODEL[k][0], {executionProviders:[ep]}), runOn = async (s, t) => (await s.run({[s.inputNames[0]]: t}))[s.outputNames[0]];
const setEngine = () => { const c = Object.keys(MODEL).filter(k => !onGpu[k]); engine = !c.length ? 'GPU' : c.length === 3 ? 'CPU' : 'GPU, CPU:' + c.join('+'); };
async function toCpu(k, why) { logErr('GPU ' + k, 'กลับไปใช้ CPU: ' + why); const old = mdl(k), c = shadow[k]?.s || await make(k, 'wasm'); delete shadow[k]; setMdl(k, c); onGpu[k] = false; setEngine(); old.release?.().catch(() => {}); }
const infer = (s, t) => { const k = s === vehicle ? 'det' : s === plateModel ? 'plate' : 'road', r = inferQ.then(async () => {
  const t0 = performance.now(); let o;
  try { o = await runOn(mdl(k), t); } catch (e) { if (!onGpu[k]) throw e; await toCpu(k, e.message); return runOn(mdl(k), t); }      // GPU ล่มกลางทาง ใช้ CPU ต่อ ไม่ต้องหยุด
  const d = performance.now() - t0; heatAdd(k, d); if (k === 'det') pace(d);
  return shadow[k] ? await compare(k, t, o, d) : o; }); inferQ = r.catch(() => {}); return r; };
// GPU แต่ละรุ่นคำนวณไม่เหมือนกัน จึงเทียบกับ CPU ในเครื่องจริงตอนใช้ครั้งแรก (ป้ายต้องมีป้ายให้เทียบ) ผ่านแล้วจำไว้ ไม่ต้องเทียบอีก
function agree(k, a, b) {
  if (k === 'road') { let n = 0; for (let i = 0; i < a.length; i++) n += a[i] !== b[i]; return n < a.length*.02; }
  const rows = d => { const L = []; for (let i = 0; i + 6 < d.length; i += 7) L.push([...d.slice(i+1, i+5), d[i+6]]); return L; }, A = rows(a), B = rows(b);
  const has = (L, q) => q[4] < .35 || L.some(z => iou(z, q) > .7 && Math.abs(z[4]-q[4]) < .1); return A.every(q => has(B, q)) && B.every(q => has(A, q));
}
async function compare(k, t, o, d) {
  const h = shadow[k], t0 = performance.now(), c = await runOn(h.s, t); h.cpu += performance.now() - t0; h.gpu += d; h.n++;
  if (!agree(k, c.data, o.data)) { await toCpu(k, 'ผลไม่ตรงกับ CPU'); return c; }
  if (k === 'road' || c.data.length) h.ok++;
  if (h.ok >= 3 || h.n >= 40) { delete shadow[k]; h.s.release?.().catch(() => {}); if (h.ok >= 3) localStorage['gpuOk_' + k] = 1; logErr('GPU ' + k, JSON.stringify({ok:h.ok, n:h.n, gpuMs:Math.round(h.gpu/h.n), cpuMs:Math.round(h.cpu/h.n)})); }
  return o;
}
// เครื่องช้าลงเกิน 2.6 เท่าของตอนที่เคยเร็วสุด (น่าจะร้อนมาก) ให้พักนานขึ้น จนกว่าจะกลับมาต่ำกว่า 2.1 เท่า
// เดิม 1.5 เท่า แต่ตอนขับจริงช้ากว่าค่าดีสุด 1.8-2.3 เท่าเป็นปกติ จึงชะลอแทบตลอด เหลือ 0.7-0.8 ภาพ/วิ (31 ธ.ค. - 1 ม.ค.)
let slow = false, detN = 0, detAvg = 0, detBest = +localStorage.detBest || 1e9;
function pace(d) {
  detAvg = detN ? detAvg*.97 + .03*d : d; if (++detN < 60) return;
  if (detAvg < detBest) { detBest = detAvg; if (detN % 50 === 0) localStorage.detBest = detBest.toFixed(1); }
  const was = slow; slow = detAvg > detBest*(slow ? 2.1 : 2.6); if (was !== slow) logErr('ชะลอ', JSON.stringify({on:slow, avg:Math.round(detAvg), best:Math.round(detBest)}));
}
async function loadModels() {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = new URL('./', location.href).href;
  for (const k of Object.keys(MODEL)) {
    if (mdl(k)) continue; onGpu[k] = false;
    if (navigator.gpu) try {
      const s = await make(k, 'webgpu'), n = MODEL[k][1]; await runOn(s, new ort.Tensor('float32', new Float32Array(3*n*n), [1,3,n,n]));      // รันเปล่า 1 ครั้งให้ GPU เตรียมตัว และรู้เลยว่าใช้ได้ไหม
      if (k !== 'det' && !localStorage['gpuOk_' + k]) shadow[k] = {s:await make(k, 'wasm'), n:0, ok:0, cpu:0, gpu:0};
      setMdl(k, s); onGpu[k] = true;
    } catch (e) { delete shadow[k]; logErr('GPU ' + k, e); }
    if (!mdl(k)) setMdl(k, await make(k, 'wasm'));
  }
  setEngine();
}
const boxes = {};
function letterbox(src, sx, sy, sw, sh, n, lut = null) {
  const c = boxes[n] || (boxes[n] = canvas(n, n)), x = g2(c), r = Math.min(n/sw, n/sh), w = Math.round(sw*r), h = Math.round(sh*r);
  const dx = Math.round((n-w)/2 - .1), dy = Math.round((n-h)/2 - .1);
  x.fillStyle = 'rgb(114,114,114)'; x.fillRect(0, 0, n, n); x.drawImage(src, sx, sy, sw, sh, dx, dy, w, h);
  const d = x.getImageData(0, 0, n, n).data, a = new Float32Array(3*n*n), N = n*n; if (lut) for (let i = 0; i < d.length; i++) if (i%4 < 3) d[i] = lut[d[i]];
  for (let i = 0, j = 0; i < N; i++, j += 4) { a[i] = d[j]/255; a[N+i] = d[j+1]/255; a[2*N+i] = d[j+2]/255; }
  return {t: new ort.Tensor('float32', a, [1,3,n,n]), r, dx, dy, d, n};
}
// ลายสีของรถ: ค่าสีเฉลี่ย 4x4 ช่องกลางกรอบ ใช้แยกว่ายังเป็นคันเดิมไหม
function colorSig(p, x0, y0, x1, y1) {
  const S = [], X = i => Math.min(p.n-1, Math.max(0, Math.round(x0 + (x1-x0)*(.12 + .19*i)))), Y = i => Math.min(p.n-1, Math.max(0, Math.round(y0 + (y1-y0)*(.12 + .19*i))));
  for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
    let r = 0, g = 0, b = 0, n = 0; const xe = Math.max(X(i)+1, X(i+1)), ye = Math.max(Y(j)+1, Y(j+1));
    for (let y = Y(j); y < ye; y++) for (let x = X(i); x < xe; x++) { const k = 4*(y*p.n+x); r += p.d[k]; g += p.d[k+1]; b += p.d[k+2]; n++; }
    S.push([r/n, g/n, b/n]);
  }
  return S;
}
// วัดกับภาพจริง 30 ธ.ค.: คันเดิม 7-41 คนละคัน 47-131 (คันเดิมที่หลุดขอบหรือโดนบังอาจถึง 50 จะถูกนับเป็นคันใหม่ เสียแค่ต้องหาป้ายใหม่)
const COLOR_MAX = 44;
const colorGap = (a, b) => !a || !b ? 0 : a.reduce((s, p, i) => s + Math.hypot(p[0]-b[i][0], p[1]-b[i][1], p[2]-b[i][2]), 0)/a.length;
const iou = (a, b) => { const w = Math.min(a[2],b[2]) - Math.max(a[0],b[0]), h = Math.min(a[3],b[3]) - Math.max(a[1],b[1]); if (w <= 0 || h <= 0) return 0; const i = w*h; return i / ((a[2]-a[0])*(a[3]-a[1]) + (b[2]-b[0])*(b[3]-b[1]) - i); };

// หาคนซ้ำแบบซูมทีละส่วน: คนตัวเล็กหรืออยู่ในเงา ภาพรวมทั้งภาพมองไม่เห็น (30 ธ.ค. ภาพจริง 4 ภาพที่มีคนตกหล่น เจอเพิ่ม 3)
async function zoomPeople(img, extra = [], view = null, min = .2) {          // view = ส่วนของภาพที่จะใช้จริง ไม่ต้องหาคนนอกส่วนนี้
  const W = img.width, H = img.height, out = [];
  for (const a of [[0, H*.25, W*.4, H*.9], [W*.3, H*.25, W*.7, H*.9], [W*.6, H*.25, W, H*.9]].filter(a => hits(a, view)).concat(extra)) out.push(...await peopleIn(img, a, min));
  return newPeople([], out.sort((a, b) => b.s-a.s));
}
const hits = (a, v) => !v || a[0] < v[2] && a[2] > v[0] && a[1] < v[3] && a[3] > v[1];
async function peopleIn(img, a, min = .2, lut = null, bikes = false) {                  // หาคนในกรอบเดียว
  const W = img.width, H = img.height, out = [], w = a[2]-a[0], h = a[3]-a[1]; if (w < 20 || h < 20) return out;
  const p = letterbox(img, a[0], a[1], w, h, 640, lut), o = await infer(vehicle, p.t), d = o.data, n = o.dims[2];
  for (const c of bikes ? [0, 3] : [0]) for (let i = 0; i < n; i++) if (d[(4+c)*n+i] > min) {
    const f = (q, off) => (q-off)/p.r, x = a[0] + f(d[i], p.dx), y = a[1] + f(d[n+i], p.dy), bw = d[2*n+i]/p.r, bh = d[3*n+i]/p.r;
    out.push({c, s:d[(4+c)*n+i], b:[Math.max(0, x-bw/2), Math.max(0, y-bh/2), Math.min(W, x+bw/2), Math.min(H, y+bh/2)]});
  }
  out.sort((a, b) => b.s-a.s); return [...newPeople([], out.filter(q => !q.c)), ...newPeople([], out.filter(q => q.c))];
}
// v39 กลางคืน (31 ธ.ค. ภาพจริง 18:43-19:10): คนได้คะแนนแค่ 0.05-0.2 จึงไม่ถูกเบลอ ภาพมืดให้ใช้เกณฑ์ต่ำลง ซูม 5 ช่องแคบ หาทั้งภาพเดิมและภาพที่ปรับสว่าง
// คะแนนต่ำแบบนี้จับผิดบ้าง จึงไม่เอากรอบที่ใหญ่เกิน หรือหัวอยู่กลางตัวรถ (กันเบลอทับป้ายของรถที่เป็นหลักฐาน)
const DARK = 80, NIGHT_MIN = .05, LUT = Array.from({length:256}, (_, i) => Math.round(255*(i/255)**.6));
function darkness(img) {                           // แสงค่ากลางของภาพ ไม่ใช่ค่าเฉลี่ย เพราะไฟถนนดวงเดียวดึงค่าเฉลี่ยขึ้นได้
  const c = canvas(64, 36), x = g2(c); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, 64, 36); const d = x.getImageData(0, 0, 64, 36).data, L = [];
  for (let i = 0; i < d.length; i += 4) L.push(.3*d[i] + .59*d[i+1] + .11*d[i+2]); return L.sort((a, b) => a-b)[L.length >> 1];
}
async function nightPeople(img, objs, view) {
  const W = img.width, H = img.height, out = [];
  for (const k of [0, .2, .4, .6, .75]) { const a = [W*k, H*.52, W*(k+.25), Math.min(H, H*.52 + W*.1875)]; if (hits(a, view)) for (const lut of [null, LUT]) out.push(...await peopleIn(img, a, NIGHT_MIN, lut, true)); }
  return out.map(q => { const [x0, y0, x1, y1] = q.b, h = y1-y0; return q.c ? {...q, c:0, b:[x0, Math.max(0, y0-h*.75), x1, Math.min(H, y0+h*2)]} : q; });       // มอเตอร์ไซค์ตอนมืด เบลอเหนือรถทุกคัน
}
const weakOk = (q, objs, W, H) => { const [x0, y0, x1, y1] = q.b, x = (x0+x1)/2, y = y0 + (y1-y0)*.15;
  return q.s >= .2 || x1-x0 < .2*W && y1-y0 < .6*H && !objs.some(({c, s, b}) => (c === 2 || c === 5 || c === 7) && s > .4 && x > b[0] && x < b[2] && y > b[1] + (b[3]-b[1])*.35 && y < b[3]); };
// คนที่สองรอบแรกมองไม่เห็น (31 ธ.ค. ภาพจริง): ผู้โดยสารด้านข้างรถสองแถว ต้องซูมที่ตัวรถจึงเจอ และมักนั่งติดกันหลายคน จึงเผื่อข้างละ 2.5 เท่าของความกว้างคนที่เจอ
// และมอเตอร์ไซค์ที่หาคนขี่ไม่เจอ ให้เบลอช่วงเหนือรถไว้ก่อน
// v40 เจ้าของสั่ง 31 ธ.ค.: ตั้งแต่ 17:30 หาละเอียดเสมอ เพราะโพล้เพล้ฟ้ายังสว่างแต่คนมืดแล้ว (18:03 คนขี่มอเตอร์ไซค์ 2 คันไม่ถูกเบลอ) t = เวลาที่ถ่าย ไม่ใช่เวลาที่ส่ง
let evening = t => { const d = new Date(t), h = d.getHours() + d.getMinutes()/60; return h >= 17.5 || h < 6; };
async function findPeople(img, objs, extra = [], view = null, t = Date.now()) {
  const W = img.width, H = img.height, dark = evening(t) || darkness(img) < DARK, out = await zoomPeople(img, extra, view, dark ? NIGHT_MIN : .2);
  if (dark) out.push(...await nightPeople(img, objs, view));
  const vans = objs.filter(q => (q.c === 5 || q.c === 7) && q.b[2]-q.b[0] > .1*W && hits(q.b, view)).sort((a, b) => (b.b[2]-b.b[0]) - (a.b[2]-a.b[0])).slice(0, 3);
  for (const {b:[x0, y0, x1, y1]} of vans) {
    const cut = y0 + (y1-y0)*.65, L = await peopleIn(img, [x0, y0, x1, cut]);
    L.forEach(q => { const w = q.b[2]-q.b[0]; out.push(q, {...q, b:[Math.max(x0, q.b[0]-2.5*w), q.b[1], Math.min(x1, q.b[2]+2.5*w), q.b[3]]}); });
  }
  const all = [...objs.filter(q => q.c === 0), ...out];
  objs.filter(q => q.c === 3 && q.b[2]-q.b[0] > .025*W).forEach(({s, b:[x0, y0, x1, y1]}) => {
    const h = y1-y0; if (all.some(p => p.b[0] < x1 && p.b[2] > x0 && p.b[1] < y0 + h*.5 && p.b[3] > y0 - h*.4)) return;
    out.push({c:0, s, b:[x0, Math.max(0, y0-h*.75), x1, Math.min(H, y0+h*1.55)]});
  });
  // กรอบคะแนนต่ำมักเริ่มที่ไหล่ จึงยืดขึ้นให้เบลอถึงหัว
  return dark ? out.filter(q => weakOk(q, objs, W, H)).map(q => { const h = q.b[3]-q.b[1]; return q.s < .2 ? {...q, b:[q.b[0], Math.max(0, q.b[1]-h*.2), q.b[2], q.b[3]+h*.4]} : q; }) : out;
}
const newPeople = (have, more) => more.reduce((L, q) => [...have, ...L].some(k => iou(k.b, q.b) > .5) ? L : [...L, q], []);

async function detectObjects(img) {
  const p = letterbox(img, 0, 0, img.width, img.height, 640);
  const out = (await infer(vehicle, p.t)), d = out.data, n = out.dims[2], L = [];
  for (let i = 0; i < n; i++) {
    let c = -1, s = .3;
    for (const k of [0,2,3,5,7]) if (d[(4+k)*n+i] > s) { s = d[(4+k)*n+i]; c = k; }
    // คน: จับไวกว่ารถ เพื่อเบลอให้ครบ คนตัวใหญ่ (อยู่ใกล้) จับไวขึ้นอีก: 30 ธ.ค. 16:50 คนซ้อนมอเตอร์ไซค์ย้อนแสงได้แค่ 0.16 (มุมขวาบนคือกระจกมองหลังของรถเราเอง ไม่นับ)
    const big = d[3*n+i]/p.r > .25*img.height && (d[n+i] + d[3*n+i]/2 - p.dy)/p.r > .4*img.height;
    if (c < 0 && d[4*n+i] > (big ? .07 : .15)) { c = 0; s = d[4*n+i]; }
    if (c < 0) continue;
    const x = d[i], y = d[n+i], w = d[2*n+i], h = d[3*n+i], f = (q, off) => (q-off)/p.r;
    if (c !== 0 && f(y-h/2, p.dy) > .7*img.height && w/p.r > .4*img.width) continue;   // ฝากระโปรงหรือคอนโซลรถเราเอง (29 ธ.ค. ถูกนับเป็นรถคันหน้าแล้วส่ง AI หลายเรื่อง)
    L.push({c, s, b:[Math.max(0,f(x-w/2,p.dx)), Math.max(0,f(y-h/2,p.dy)), Math.min(img.width,f(x+w/2,p.dx)), Math.min(img.height,f(y+h/2,p.dy))]});
  }
  L.sort((a, b) => b.s - a.s);
  const keep = [];
  for (const q of L) if (!keep.some(k => VEH.has(k.c) === VEH.has(q.c) && iou(k.b, q.b) > .6)) keep.push(q);
  keep.forEach(q => { if (q.c) q.g = colorSig(p, q.b[0]*p.r+p.dx, q.b[1]*p.r+p.dy, q.b[2]*p.r+p.dx, q.b[3]*p.r+p.dy); });
  return keep;
}
// แยกถนนกับทางเท้า: คืนสัดส่วนพื้นรอบล้อรถ [ทางเท้า, ถนน]
async function roadMap(img) {
  const p = letterbox(img, 0, 0, img.width, img.height, 640), d = (await infer(roadModel, p.t)).data;
  return b => {
    const w = b[2]-b[0], h = b[3]-b[1], q = (v, o) => Math.max(0, Math.min(639, Math.round(v*p.r + o)));
    const x0 = q(b[0]-w*.15, p.dx), x1 = q(b[2]+w*.15, p.dx), y0 = q(b[3]-h*.1, p.dy), y1 = q(b[3]+h*.15, p.dy); let sw = 0, rd = 0, n = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const c = d[y*640+x]; if (c === 1) sw++; else if (c === 0) rd++; else if (c > 10) continue; n++; }
    return n ? [sw/n, rd/n] : [0, 0];
  };
}
async function detectPlates(img, b, min = .4) {
  const w = b[2]-b[0], h = b[3]-b[1], p = letterbox(img, b[0], b[1], w, h, 384);
  const out = (await infer(plateModel, p.t)), d = out.data, L = [];
  for (let i = 0; i + 6 < d.length; i += 7) if (d[i+6] >= min)
    L.push({s: d[i+6], b: [b[0]+(d[i+1]-p.dx)/p.r, b[1]+(d[i+2]-p.dy)/p.r, b[0]+(d[i+3]-p.dx)/p.r, b[1]+(d[i+4]-p.dy)/p.r]});
  return L;
}

// ---------- ภาพ ----------
function clipBox(b, W, H, k = 0) { const x = (b[2]-b[0])*k, y = (b[3]-b[1])*k; return [Math.max(0,b[0]-x), Math.max(0,b[1]-y), Math.min(W,b[2]+x), Math.min(H,b[3]+y)].map(Math.round); }
function crop(img, b) { const c = canvas(b[2]-b[0], b[3]-b[1]); g2(c).drawImage(img, b[0], b[1], c.width, c.height, 0, 0, c.width, c.height); return c; }
function plateStats(c) {           // ความคมทั้งป้าย และความต่างขาว-ดำเฉพาะเนื้อป้าย
  const W = c.width, H = c.height, d = g2(c).getImageData(0, 0, W, H).data, g = new Float32Array(W*H);
  for (let i = 0; i < g.length; i++) g[i] = .299*d[4*i] + .587*d[4*i+1] + .114*d[4*i+2];
  let n = 0, s = 0, q = 0; const T = [];
  for (let y = 1; y < H-1; y++) for (let x = 1; x < W-1; x++) {
    const i = y*W+x, l = g[i-1]+g[i+1]+g[i-W]+g[i+W]-4*g[i]; n++; s += l; q += l*l;
    if (x > W*.2 && x < W*.8 && y > H*.2 && y < H*.8) T.push(g[i]);
  }
  // ความต่างเทียบกับความสว่างของป้ายเอง (0-100) ป้ายในเงามืดจึงไม่ถูกนับว่าซีด (31 ธ.ค. ป้ายปกติในเงา 3 คันถูกส่งไปตรวจ ป้ายปกติในภาพจริงได้ 38-74)
  T.sort((a, b) => a-b); const lo = T[Math.floor(T.length*.05)], hi = T[Math.floor(T.length*.95)];
  return {sharp: n ? q/n - (s/n)**2 : 0, contrast: T.length ? 100*(1 - lo/Math.max(1, hi)) : 100};
}
// ป้ายต้องเป็นของรถคันนี้: ไม่อยู่ริมกรอบ และไม่ใกล้กึ่งกลางรถคันอื่นมากกว่า
// รถบรรทุกที่เห็นด้านข้าง: ป้ายที่อยู่ในกรอบมักเป็นของรถคันอื่น จึงไม่ใช้และไม่เปิดให้เห็น
const sideOn = (c, b) => c === 7 && b[2]-b[0] > 1.25*(b[3]-b[1]);
// v37 เจ้าของสั่ง 31 ธ.ค.: ไม่คัดรถที่ไม่พบป้าย เพราะไม่มีทะเบียนก็ตามตัวไม่ได้ ไม่ได้ส่วนแบ่ง เปิดกลับได้ที่ NO_PLATE
// ป้ายซีดต้องเจอป้ายอย่างน้อย 10% ของครั้งที่หา ไม่อย่างนั้นป้ายที่เจอครั้งเดียวจะถูกตัดสินว่าซีด
const NO_PLATE = false;
const plateWhy = L => { const f = L.filter(l => l.found).length; return f < .1*L.length || !f ? NO_PLATE ? 'AI: ไม่พบป้าย' : '' : L.filter(l => l.faded).length > .7*f ? 'AI: ป้ายอาจซีดจาง' : ''; };
// รถยนต์เห็นด้านข้างเต็มคัน (กว้างเกิน 2 เท่าของสูง) ไม่มีป้ายให้เห็นอยู่แล้ว ห้ามนับเป็น "ไม่พบป้าย" (31 ธ.ค. 15:33 รถจอดขวางหน้า กว้าง 2.8 เท่า) เห็นเฉียงท้ายวัดได้ 1.2-1.8 เท่า
const carSide = (c, b) => c === 2 && b[2]-b[0] > 2*(b[3]-b[1]);
// ทางเท้า: ต้องเห็นซ้ำ 2 ครั้งติดกันเสมอ (v33 ให้มอเตอร์ไซค์ผ่านในครั้งเดียว ขับจริง 31 ธ.ค. ได้ 8 เรื่องใน 28 นาที ไม่ใช่ทางเท้าสักเรื่อง)
const walkNext = (n, sw, rd) => sw > .6 && rd < .25 ? (n || 0) + 1 : 0;
function owns(pb, tb, others) {
  const cx = (pb[0]+pb[2])/2, off = b => Math.abs(cx - (b[0]+b[2])/2) / Math.max(1, b[2]-b[0]);
  return off(tb) < .38 && others.every(q => q[0] >= pb[2] || q[2] <= pb[0] || q[1] >= pb[3] || q[3] <= pb[1] || off(tb) < off(q));
}
function pixelate(x, b, n = 8) {
  const w = b[2]-b[0], h = b[3]-b[1]; if (w < 1 || h < 1) return;
  const t = canvas(n, n), tx = g2(t), m = canvas(64, 64); tx.imageSmoothingQuality = 'high';
  g2(m).drawImage(x.canvas, b[0], b[1], w, h, 0, 0, 64, 64); tx.drawImage(m, 0, 0, n, n); x.drawImage(t, 0, 0, n, n, b[0], b[1], w, h);
}
// PDPA: เบลอเฉพาะหน้าคน (29 ธ.ค. 2026 เจ้าของปรึกษาทนายแล้ว: ต้องเบลอแค่คน) ฉากหลัง รถคันอื่น กระจกรถ และป้ายทะเบียนเห็นตามจริง
// เบลอได้เฉพาะคนที่ AI ในเครื่องมองเห็น คนที่เล็กมากหรืออยู่หลังกระจกรถจะไม่ถูกเบลอ
async function redact(src, target, objs) {
  const W = src.width, H = src.height, out = canvas(W, H), x = g2(out); x.drawImage(src, 0, 0);
  objs.filter(q => q.c === 0).forEach(q => blurHead(x, q.b, W, H));
  return out;
}
function blurHead(x, p, W, H, k = 0) {                             // k = ขยายกรอบเผื่อคนขยับ (ใช้ในคลิป)
  const w = p[2]-p[0], h = p[3]-p[1];                               // ช่วงบน 35% ของกรอบคน ครอบหัวทั้งคนยืนและคนนั่งขี่รถ
  // กรอบคนปกติสูงกว่ากว้างราว 2 เท่า ถ้าเตี้ยกว่านั้นมาก กรอบมักเริ่มที่ไหล่ หัวอยู่เหนือกรอบ (30 ธ.ค. 19:58 คนขี่มอเตอร์ไซค์ใกล้รถตอนกลางคืน) จึงเบลอสูงขึ้น
  const up = Math.min(.7, .05 + Math.max(0, w/h - .6)*1.3);
  const b = [Math.max(0, p[0]-w*(.15+k)), Math.max(0, p[1]-h*(up+k)), Math.min(W, p[2]+w*(.15+k)), Math.min(H, p[1]+h*(.35+k))].map(Math.round);
  pixelate(x, b, 3);                                                // 3x3 ช่อง หยาบพอจะจำหน้าไม่ได้แม้คนอยู่ใกล้
}
function guessColor(c) {
  const X = Math.round(c.width*.12), Y = Math.round(c.height*.42), w = Math.max(1, Math.round(c.width*.76)), h = Math.max(1, Math.round(c.height*.43));
  const d = g2(c).getImageData(X, Y, w, h).data, R = [], G = [], B = [], st = 4*Math.max(1, Math.floor(w*h/4000));
  for (let i = 0; i < d.length; i += st) { R.push(d[i]); G.push(d[i+1]); B.push(d[i+2]); }
  const med = a => a.sort((p, q) => p-q)[a.length >> 1], r = med(R), g = med(G), b = med(B), M = Math.max(r,g,b), D = M - Math.min(r,g,b);
  if (M < 55) return 'ดำ';
  if (D/M*255 < 45) return M > 185 ? 'ขาว' : 'เงิน/เทา';
  let H = M === r ? ((g-b)/D + 6) % 6 : M === g ? (b-r)/D + 2 : (r-g)/D + 4; H *= 60;
  return H < 16 ? 'แดง' : H < 44 ? 'ส้ม/น้ำตาล' : H < 70 ? 'เหลือง' : H < 170 ? 'เขียว' : H < 260 ? 'น้ำเงิน/ฟ้า' : H < 330 ? 'ม่วง/ชมพู' : 'แดง';
}
function stamp(img, lines) {
  const W = Math.max(img.width, 900), fs = Math.max(20, Math.round(W/58)), c = canvas(W, img.height + fs*1.6*lines.length + fs), x = g2(c);
  x.fillStyle = '#191919'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0);
  x.fillStyle = '#fff'; x.font = `${fs}px system-ui,"Noto Sans Thai",sans-serif`; x.textBaseline = 'top';
  lines.forEach((s, i) => x.fillText(s, fs, img.height + fs*.6 + i*fs*1.6, W - 2*fs)); return c;
}
const dms = a => { a = Math.abs(a); const d = Math.floor(a), m = Math.floor((a-d)*60); return [[d,1],[m,1],[Math.round((a-d-m/60)*36e5),1000]]; };
function toJpeg(c, t, p) {
  const s = idTime(t), when = `${s.slice(0,4)}:${s.slice(4,6)}:${s.slice(6,8)} ${s.slice(9,11)}:${s.slice(11,13)}:${s.slice(13,15)}`;
  const z = -new Date(t).getTimezoneOffset(), G = piexif.GPSIFD, ex = {'0th': {[piexif.ImageIFD.Software]:'dashcam-phone', [piexif.ImageIFD.DateTime]:when},
    Exif: {[piexif.ExifIFD.DateTimeOriginal]:when, 36881: `${z<0?'-':'+'}${pad(Math.floor(Math.abs(z)/60))}:${pad(Math.abs(z)%60)}`}, GPS: {}};
  if (!piexif.TAGS.Exif[36881]) delete ex.Exif[36881];
  if (p) Object.assign(ex.GPS, {[G.GPSLatitudeRef]:p.lat<0?'S':'N', [G.GPSLatitude]:dms(p.lat), [G.GPSLongitudeRef]:p.lon<0?'W':'E', [G.GPSLongitude]:dms(p.lon)});
  return piexif.insert(piexif.dump(ex), c.toDataURL('image/jpeg', .93)).split(',')[1];
}

// ---------- GPS ----------
const DIR = ['เหนือ','ตะวันออกเฉียงเหนือ','ตะวันออก','ตะวันออกเฉียงใต้','ใต้','ตะวันตกเฉียงใต้','ตะวันตก','ตะวันตกเฉียงเหนือ'];
// พิกัดล่าสุดอาจเก่าหลายวินาที (เครื่องยุ่งกับ AI จึงได้พิกัดช้า) ที่ 60 กม./ชม. 5 วินาทีคือ 80 เมตร จึงเลื่อนพิกัดไปตามความเร็วและทิศ
// 29 ธ.ค. เจ้าของเอาพิกัดในชีตไปหาแล้วไม่ตรงจุดจริง
const here = () => {
  if (!pos) return null; const dt = (Date.now() - pos.t)/1000; if (dt > 10) return null;
  if (!(pos.speed > 2) || pos.head == null || isNaN(pos.head) || dt < .3) return pos;
  const d = pos.speed*dt, a = pos.head*Math.PI/180;
  return {...pos, t:Date.now(), lat:pos.lat + d*Math.cos(a)/111320, lon:pos.lon + d*Math.sin(a)/(111320*Math.cos(pos.lat*Math.PI/180)), acc:pos.acc + d*.2, moved:Math.round(d)};
};
const gpsText = p => p ? `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)} (±${Math.round(p.acc)} ม.)` : 'ไม่มีพิกัด';
// ลิงก์แบบทางการของ Google Maps (api=1) เปิดหมุดได้ทั้งในเบราว์เซอร์และแอป Maps บนมือถือ
const mapUrl = p => p ? `https://www.google.com/maps/search/?api=1&query=${p.lat.toFixed(6)}%2C${p.lon.toFixed(6)}` : '';
const dirText = p => p && p.head != null && p.speed > 2 ? `มุ่งหน้าทิศ${DIR[Math.round(p.head/45)%8]}` : '';
let gpsOn = false;
function startGps() {            // ถามซ้ำทุก 4 วินาทีด้วย เพราะตอนรถจอดบางเครื่องไม่ส่งพิกัดใหม่
  if (gpsOn || !navigator.geolocation) return; gpsOn = true;
  const got = p => { pos = {t:p.timestamp || Date.now(), lat:p.coords.latitude, lon:p.coords.longitude, acc:p.coords.accuracy, head:p.coords.heading, speed:p.coords.speed || 0}; act.gps++; if (pos.speed > 2) act.moving++; if (noteMove(pos, Date.now()) && parked && (!sendNow || fast >= 2)) wake(); }, opt = {enableHighAccuracy:true, maximumAge:2000, timeout:8000};
  navigator.geolocation.watchPosition(got, () => {}, opt);
  setInterval(() => { if ((running || parked) && (!pos || Date.now() - pos.t > 4000)) navigator.geolocation.getCurrentPosition(got, () => {}, opt); }, 4000);
}

// ---------- จอดนาน ----------
// 30 ธ.ค. รถจอดราว 2 ชม. 20 นาทีแต่กล้องและ AI ทำงานตลอด แบตหมดเครื่อง เจ้าของให้หยุดเมื่อจอดเกิน 5 นาที (เดิม 15 เปลี่ยน 31 ธ.ค.) แล้วเริ่มเองเมื่อรถขยับ
// ขยับ = ความเร็วเกิน 2.5 ม./วิ สองพิกัดติดกัน หรือห่างจากจุดเดิมเกิน 50 ม. และเกินความคลาดเคลื่อนของพิกัด (ในอาคารพิกัดแกว่งเอง)
let still = null, fast = 0, parked = false, parkedAt = 0, waking = false, sendNow = false, clipLeft = 0;      // sendNow: กดปุ่มส่งภาพ พักกล้องทันที จนกว่ารถวิ่งจริงหรือกดเปิดกล้อง
// ช่วงเวลาที่รถวิ่งจริง (เกิน 2.5 ม./วิ เร็วกว่าคนเดิน) เก็บไว้ 36 ชม. ใช้กันไม่ให้ส่งภาพที่ถ่ายหลังหยิบมือถือลงจากรถ (31 ธ.ค. 19:10 และ 19:16)
let drives = [], driveSaved = 0;
const DRIVE_GAP = 60000, drove = t => drives.some(d => t >= d[0] - DRIVE_GAP && t <= d[1] + DRIVE_GAP);
function noteDrive(now) {
  const d = drives.at(-1); if (d && now - d[1] <= 2*DRIVE_GAP) d[1] = now; else { drives.push([now, now]); drives = drives.filter(x => now - x[1] < 36*3600e3); driveSaved = 0; }
  if (now - driveSaved > 15000) { driveSaved = now; localStorage.drives = JSON.stringify(drives); }
}
function noteMove(p, now) {
  fast = p.speed > 2.5 && p.acc <= 50 ? fast + 1 : 0; if (fast >= 2) noteDrive(now);
  const far = still && Math.hypot((p.lat - still.lat)*111320, (p.lon - still.lon)*111320*Math.cos(p.lat*Math.PI/180)) > Math.max(50, p.acc + still.acc);
  if (!still || fast >= 2 || far) { const first = !still; still = {lat:p.lat, lon:p.lon, acc:p.acc, t:now}; return !first; }
  if (p.acc < still.acc/2) Object.assign(still, {lat:p.lat, lon:p.lon, acc:p.acc});      // ได้พิกัดแม่นกว่า ใช้เป็นจุดอ้างอิงแทน แต่ไม่เริ่มนับเวลาใหม่
  return false;
}
const stillFor = now => still ? now - still.t : 0;
const battPct = () => battery ? Math.round(battery.level*100) : null;
async function park() {
  parked = true; parkedAt = Date.now(); stop('จอดอยู่ พักกล้องและ AI ไว้ จะเริ่มเองเมื่อรถขยับ'); dim(true); logErr('จอดพัก', JSON.stringify({on:true, batt:battPct()}));
  lock = await navigator.wakeLock?.request('screen').catch(() => null);      // จอต้องไม่ดับ (ภาพดำ) ไม่อย่างนั้นเว็บถูกพักและเริ่มเองไม่ได้
}
async function wake() {
  if (!parked || waking) return; waking = true;
  try { await start(); } finally { waking = false; }
  if (!running && !document.hidden) { parked = true; lock = await navigator.wakeLock?.request('screen').catch(() => null); }       // เปิดกล้องไม่สำเร็จ ลองใหม่ตอนได้พิกัดถัดไปที่รถขยับ
}
// ปุ่มส่งภาพ (v41): ถึงบ้านแล้วกด พักกล้องและเริ่มส่งทันที ไม่ต้องรอจอดครบเวลา กดซ้ำเพื่อเปิดกล้อง
const sendRest = () => sendNow && parked;
async function sendMode() {
  if (sendRest()) { if (!powerOk()) return toast('เสียบสายชาร์จก่อน กล้องจึงจะเปิด'); return wake(); }
  if (!cfg.url || !cfg.key) return toast('ใส่ลิงก์และรหัสในตั้งค่าก่อน');
  if (!cfg.shots) return toast('เปิด "ส่งภาพให้ตรวจ" ในตั้งค่าก่อน');
  if (starting || waking || !vehicle) return toast('รอกล้องและ AI พร้อมก่อน แล้วกดอีกครั้ง');
  sendNow = true; clearTimeout(powerTimer); if (parked) dim(true); else await park();
  flush(); sendShots(); backShots(); clipWork();
}
function sendText() {
  const n = shotLeft().length + shots.length, w = calm(), left = [n && `ภาพ ${n}`, clipLeft && `คลิป ${clipLeft}`, waiting && `ไฟล์ ${waiting}`].filter(Boolean).join(' · ');
  if (!left && !backBusy && !clipping) return ['ส่งครบแล้ว', 'กล้องพักอยู่ จะเปิดเองเมื่อรถวิ่ง'];
  return [n && !battery?.charging ? 'เสียบสายชาร์จก่อน ภาพจึงจะส่ง' : n && w ? 'ต่อ Wi-Fi ก่อน ภาพจึงจะส่ง' : !navigator.onLine ? 'ไม่มีเน็ต รอส่งต่อ' : 'กำลังส่ง เปิดแอปค้างไว้แบบนี้', left ? 'เหลือ ' + left : 'ใกล้เสร็จแล้ว'];
}
// จอดจริงต้องมีพิกัดสดยืนยัน ถ้าไม่มี GPS (อุโมงค์ ไม่ได้อนุญาต) ให้ทำงานต่อ
setInterval(() => { const now = Date.now(); if (running && !starting && pos && now - pos.t < 60000 && stillFor(now) >= PARK_MS) park(); }, 10000);

// ---------- คลิปย้อนหลัง ----------
let rec = null, segs = [], lastClip = Promise.resolve();
function recStart() {
  if (!(cfg.clip || cfg.loop) || !stream || !window.MediaRecorder) return;
  const mime = ['video/mp4;codecs=avc1.640033','video/mp4','video/webm;codecs=vp8','video/webm'].find(m => MediaRecorder.isTypeSupported(m));
  if (!mime) return;
  const r = new MediaRecorder(stream, {mimeType:mime, videoBitsPerSecond:6e6}), me = {t0:Date.now(), parts:[], r, mime:mime.split(';')[0]};
  me.done = new Promise(ok => { r.ondataavailable = e => e.data.size && me.parts.push(e.data); r.onstop = () => {
    me.t1 = Date.now(); me.blob = new Blob(me.parts, {type:me.mime}); me.parts = null; segs.push(me); segs = segs.filter(s => Date.now() - s.t1 < 45000); act.recMB += me.blob.size/1e6;
    if (cfg.loop && me.blob.size) loopSave(me); ok(); }; });
  r.start(); me.timer = setTimeout(recRotate, SEG); rec = me;
}
function recRotate(again = true) {          // เริ่มท่อนใหม่ก่อนปิดท่อนเก่า ภาพจึงไม่ขาดช่วง
  const r = rec; if (!r) return lastClip; rec = null; clearTimeout(r.timer); lastClip = r.done;
  const more = again === true && running; if (more) recStart();
  const end = () => r.r.state !== 'inactive' && r.r.stop(); more ? setTimeout(end, 300) : end(); return r.done;
}

// ---------- บันทึกวนแบบกล้องติดรถ (อยู่ในเครื่องเท่านั้น) ----------
let loopIdx = [], loopErr = '', loopBusy = Promise.resolve(), locks = new Set();
try { locks = new Set(JSON.parse(localStorage.locks || '[]')); } catch {}
const loopDir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('loop', {create:true});
const loopSize = () => loopIdx.reduce((a, x) => a + x.size, 0);
const saveLocks = () => localStorage.locks = JSON.stringify([...locks]);
async function loopLoad() {
  try { const d = await loopDir(), L = []; for await (const [n, h] of d.entries()) { const m = n.match(/^(\d+)_(\d+)\.(mp4|webm)$/), f = m && await h.getFile(); if (f && f.size) L.push({n, t0:+m[1], t1:+m[2], size:f.size}); else await d.removeEntry(n).catch(() => {}); }
    loopIdx = L.sort((a, b) => a.t0-b.t0); } catch (e) { loopErr = 'บันทึกวนใช้ไม่ได้: ' + e.message; logErr('loopLoad', e); }
}
async function loopTrim(d, limit) {          // ลบท่อนเก่าสุดก่อน ไม่ลบท่อนที่ล็อกไว้
  while (loopSize() > limit) { const x = loopIdx.find(q => !locks.has(q.n)); if (!x) { loopErr = 'พื้นที่เต็มด้วยคลิปที่ล็อกไว้'; return; } await d.removeEntry(x.n).catch(() => {}); loopIdx.splice(loopIdx.indexOf(x), 1); }
}
const LOCK_DAYS = 30;
async function loopExpire() {                // เก็บเท่าที่จำเป็น: ครบกำหนดแล้วลบ แม้พื้นที่ยังเหลือ
  try { const d = await loopDir(), now = Date.now(); for (const x of loopIdx.slice()) if (now - x.t1 > (locks.has(x.n) ? LOCK_DAYS : +cfg.days)*864e5) { await d.removeEntry(x.n); loopIdx.splice(loopIdx.indexOf(x), 1); locks.delete(x.n); } saveLocks(); } catch {}
}
setInterval(loopExpire, 600000);
async function wipeAll() {                   // หยุดก่อน รอท่อนสุดท้ายเขียนเสร็จ แล้วจึงลบทั้งหมด
  const on = running; pending = []; if (on) stop('กำลังลบข้อมูล'); await lastClip; await loopBusy;
  await (await navigator.storage.getDirectory()).removeEntry('loop', {recursive:true}).catch(() => {});
  loopIdx = []; locks.clear(); lockWins = []; segs = []; ring = []; shots = []; tracks = []; saveLocks(); await tx('readwrite', s => s.clear()); await tx('readwrite', s => s.clear(), 'c'); waiting = 0; if (on) start();
}
function loopSave(me) {
  const n = `${me.t0}_${me.t1}.${me.mime.includes('mp4') ? 'mp4' : 'webm'}`;
  if (lockWins.some(w => me.t1 > w[0] && me.t0 < w[1])) { locks.add(n); saveLocks(); }
  loopBusy = loopBusy.then(async () => {
    const d = await loopDir(), write = async () => { const w = await (await d.getFileHandle(n, {create:true})).createWritable(); await w.write(me.blob); await w.close(); };
    loopErr = ''; await loopTrim(d, +cfg.gb*1e9 - me.blob.size);
    try { await write(); } catch (e) { if (e.name !== 'QuotaExceededError') throw e; await loopTrim(d, loopSize()*.9 - me.blob.size); await write(); }
    loopIdx.push({n, t0:me.t0, t1:me.t1, size:me.blob.size});
  }).catch(e => { loopErr = 'บันทึกวนไม่สำเร็จ: ' + e.message; logErr('loopSave', e); });
}
let lockWins = [];

// ---------- ภาพตรวจสอบ (ช่วงทดสอบ) ----------
// เจ้าของสั่ง 30 ธ.ค.: ส่งภาพถนนที่เบลอหน้าแล้วขึ้น Drive เอง ไว้ดูว่าแอปพลาดคันไหน ภาพเต็มเฟรมทุก 10 วินาที Drive ลบหลัง 3 วัน
// ขณะขับถ่ายสด ส่วนวิดีโอที่ยังไม่มีภาพ (เช่น ก่อนมีรุ่นนี้ หรือเน็ตหลุด) ดึงย้อนหลังตอนพักกล้องแล้ว (จอดเกิน 5 นาที) เสียบชาร์จ และต่อ Wi-Fi
// v28 ดึงพร้อมกล้อง 4K และ AI สด เครื่องร้อนมากใน 8 นาที (30 ธ.ค.) จึงห้ามทำพร้อมกล้อง และเอาเฉพาะ 6:00-20:00 (v38 เจ้าของสั่ง 31 ธ.ค. เดิมถึง 18:00 เพราะภาพกลางคืนมืด)
// ภาพไม่เข้าคิวหลักฐาน ส่งไม่ได้ก็ทิ้งได้ ถ้าหาคนไม่สำเร็จจะไม่ส่ง (PDPA)
const SHOT_MS = 10000, SHOT_BACK = 36*3600e3; let shots = [], shotAt = 0, shotBusy = false, backBusy = false, shotSeen = new Set(), shotN = {live:0, back:0, same:0, empty:0, err:0}, shotWait = '';
try { shotSeen = new Set(JSON.parse(localStorage.shotSeen || '[]')); drives = JSON.parse(localStorage.drives || '[]'); } catch {}
// วิดีโอก่อน v39 ไม่มีบันทึกว่ารถวิ่งไหม: กลางวันส่งได้ตามเดิม กลางคืนไม่ส่ง
const driveFrom = +(localStorage.driveFrom ||= Date.now()), shotDrive = t => drove(t) || t < driveFrom && new Date(t).getHours() >= 6 && new Date(t).getHours() < 18;
let shotDay = t => { const h = new Date(t).getHours(); return h >= 6 && h < 20; };
const shotLeft = () => loopIdx.filter(x => !shotSeen.has(x.n) && x.t1 > Date.now() - SHOT_BACK && shotDay(x.t0) && shotDrive((x.t0 + x.t1)/2));
const markShot = n => { shotSeen.add(n); localStorage.shotSeen = JSON.stringify([...shotSeen].slice(-4000)); };
async function shotOf(img, people, t) {
  const r = await redact(img, null, [...people, ...await findPeople(img, people, [], null, t)]), k = Math.min(1, 1280/r.width), c = canvas(r.width*k, r.height*k); g2(c).drawImage(r, 0, 0, c.width, c.height); r.width = 1;
  return c.toDataURL('image/jpeg', .75).split(',')[1];
}
// บันทึกว่าแอปเห็นรถอะไรบ้าง: ชนิด คะแนน กรอบ (% ของภาพ) เลขคัน และส่ง AI ไปแล้วหรือยัง
const shotNote = (objs, W, H) => objs.filter(q => q.t).slice(0, 15).map(q => `${q.c}/${Math.round(q.s*100)}@${[q.b[0]/W, q.b[1]/H, q.b[2]/W, q.b[3]/H].map(z => Math.round(z*100)).join(',')}#${q.t.id}${q.t.asked || q.t.plateSent ? '*' : ''}`).join(' ');
// v36 เจ้าของสั่ง 31 ธ.ค.: ภาพที่ AI ไม่เจอรถเก็บแค่นาทีละ 1 ภาพ (ไว้ดูว่ามองข้ามคันไหน) เจอรถเมื่อไรถ่ายได้ทันที
// dull = เวลาที่ข้ามไป ใช้ทำเครื่องหมายวิดีโอช่วงนั้นว่าดูแล้ว ไม่อย่างนั้นตอนจอดจะดึงภาพว่างกลับมาส่งอีก
const EMPTY_MS = 60000; let emptyAt = 0, dull = [];
const skipEmpty = (note, t, last) => !note && Math.abs(t - last) < EMPTY_MS;
function markDull(now = Date.now()) { dull = dull.filter(t => { const L = loopIdx.filter(s => s.t0 <= t && s.t1 >= t); L.forEach(s => shotSeen.has(s.n) || markShot(s.n)); return !L.length && now - t < 600000; }); }
// v41: หลัง 17:30 หาคนละเอียดใช้ AI 13 รอบต่อภาพ จึงไม่ทำตอนขับ จดไว้แค่ว่าแอปเห็นรถอะไร แล้วดึงภาพจากวิดีโอมาเบลอตอนจอดชาร์จ ด้วยวิธีเดิมทุกขั้น
let seenLog = []; try { seenLog = JSON.parse(localStorage.seenLog || '[]'); } catch {}
const seenAt = t => { const x = seenLog.reduce((b, q) => Math.abs(q[0]-t) < Math.abs((b?.[0] ?? 1e15)-t) ? q : b, null); return x && Math.abs(x[0]-t) <= SHOT_MS ? ' ' + x[1] : ''; };
async function liveShot(img, objs, now) {
  if (!cfg.shots || !cfg.url || now - shotAt < SHOT_MS || !shotDay(now) || !shotDrive(now)) return;
  const note = shotNote(objs, img.width, img.height);
  if (evening(now)) { shotAt = now; if (note) { seenLog.push([now, note]); seenLog = seenLog.slice(-800); if (seenLog.length % 6 === 0) localStorage.seenLog = JSON.stringify(seenLog); } return; }
  if (skipEmpty(note, now, emptyAt)) { if (now - shotAt > 1.5*SEG && now - (dull.at(-1) || 0) > SEG/2) { dull.push(now); shotN.empty++; } return; }
  shotAt = now; if (!note) emptyAt = now; dull = dull.filter(t => now - t > SEG);      // วิดีโอช่วงที่มีภาพรถห้ามนับว่าดูแล้วจนกว่าภาพจะส่งถึง
  shots.push({t:now, data:await shotOf(img, objs, now), note}); shots = shots.slice(-36); if (shots.length >= 6) sendShots();
}
async function sendShots() {
  if (shotBusy || !shots.length || !cfg.url || !cfg.key) return; shotBusy = true;
  try { while (shots.length) { const L = shots.slice(0, 6); await post({shots:L.map(x => ({name:idTime(x.t), data:x.data, note:x.note}))}); shots = shots.filter(x => !L.includes(x)); shotN.live += L.length;
    L.forEach(x => loopIdx.filter(s => s.t0 <= x.t && s.t1 >= x.t).forEach(s => markShot(s.n))); } }
  catch (e) { if (e.name !== 'TypeError' && e.name !== 'AbortError') { shotN.err++; logErr('ภาพตรวจ', e); } }
  shotBusy = false;
}
const calm = () => { const t = navigator.connection?.type; return document.hidden || !cfg.shots || !cfg.url || !cfg.key || !vehicle || !battery?.charging || !parked || running ? 'รอพักกล้องและชาร์จ' : t && t !== 'wifi' && t !== 'ethernet' ? 'รอ Wi-Fi' : ''; };
// จอดอยู่ที่เดิมไหม: เทียบลวดลายของฉาก (แสงของแต่ละช่องเทียบกับช่องข้างๆ) ไม่ใช่ความสว่าง จึงไม่หลงเมื่อแสงค่อยๆ เปลี่ยนหรือมีรถขับผ่านหน้า
// วัดกับภาพจริง 30 ธ.ค.: จอดห่างกัน 10-20 วินาที 0.025-0.038, ขับกลางคืน 0.077 ขึ้นไป
function scenePat(img) {
  const c = canvas(32, 18), x = g2(c); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, 32, 18); const d = x.getImageData(0, 0, 32, 18).data, g = [], o = [];
  for (let i = 0; i < d.length; i += 4) g.push(Math.log((d[i] + d[i+1] + d[i+2])/3 + 8));
  for (let y = 0; y < 17; y++) for (let q = 0; q < 31; q++) { const i = y*32 + q; o.push(g[i+1] - g[i], g[i+32] - g[i]); }
  return o;
}
const sameScene = (a, b) => a.map((z, i) => Math.abs(z - b[i])).sort((p, q) => p-q)[a.length >> 1] < .045;
async function backShots() {
  if (backBusy || calm()) return; backBusy = true; let prev = null, blank = 0, cool = 1e9, out = [], names = [], el = null;
  const send = async () => { if (out.length) { await post({shots:out}); shotN.back += out.length; } names.forEach(markShot); out = []; names = []; };
  try {
    const d = await loopDir();
    for (const s of shotLeft().sort((a, b) => b.t0-a.t0)) {
      if (calm()) break;
      let bad = false, hot = false; const w0 = performance.now(); el = document.createElement('video'); el.muted = el.playsInline = true; el.preload = 'auto';
      try {
        const ready = once(el, 'loadeddata'); el.src = URL.createObjectURL(await (await d.getFileHandle(s.n)).getFile()); await within(ready, 10000, 'เปิดวิดีโอไม่ได้');
        const at = Math.min(5, (s.t1-s.t0)/2000), ok = once(el, 'seeked'); el.currentTime = at; await within(ok, 5000, 'เลื่อนวิดีโอไม่ได้');
        const f = canvas(el.videoWidth, el.videoHeight); g2(f).drawImage(el, 0, 0); const p = scenePat(f);
        const same = prev && sameScene(p, prev); prev = p;       // ภาพแทบเหมือนเดิม = รถจอด ไม่ต้องส่ง
        if (same) shotN.same++; else { const d0 = performance.now(), o = await detectObjects(f), dt = performance.now() - d0; hot = dt > 1.6*cool; cool = Math.min(cool, dt); const t = s.t0 + at*1000, car = o.some(q => VEH.has(q.c));
          if (skipEmpty(car, t, blank)) shotN.empty++; else { if (!car) blank = t; out.push({name:idTime(t), data:await shotOf(f, o, t), note:'ย้อนหลัง' + seenAt(t)}); } }
        f.width = 1;
      } catch (e) { bad = true; shotN.err++; logErr('ภาพย้อนหลัง', e); }
      finally { URL.revokeObjectURL(el.src); el.removeAttribute('src'); el.load(); }
      names.push(s.n); if (bad || out.length >= 6 || names.length >= 30) await send();
      await new Promise(r => setTimeout(r, hot ? 60000 : Math.max(1000, 2*(performance.now() - w0))));      // พัก 2 เท่าของเวลาที่ทำ ถ้า AI ช้าลงมาก (น่าจะร้อน) พัก 1 นาที
    }
    await send();
  } catch (e) { if (e.name !== 'TypeError' && e.name !== 'AbortError') logErr('ภาพย้อนหลัง', e); }
  backBusy = false;
}
setInterval(() => { markDull(); sendShots(); backShots(); }, 30000);
setInterval(() => { const w = calm(); if (shotN.live + shotN.back + shotN.same + shotN.empty + shotN.err || w !== shotWait) { const n = shotLeft().length; if (cfg.shots) logErr('ภาพตรวจ', JSON.stringify({...shotN, left:n, wait:w})); } shotWait = w; shotN = {live:0, back:0, same:0, empty:0, err:0}; }, 600000);
function lockAround(a, b) { lockWins = lockWins.filter(w => w[1] > Date.now() - 60000); lockWins.push([a, b]); loopIdx.filter(x => x.t1 > a && x.t0 < b).forEach(x => locks.add(x.n)); saveLocks(); }

// แรงกระแทก หรือกดเก็บเอง: ล็อกคลิปในเครื่อง และส่งช่วงนั้นขึ้น Drive
let lastShock = 0;
function saveMoment(kase, why) {
  const now = Date.now(), p = here(); if (!running || now - lastShock < 30000) return; lastShock = now;
  lockAround(now - 20000, now + 15000); toast(`กำลังเก็บ: ${CASES[kase]}`); navigator.vibrate?.(200);
  setTimeout(async () => { try {        // ไม่ส่งภาพขึ้น Drive: คลิปชัดเก็บไว้ในมือถือเท่านั้น ส่งแค่บันทึกเหตุการณ์
    const name = `${idTime(now)}_${kase}`, place = [cfg.place, dirText(p)].filter(Boolean).join(' ') || 'ยังไม่ระบุสถานที่';
    await tx('readwrite', s => s.add({event:name, row:{'รหัส':name, 'ประเภท':CASES[kase], 'ที่มา':why, 'สถานะ':'รอตรวจ', 'วันเวลา':thTime(now), 'พิกัด':gpsText(p), 'แผนที่':mapUrl(p), 'สถานที่/ทิศทาง':place, 'คุณภาพภาพป้าย':'คลิปอยู่ในมือถือ เปิดที่ "ย้อนดู"'}}));
    toast('ล็อกคลิปไว้ในมือถือแล้ว'); flush();
  } catch (e) { toast('เก็บไม่สำเร็จ: ' + e.message); logErr('saveMoment', e); } }, 15000);
}
addEventListener('devicemotion', e => { const a = e.acceleration; if (cfg.shock && a && a.x != null && Math.hypot(a.x, a.y, a.z) > 25) saveMoment('impact', 'เซนเซอร์แรงกระแทก'); });

// ---------- กล่องส่ง: เก็บในเครื่องก่อน ส่งสำเร็จแล้วจึงลบ ----------
const db = new Promise((ok, no) => { const r = indexedDB.open('outbox', 2); r.onupgradeneeded = () => ['q','c'].forEach(n => r.result.objectStoreNames.contains(n) || r.result.createObjectStore(n, {autoIncrement:true})); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (mode, f, n = 'q') => { const d = await db; return new Promise((ok, no) => { const t = d.transaction(n, mode), r = f(t.objectStore(n)); t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); };
const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = no; r.readAsDataURL(blob); });
async function post(body) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), 120000), text = JSON.stringify({key:cfg.key, ...body}); act.posts++;
  try {
    const r = await fetch(cfg.url, {method:'POST', body:text, redirect:'follow', signal:c.signal, headers:{'Content-Type':'text/plain;charset=utf-8'}});
    const j = await r.json(); if (!j.ok) throw Error(j.error || 'Drive ตอบกลับผิดปกติ'); act.upMB += text.length/1e6; return j;
  } catch (e) { act.postErr++; throw e;
  } finally { clearTimeout(t); }
}
// AI อ่านภาพ: ไม่พบความผิด = ลบทิ้งทันที ไม่ส่งเข้า Drive
// คลิปที่เบลอแล้ว: วาดใหม่ทีละเฟรมจากภาพย้อนหลัง พร้อมเวลาและพิกัด
async function safeClip(seq, id, p) {
  if (!seq || seq.length < 3 || !window.MediaRecorder) return null;
  const done = []; let W = 0, H = 0;
  for (const f of seq) {
    const im = await createImageBitmap(await f.blob), c = canvas(im.width, im.height); g2(c).drawImage(im, 0, 0); im.close(); W = c.width; H = c.height;
    const t = f.objs.find(o => o.id === id), r = await redact(c, t, [...f.objs.filter(o => o !== t), ...await findPeople(c, f.objs, [], null, f.t)]), x = g2(r), txt = `${thTime(f.t)}  GPS ${p ? p.lat.toFixed(5) + ', ' + p.lon.toFixed(5) : 'ไม่มีพิกัด'}`;
    x.font = '26px system-ui,"Noto Sans Thai",sans-serif'; x.fillStyle = 'rgba(0,0,0,.65)'; x.fillRect(0, H-44, x.measureText(txt).width + 32, 44); x.fillStyle = '#fff'; x.fillText(txt, 16, H-14);
    done.push({t:f.t, b:await new Promise(ok => r.toBlob(ok, 'image/jpeg', .85))});
  }
  const c = canvas(W, H), x = c.getContext('2d'), mime = ['video/mp4;codecs=avc1.42E01F','video/mp4','video/webm;codecs=vp8','video/webm'].find(m => MediaRecorder.isTypeSupported(m)); if (!mime) return null;
  const parts = [], r = new MediaRecorder(c.captureStream(), {mimeType:mime, videoBitsPerSecond:3e6}), end = new Promise(ok => r.onstop = ok); r.ondataavailable = e => e.data.size && parts.push(e.data);
  const show = async f => { const im = await createImageBitmap(f.b); x.drawImage(im, 0, 0); im.close(); };
  await show(done[0]); r.start();
  const t0 = performance.now(); for (const f of done) { const w = f.t - done[0].t - (performance.now() - t0); if (w > 0) await new Promise(ok => setTimeout(ok, w)); await show(f); }
  await new Promise(ok => setTimeout(ok, 400)); r.stop(); await end; c.width = 1;
  return {blob:new Blob(parts, {type:mime.split(';')[0]}), mime:mime.split(';')[0], file:mime.includes('mp4') ? 'clip.mp4' : 'clip.webm'};
}
// คลิปลื่นจากวิดีโอบันทึกวน (30 ธ.ค. คลิปเดิมต่อจากภาพที่ AI ตรวจ ได้แค่ 4 ภาพใน 9 วินาที ใช้เป็นหลักฐานไม่ได้)
// รอบแรกหาคนทุก 0.25 วินาทีในวิดีโอ รอบสองเล่นวิดีโอแล้วเบลอหัวคนทุกเฟรมก่อนอัดใหม่ ระหว่างรอบสองพัก AI ไว้ ภาพจะได้ไม่กระตุก
// ถ้าหาคนไม่สำเร็จแม้ช่วงเดียว จะไม่ส่งคลิปนี้ (PDPA)
const STEP = .25; let clipPause = false;
const within = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, no) => t = setTimeout(() => no(new Error('คลิป: ' + what)), ms))]).finally(() => clearTimeout(t)); };
const once = (e, n) => new Promise(ok => e.addEventListener(n, ok, {once:true}));
// กรอบคน ณ เวลา t: คนที่จับคู่ได้ระหว่างสองจุดให้เลื่อนตามจริง คนที่จับคู่ไม่ได้เบลอไว้ทั้งช่วง
function peopleAt(S, t) {
  const i = Math.max(0, S.findLastIndex(s => s.t <= t)), a = S[i], b = S[i+1]; if (!b) return a.p;
  const k = Math.min(1, Math.max(0, (t-a.t)/(b.t-a.t))), used = new Set(), out = [], mid = q => [(q[0]+q[2])/2, (q[1]+q[3])/2];
  for (const p of a.p) {
    let m = -1, best = 1.5; b.p.forEach((q, j) => { if (used.has(j)) return; const [x, y] = mid(p), [u, v] = mid(q), d = Math.hypot(x-u, y-v)/Math.max(p[2]-p[0], q[2]-q[0], (p[3]-p[1])/2); if (d < best) { best = d; m = j; } });
    if (m < 0) out.push(p); else { used.add(m); out.push(p.map((z, n) => z + (b.p[m][n]-z)*k)); }
  }
  b.p.forEach((q, j) => used.has(j) || out.push(q)); return out;
}
async function smoothClip(j) {
  await loopBusy; const L = loopIdx.filter(x => x.t1 > j.from && x.t0 < j.to).sort((a, b) => a.t0-b.t0); if (!L.length) return null;
  const mime = ['video/mp4;codecs=avc1.640028','video/mp4;codecs=avc1.42E01F','video/mp4','video/webm;codecs=vp8','video/webm'].find(m => MediaRecorder.isTypeSupported(m)); if (!mime) return null;
  const d = await loopDir(), parts = []; let at = j.from, made = [], c = null, x = null, r = null, end = null;
  try {
    for (const s of L) {                    // เปิดทุกท่อน และหาคนให้ครบก่อนเริ่มอัด
      const el = document.createElement('video'), t0 = Math.max(at, s.t0), t1 = Math.min(j.to, s.t1); if (t1 - t0 < 200) continue;
      el.muted = el.playsInline = true; el.preload = 'auto'; el.src = URL.createObjectURL(await (await d.getFileHandle(s.n)).getFile()); const g = {el, t0:s.t0, a:(t0-s.t0)/1000, b:(t1-s.t0)/1000, S:[]}; made.push(g); at = t1;
      await within(once(el, 'loadeddata'), 10000, 'เปิดวิดีโอไม่ได้'); if (isFinite(el.duration)) g.b = Math.min(g.b, el.duration);
      const f = canvas(el.videoWidth, el.videoHeight);
      for (let t = g.a; ; t = Math.min(g.b, t + STEP)) {
        if (Math.abs(el.currentTime - t) > .001) { const ok = once(el, 'seeked'); el.currentTime = t; await within(ok, 5000, 'เลื่อนวิดีโอไม่ได้'); }
        g2(f).drawImage(el, 0, 0); const end = t >= g.b - .001, seen = await detectObjects(f), p = seen.filter(q => q.c === 0).map(q => q.b);
        g.S.push({t, p, z:end || g.S.length%2 === 0 ? (await findPeople(f, seen, [], null, s.t0 + t*1000)).map(q => q.b) : null}); if (end) break;    // ซูมหาคนทุก 0.5 วินาที จุดที่เว้นไว้ใช้ตำแหน่งระหว่างกลาง
      }
      const Z = g.S.filter(s => s.z).map(s => ({t:s.t, p:s.z})); g.S = g.S.map(s => ({t:s.t, p:[...s.p, ...(s.z || peopleAt(Z, s.t)).filter(q => !s.p.some(k => iou(k, q) > .4))]}));
      f.width = 1; const ok = once(el, 'seeked'); el.currentTime = Math.max(0, g.a - .001); await within(ok, 5000, 'เลื่อนวิดีโอไม่ได้');
    }
    if (!made.length) return null;
    clipPause = true; await inferQ;
    const k = Math.min(1, 1920/made[0].el.videoWidth); c = canvas(Math.round(made[0].el.videoWidth*k/2)*2, Math.round(made[0].el.videoHeight*k/2)*2); x = c.getContext('2d'); let n = 0;
    const paint = (g, t) => {
      x.drawImage(g.el, 0, 0, c.width, c.height); peopleAt(g.S, t).forEach(p => blurHead(x, p.map(z => z*k), c.width, c.height, .1)); n++;
      const txt = `${thTime(g.t0 + t*1000)}  GPS ${j.p ? j.p.lat.toFixed(5) + ', ' + j.p.lon.toFixed(5) : 'ไม่มีพิกัด'}`;
      x.font = '32px system-ui,"Noto Sans Thai",sans-serif'; x.fillStyle = 'rgba(0,0,0,.65)'; x.fillRect(0, c.height-54, x.measureText(txt).width + 32, 54); x.fillStyle = '#fff'; x.fillText(txt, 16, c.height-17);
    };
    paint(made[0], made[0].a); r = new MediaRecorder(c.captureStream(30), {mimeType:mime, videoBitsPerSecond:5e6}); end = new Promise(ok => r.onstop = ok); r.ondataavailable = e => e.data.size && parts.push(e.data); r.start();
    for (const g of made) {
      if (document.hidden) throw new Error('คลิป: แอปถูกย่อ');
      if (r.state === 'paused') r.resume();
      await within(new Promise((ok, no) => {
        const go = (_, m) => { if (m.mediaTime >= g.b) return ok(); try { paint(g, m.mediaTime); } catch (e) { return no(e); } g.el.requestVideoFrameCallback(go); };
        g.el.requestVideoFrameCallback(go); g.el.onended = ok; g.el.play().catch(no);
      }), (g.b-g.a)*2000 + 5000, 'เล่นวิดีโอไม่จบ');
      g.el.pause(); r.pause();              // ช่วงเปลี่ยนท่อนไม่นับเวลา
    }
    r.stop(); await end; logErr('คลิป', JSON.stringify({sec:+made.reduce((a, g) => a + g.b-g.a, 0).toFixed(1), frames:n, parts:made.length, w:c.width}));
    return {blob:new Blob(parts, {type:mime.split(';')[0]}), mime:mime.split(';')[0], file:mime.includes('mp4') ? 'clip.mp4' : 'clip.webm'};
  } finally {
    clipPause = false; if (r && r.state !== 'inactive') r.stop(); made.forEach(g => { URL.revokeObjectURL(g.el.src); g.el.removeAttribute('src'); g.el.load(); }); if (c) c.width = 1;
  }
}
// ภาพและรายการส่งก่อน คลิปทำทีละอันแล้วตามไป จึงไม่กันคิวหลักฐาน
async function addClip(it, name) { lockAround(it.at - PRE, it.at + POST); if (cfg.clip && it.seq?.length) { await tx('readwrite', s => s.add({seq:it.seq, id:it.id, p:it.p, event:name, from:it.at - PRE, to:it.at + POST}), 'c'); clipWork(); } }
let clipping = false, clipTry = {};
// v41: คลิปช่วงเย็นใช้ AI หลายร้อยรอบ รอทำตอนกล้องพัก ถ้าค้างเกิน 12 ชม. ทำเลย ยังไม่มีโมเดลก็รอ ไม่อย่างนั้นลองครบ 3 ครั้งแล้วคลิปถูกทิ้ง
const clipWait = (j, now = Date.now()) => !vehicle || running && evening(j.to) && now - j.to < 12*3600e3;
async function clipWork() {
  if (clipping) return; clipping = true;
  try {
    for (;;) {
      const [k] = await tx('readonly', s => s.getAllKeys(null, 1), 'c'); if (k === undefined) break;
      const j = await tx('readonly', s => s.get(k), 'c'), smooth = cfg.loop && j.to; if (clipWait(j)) break;
      if (smooth && !loopIdx.some(x => x.t1 >= j.to) && running && Date.now() - j.to < 60000) { setTimeout(clipWork, 4000); break; }     // รอท่อนวิดีโอที่ครอบเหตุการณ์เขียนเสร็จ
      let c = null; const t0 = Date.now();
      if (smooth) try { c = await smoothClip(j); } catch (e) { logErr('smoothClip', e); if ((clipTry[k] = (clipTry[k] || 0) + 1) < 3) { setTimeout(clipWork, 15000); break; } }
      c ||= await safeClip(j.seq, j.id, j.p).catch(e => (logErr('safeClip', e), null));     // สำรอง: คลิปแบบภาพต่อภาพ
      act.clipSec += (Date.now() - t0)/1000;
      if (c && await tx('readonly', s => s.count(k), 'c')) { await tx('readwrite', s => s.add({event:j.event, file:c.file, mime:c.mime, blob:c.blob})); flush(); }
      await tx('readwrite', s => s.delete(k), 'c');
    }
    clipLeft = await tx('readonly', s => s.count(), 'c');
  } catch (e) { logErr('clipWork', e); }
  clipping = false;
}
setInterval(clipWork, 45000);
// นับสิ่งที่ถูกคัดออก ไว้ดูว่าเกณฑ์เข้มหรืออ่อนไป: far ไกล/ถูกตัดขอบ, color สีไม่ตรงคันเดิม, weak ไม่มั่นใจว่าเป็นรถ, low รถบรรทุกเตี้ย (กระบะ)
// made คันใหม่ทั้งหมด, split คันใหม่ที่ทับกรอบคันเก่าเกิน 60% แต่สีต่าง (น่าสงสัยว่าตัดคันเดิมทิ้ง), split60 ในนั้นที่สีต่างไม่เกิน 60
const cutNew = () => ({far:0, color:0, weak:0, low:0, made:0, split:0, split60:0});
let cut = cutNew();
const cutOnce = (t, k) => { if (!t['cut_'+k]) { t['cut_'+k] = true; cut[k]++; } };
// สถานะทุก 10 นาทีขณะทำงาน ลงแท็บ Error Log ไว้ปรับจูน (ตัวเลขเทคนิคเท่านั้น ไม่มีภาพ ทะเบียน หรือพิกัด)
setInterval(() => { if (!running) return; heatLog(); powerLog(); actLog(); logErr('คัดออก', JSON.stringify({...cut, horizon:horizon() && +horizon().toFixed(2)})); cut = cutNew(); const g = stream?.getVideoTracks()[0]?.getSettings?.() || {};
  logErr('สถานะ', JSON.stringify({fps: +fps.toFixed(1), ms: {draw: Math.round(ms.draw), det: Math.round(ms.det), all: Math.round(ms.all)}, engine, gpsAge: pos ? Math.round((Date.now() - pos.t)/1000) : null, w: g.width, h: g.height, zoom: g.zoom && +g.zoom.toFixed(2), tracks: tracks.length, waiting, judged, hit: judgeHit, batt: battery ? Math.round(battery.level*100) + (battery.charging ? '+' : '') : '', loop: +(loopSize()/1e9).toFixed(1), loopErr, sendErr, ver: document.querySelector('.ver')?.textContent || ''})); }, 600000);
async function judge(k, it) {
  const r = await post({judge:true, event:it.event, kase:it.cand ? '' : it.kase, hint:it.hint, imgs:it.imgs});
  setAi(r.ai); let items = [], name = it.event;
  if (r.skip) { logErr('AI ข้าม', r.skip); if (it.must || it.local) items = it.then; }
  else {
    judged++; const hit = r.hits[0];
    if (hit || it.must) {
      judgeHit += hit ? 1 : 0; const kase = it.must || !hit ? it.kase : hit.case; name = `${idTime(it.at)}_${kase}_${it.id}`;
      // ป้ายส่งให้ AI อ่านเฉพาะเมื่อพบความผิดแล้วเท่านั้น
      const read = hit && it.plate ? await post({read:true, imgs:[it.plate]}).then(x => x.read || '', () => '') : it.crowd ? CROWD : '';
      items = it.then.map(i => ({...i, event:name}));
      Object.assign(items.find(i => i.row).row, {'รหัส':name, 'ประเภท':CASES[kase], 'หน่วยงาน':AGENCY(kase), 'AI อ่านให้':[read, r.vehicle].filter(Boolean).join(' / '), 'ยี่ห้อ':r.make || '', 'รุ่น':r.model || '',
        ...(r.color ? {'สีรถ (AI ประมาณ)':r.color} : {}),      // สีจาก Gemini แม่นกว่าค่าพิกเซล ใช้ค่าพิกเซลเมื่อ Gemini ไม่แน่ใจ
        'เหตุผลของ AI':hit ? r.hits.map(h => `${CASES[h.case]} ${Math.round(h.confidence*100)}%: ${h.reason}`).join(' | ') : 'AI ไม่เห็นความผิดชัดเจน ให้ตรวจละเอียด', ...(it.must ? {} : {'ที่มา':'AI คัดและอ่านภาพ'})});
    }
  }
  await tx('readwrite', s => { items.forEach(i => s.add(i)); return s.delete(k); });
  if (items.length) await addClip(it, name);
}
function setAi(on) { if (on === undefined || cfg.aiOn === !!on) return; cfg.aiOn = !!on; localStorage.cfg = JSON.stringify(cfg); }
let sending = false;
async function flush() {
  if (sending) return; sending = true;
  try {
    for (;;) {
      const [k] = await tx('readonly', s => s.getAllKeys(null, 1)); waiting = await tx('readonly', s => s.count());
      if (k === undefined) { sendErr = ''; break; }
      if (!cfg.url) { sendErr = 'ยังไม่ได้ตั้งค่า Drive'; break; }
      const it = await tx('readonly', s => s.get(k));
      if (it.judge) { await judge(k, it); continue; }
      await post(it.blob ? {...it, blob:undefined, data:await b64(it.blob)} : it);
      await tx('readwrite', s => s.delete(k));
    }
    if (!sendErr) await sendLog().catch(() => {});
  } catch (e) { const net = e.name === 'TypeError' || e.name === 'AbortError'; sendErr = net ? 'เน็ตไม่พร้อม จะส่งใหม่เอง' : e.message; if (!net) logErr('send', e); }
  sending = false; showStatus();
}
setInterval(flush, 30000); addEventListener('online', flush);

// ---------- ติดตามรถ ----------
// มอเตอร์ไซค์กับรถยนต์ห้ามสลับกัน (30 ธ.ค. รถยนต์ขับผ่านหน้ามอเตอร์ไซค์ แล้วป้ายรถยนต์ไปติดกับมอเตอร์ไซค์ 2 เรื่อง)
const bike = c => c === 3;
// ป้ายมอเตอร์ไซค์ไทยเป็น 2-3 บรรทัด เกือบจัตุรัส ป้ายที่กว้างกว่าสูงเกิน 1.9 เท่าคือป้ายรถยนต์
const plateFits = (c, b) => !bike(c) || b[2]-b[0] <= 1.9*(b[3]-b[1]);
// มอเตอร์ไซค์จอดติดกันหลายคัน: บอกไม่ได้ว่าป้ายไหนเป็นของคันที่ผิด จึงห้ามอ่านทะเบียนให้ (1 ม.ค. 13:45 กรอบเดียวมี 3 คัน AI บอกคันแดง แต่ป้ายเป็นของคันดำ)
// นับว่าหลายคันเมื่อ: กรอบมอเตอร์ไซค์อื่นทับเกิน 15% ของคันที่เล็กกว่า, กรอบกว้างเกิน 1.9 เท่าของสูง (คันเดียวเห็นด้านข้างเต็มคันราว 1.7) หรือเห็นป้ายมอเตอร์ไซค์ 2 ป้ายในกรอบ
const CROWD = 'มีมอเตอร์ไซค์หลายคันในภาพ ให้ดูเองว่าป้ายไหนเป็นของคันที่ผิด';
const crowded = (c, b, rest, plates = []) => bike(c) && (b[2]-b[0] > 1.9*(b[3]-b[1]) || plates.some((p, i) => plates.some((q, j) => j > i && iou(p, q) < .1))
  || rest.some(q => bike(q.c) && Math.max(0, Math.min(b[2], q.b[2]) - Math.max(b[0], q.b[0]))*Math.max(0, Math.min(b[3], q.b[3]) - Math.max(b[1], q.b[1])) > .15*Math.min((b[2]-b[0])*(b[3]-b[1]), (q.b[2]-q.b[0])*(q.b[3]-q.b[1]))));
// รถบนทางเท้าคันเดิมที่จุดเดิม: ใน 60 วินาที รถเราขยับไม่เกิน 10 เมตร และกรอบทับที่เดิม ถือว่าคันเดียวกัน
let walked = [];
function sameSpot(t, p, now) {
  walked = walked.filter(e => now - e.at < 60000); walked.forEach(e => { if (e.t.seen === now) e.b = e.t.b.slice(); });
  const moved = e => !p || !e.p ? 0 : Math.hypot((p.lat - e.p.lat)*111320, (p.lon - e.p.lon)*111320*Math.cos(p.lat*Math.PI/180));
  if (walked.some(e => e.t !== t && bike(e.c) === bike(t.c) && moved(e) < 10 && iou(e.b, t.b) > .3)) return true;
  walked.push({t, b:t.b.slice(), c:t.c, p, at:now}); return false;
}
function track(objs, now) {
  const pairs = [], off = [], used = new Set(), cars = objs.filter(q => VEH.has(q.c));
  cars.forEach(q => tracks.forEach(t => { const i = bike(q.c) === bike(t.c) ? iou(q.b, t.b) : 0; if (i <= .25) return; const g = colorGap(q.g, t.g); if (g > COLOR_MAX) { cut.color++; if (i > .6) off.push([g, q, t]); } else pairs.push([i, q, t]); }));
  pairs.sort((a, b) => b[0]-a[0]).forEach(([, q, t]) => { if (q.t || used.has(t)) return; q.t = t; used.add(t); t.b = q.b; t.seen = now; t.g = q.g; });
  off.forEach(([g, q, t]) => { if (q.t || used.has(t)) return; cut.split++; if (g <= 60) cut.split60++; });      // กรอบทับที่เดิมเกิน 60% แต่ถูกตัดเพราะสี: อาจเป็นคันเดิมที่ถูกตัดผิด
  cars.forEach(q => { if (!q.t) { cut.made++; q.t = {id:nextId++, c:q.c, b:q.b, seen:now, plates:[], looks:[], car:null, near:0, first:0, g:q.g, ws:[]}; tracks.push(q.t); } q.t.s = q.s; q.t.ws = q.t.ws.filter(w => now - w[0] < 4500); q.t.ws.push([now, q.b[2]-q.b[0]]); });
  tracks = tracks.filter(t => now - t.seen < Math.max(700, 2500/Math.max(fps, 1)));
}
// รถที่วิ่งไปกับเรา: รถเราเคลื่อนที่ แต่ขนาดในภาพแทบไม่เปลี่ยนนาน 2 วินาที (รถจอดและรถสวนจะใหญ่ขึ้นเร็ว) และไม่ใช่ด้านข้างล้วน
function withUs(t, p, now) {
  const w = t.b[2]-t.b[0], o = t.ws.find(x => now - x[0] >= 2000);
  return !!p && p.speed > 2 && !!o && w < 1.8*(t.b[3]-t.b[1]) && Math.abs(Math.log(w/o[1]))/((now - o[0])/1000) < .12;
}
// ความสูงจริงโดยประมาณ จากกล้องสูง ~1.3 ม. และเส้นขอบฟ้าที่หาเองจากรถเก๋งในภาพ (สูง ~1.5 ม.) ภาพจริง 30 ธ.ค.: กระบะ 1.7-2.1 ม. รถบรรทุกใหญ่ 2.6-2.8 ม.
let skyline = [];
const horizon = () => skyline.length < 8 ? null : skyline.slice().sort((a, b) => a-b)[skyline.length >> 1];
function learnHorizon(objs, W, H) {
  objs.forEach(({c, s, b}) => { if (c === 2 && s > .5 && b[2]-b[0] > .06*W && b[0] > 5 && b[2] < W-5 && b[3] < .85*H) skyline.push((b[3] - 1.3/1.5*(b[3]-b[1]))/H); }); skyline = skyline.slice(-60);
}
const tall = (b, H) => { const y = horizon(); return y === null || b[1] < 5 || b[3] > y*H && 1.3*(b[3]-b[1])/(b[3]-y*H) >= 2.4; };
// ตึก ป้ายโฆษณา และเพิงที่ AI นับเป็นรถบรรทุกได้คะแนน 0.42-0.49 รถบรรทุกจริงระยะใกล้ได้ 0.59 ขึ้นไป
const SURE_BIG = .55, SURE_CAR = .5, SURE_BIKE = .35;
// รถบนทางเท้าต้องใหญ่พอให้คนตรวจเห็นชัด และอยู่ในภาพทั้งคัน
const tooFar = (c, b, W) => b[2]-b[0] < (bike(c) ? .05 : .08)*W || b[0] < 5 || b[2] > W-5;
function mainCar(W) {
  if (picked && tracks.includes(picked)) return picked; picked = null;
  const sc = t => (t.b[2]-t.b[0])*(t.b[3]-t.b[1])*(1 - 1.5*Math.abs((t.b[0]+t.b[2])/2/W - .5));
  return tracks.reduce((m, t) => !m || sc(t) > sc(m) ? t : m, null);
}
async function lookPlate(img, t, objs, now) {
  const cb = clipBox(t.b, img.width, img.height, .03); if (sideOn(t.c, t.b)) { see.side++; return; } if (cb[2]-cb[0] < 40 || cb[3]-cb[1] < 40) { see.tiny++; return; } see.look++;
  // หาป้ายเฉพาะครึ่งล่างของรถ ป้ายจึงใหญ่ขึ้นในภาพ 384 จุด (29 ธ.ค. ทดสอบภาพจริงรถบรรทุก 9 คัน: ทั้งคันเจอ 3, ครึ่งล่างเจอ 6)
  const low = [cb[0], Math.round(cb[1] + (cb[3]-cb[1])*.45), cb[2], cb[3]];
  const others = objs.filter(q => q.t && q.t !== t).map(q => q.b), seen = (await detectPlates(img, low)).filter(p => plateFits(t.c, p.b)), P = seen.filter(p => owns(p.b, t.b, others)).sort((a, b) => b.s-a.s)[0];
  t.looks = t.looks.filter(l => now - l.t < 20000); const look = {t:now, found:!!P, faded:false, crowd:crowded(t.c, t.b, objs.filter(q => q.t && q.t !== t), seen.map(p => p.b))}; t.looks.push(look);
  if (!t.car || now - t.car.t > PRE || cb[2]-cb[0] > t.car.c.width) t.car = {t:now, c:crop(img, cb), p:here()};
  if (P) {
    const c = crop(img, clipBox(P.b, img.width, img.height, .06)), q = plateStats(c), w = Math.round(P.b[2]-P.b[0]);
    look.faded = w >= MIN_PLATE && q.contrast < FADED; see.found++; see.px[w < 60 ? 0 : w < 100 ? 1 : w < 160 ? 2 : 3]++; if (look.faded) see.faded++; t.plates.push({t:now, c, w, contrast:q.contrast, score:P.s*w*Math.sqrt(q.sharp), p:here()});
    t.plates = t.plates.filter(x => now - x.t < 15000); if (t.plates.length > 24) t.plates.splice(t.plates.reduce((m, x, i, a) => x.score < a[m].score ? i : m, 0), 1);
  }
}
function trigger(img, objs, t, kase, why, now, opt = {}) {
  const k = (opt.cand ? (kase === 'lock' ? 'candlock' : 'cand') : kase) + t.id; if (now - (done[k] || -1e9) < 60000) return; done[k] = now; see.trig[kase] = (see.trig[kase] || 0) + 1;
  const c = canvas(img.width, img.height); g2(c).drawImage(img, 0, 0);
  pending.push({now, t, kase, why, img:c, box:t.b.slice(), c:t.c, rest:objs.filter(q => q.t !== t).map(q => ({b:q.b, c:q.c})), p:here(), ...opt});
  if (opt.cand) return;
  toast(`กำลังเก็บ: ${CASES[kase]}`); navigator.vibrate?.(80);
}
// ภาพต่อเนื่อง 4 ภาพของรถเป้าหมาย ให้ AI ดูว่ามีของร่วงไหม ปิดป้ายและรถคันอื่นก่อนเหมือนภาพหลัก
async function sequence(ev) {
  const at = f => f.objs.find(q => q.id === ev.t.id), all = ring.filter(f => at(f)); if (all.length < 4) return '';
  const s = Math.max(0, Math.min(all.length - 4, all.findIndex(f => f.t >= ev.now - 500))), pick = all.slice(s, s + 4);
  if (pick[3].t - pick[0].t > 8000) return '';
  const out = canvas(1280, 960), x = g2(out); x.fillStyle = '#000'; x.fillRect(0, 0, 1280, 960);
  for (let i = 0; i < 4; i++) {
    const f = pick[i], q = at(f), im = await createImageBitmap(await f.blob), c = canvas(im.width, im.height); g2(c).drawImage(im, 0, 0); im.close();
    const area = clipBox(q.b, c.width, c.height, .3), r = await redact(c, q, [...f.objs.filter(z => z !== q), ...await findPeople(c, f.objs, [area], area)]), w = q.b[2]-q.b[0], h = q.b[3]-q.b[1];
    const p = crop(r, clipBox([q.b[0]-w*.15, q.b[1]-h*.1, q.b[2]+w*.15, q.b[3]+h*.2], c.width, c.height)), k = Math.min(632/p.width, 472/p.height);
    x.drawImage(p, i%2*640, (i>>1)*480, p.width*k, p.height*k);
  }
  return out.toDataURL('image/jpeg', .85).split(',')[1];
}
async function finish(ev) {
  const {t, now, kase, why} = ev; if (kase === 'sidewalk' && ev.cand && tooFar(ev.c, ev.box, ev.img.width)) { cut.far++; t.asked = false; delete done['cand' + t.id]; return; }    // ยังไกลไป ถ้าเข้าใกล้กว่านี้ค่อยเก็บใหม่
  const inWin = x => x.t >= now - PRE && x.t <= now + POST;
  let best = t.plates.filter(x => inWin(x) || kase === 'lock' && x.t <= now)     // ตอนแซง ป้ายท้ายเห็นก่อนด้านข้าง
    .sort((a, b) => b.score-a.score)[0]; const looks = t.looks.filter(inWin);
  if (why.includes('ซีดจาง') && best && best.contrast >= FADED) return;            // แค่เบลอชั่วขณะ
  if (why.includes('ไม่พบป้าย')) { if (looks.filter(l => l.found).length > .3*looks.length) return; best = null; }
  if (kase === 'plate' && !ev.must) t.plateSent = true;
  const small = (c, m) => { const k = Math.min(1, m/Math.max(c.width, c.height)), o = canvas(c.width*k, c.height*k); g2(o).drawImage(c, 0, 0, o.width, o.height); return o.toDataURL('image/jpeg', .85).split(',')[1]; };
  const name = `${idTime(now)}_${kase}_${t.id}`, W = ev.img.width, H = ev.img.height, tgt = {b:ev.box, c:ev.c}, near = clipBox(ev.box, W, H, .1), about = kase === 'plate' && !ev.cand;
  const crowd = bike(ev.c) && (looks.some(l => l.crowd) || crowded(ev.c, best ? ev.box : near, ev.rest)); if (crowd) best = null;      // ไม่มีป้ายที่ตัดออกมา ต้องดูจากภาพขยายทั้งคันด้วย จึงเช็กกรอบที่กว้างขึ้น
  const scene = await redact(ev.img, tgt, [...ev.rest, ...await findPeople(ev.img, [tgt, ...ev.rest], [clipBox(ev.box, W, H, .3)])]), forAi = scene;      // ป้ายไม่ต้องปิดแล้ว AI จึงเห็นภาพเดียวกับคน
  const imgs = [small(forAi, 1280), small(crop(forAi, near), 1024)]; if (about && best) imgs.push(small(best.c, 512));
  const [lx, ly, rx, ry] = near, deck = [lx, ly + (ry-ly)*.4, rx, ry];                 // ช่วงใต้ตู้ จุดที่มีตัวล็อก
  if (kase === 'lock') imgs.push(small(crop(forAi, deck), 1600));
  if (kase === 'cargo') { const s = await sequence(ev).catch(e => (logErr('sequence', e), '')); if (s) imgs.push(s); }
  const side = kase === 'lock' ? crop(scene, deck) : null;
  const seq = cfg.clip ? await Promise.all(ring.filter(inWin).map(async f => ({t:f.t, blob:await f.blob, objs:f.objs}))) : null;
  const det = best || {t:now, c:crop(scene, near), p:ev.p}, px = best ? best.w : 0, q = crowd ? 'หลายคันในภาพ ดูป้ายเอง' : !px ? 'ไม่พบป้าย' : px < MIN_PLATE ? 'ป้ายเล็กเกินไป' : 'ขนาดผ่านเกณฑ์';
  const x = g2(scene), tb = clipBox(ev.box, W, H); x.strokeStyle = '#ff2b2b'; x.lineWidth = Math.max(3, W/500); x.strokeRect(tb[0], tb[1], tb[2]-tb[0], tb[3]-tb[1]);
  const place = [cfg.place, dirText(ev.p)].filter(Boolean).join(' ') || 'ยังไม่ระบุสถานที่';
  const k = Math.max(1, 900/det.c.width), big = canvas(det.c.width*k, det.c.height*k), bx = g2(big); bx.imageSmoothingQuality = 'high'; bx.drawImage(det.c, 0, 0, big.width, big.height);
  const items = [
    {event:name, file:'context.jpg', mime:'image/jpeg', data:toJpeg(stamp(scene, [`${thTime(now)}  |  GPS ${gpsText(ev.p)}`, `${place}  |  ${ev.cand ? 'ภาพประกอบการแจ้ง' : CASES[kase]}  |  รอตรวจสอบ`]), now, ev.p)},
    {event:name, file:'detail.jpg', mime:'image/jpeg', data:toJpeg(stamp(big, [`${thTime(det.t)}  |  ป้ายกว้าง ${px} px (${q})`, `GPS ${gpsText(det.p)}`]), det.t, det.p)},
    {event:name, row:{'รหัส':name, 'ประเภท':CASES[kase], 'ที่มา':why, 'สถานะ':'รอตรวจ', 'วันเวลา':thTime(now), 'พิกัด':gpsText(ev.p), 'แผนที่':mapUrl(ev.p), 'สถานที่/ทิศทาง':place, 'ทะเบียน':'', 'จังหวัด':'', 'ยี่ห้อ':'', 'รุ่น':'',
      'สีรถ (AI ประมาณ)':guessColor(crop(ev.img, tb)), 'คุณภาพภาพป้าย':`${q} (${px} px)`, 'ผู้ตรวจ':'', 'หน่วยงาน':AGENCY(kase)}}];
  if (side) items.splice(2, 0, {event:name, file:'side.jpg', mime:'image/jpeg', data:toJpeg(stamp(side, [`${thTime(now)}  |  ภาพขยายจุดล็อกตู้`, `GPS ${gpsText(ev.p)}`]), now, ev.p)});
  const it = {judge:true, event:name, kase, id:t.id, at:now, p:ev.p, must:!!ev.must, local:!!ev.local, hint:ev.hint || '', cand:!!ev.cand, crowd, imgs, plate:crowd ? '' : best ? small(best.c, 512) : small(crop(scene, near), 1024), seq, then:items};
  let rec = [it]; if (!cfg.aiOn) { rec = ev.cand && !ev.local ? [] : items; if (rec.length) await addClip(it, name); }
  await tx('readwrite', s => { let r = s.count(); rec.forEach(i => r = s.add(i)); return r; });
  if (!ev.cand) toast('เก็บแล้ว กำลังส่ง Drive'); flush();
}

// ---------- วนทำงาน ----------
let frame = null, last = [], ring = [], ringAt = 0;
async function step() {
  if (!v.videoWidth || document.hidden) return;
  if (!frame || frame.width !== v.videoWidth || frame.height !== v.videoHeight) frame = canvas(v.videoWidth, v.videoHeight);
  const t0 = performance.now(), now = Date.now(), W = frame.width, H = frame.height; g2(frame).drawImage(v, 0, 0); const t1 = performance.now();
  const objs = last = await detectObjects(frame); track(objs, now); learnHorizon(objs, W, H); ms.draw = ms.draw*.9 + .1*(t1-t0); ms.det = ms.det*.9 + .1*(performance.now()-t1);   // วัดเวลาแต่ละช่วง ลง log สถานะ
  if (cfg.clip && now - ringAt > 480) {       // ภาพย้อนหลัง 14 วินาที อยู่ในหน่วยความจำ
    ringAt = now; const k = Math.min(1, 1280/W), c = canvas(W*k, H*k); g2(c).drawImage(frame, 0, 0, c.width, c.height);
    ring.push({t:now, blob:new Promise(ok => c.toBlob(ok, 'image/jpeg', .8)), objs:objs.map(q => ({id:q.t?.id, c:q.c, b:q.b.map(z => z*k)}))}); ring = ring.filter(f => now - f.t < 15000);
  }
  const main = mainCar(W), near = t => t.b[2]-t.b[0] > (bike(t.c) ? NEAR_BIKE : NEAR)*W && t.b[0] > 5 && t.b[2] < W-5 && t.b[3] < H-5;
  const look = new Set(pending.map(e => e.t).filter(t => t.seen === now)); if (main && main.seen === now) look.add(main);
  if (cfg.auto) tracks.filter(t => t.seen === now && near(t)).sort((a, b) => (b.b[2]-b.b[0]) - (a.b[2]-a.b[0])).slice(0, 3).forEach(t => look.add(t));
  objs.forEach(q => { if (q.t) q.t.c = q.c; });
  if (cfg.cand && waiting < 80) {            // คิวยาวเกินไป (เน็ตหลุดนาน) ให้หยุดคัดเพิ่ม
    const side = tracks.filter(t => t.seen === now && !t.asked && (t.b[2]-t.b[0]) > (t.c === 3 ? .025 : .06)*W && t.b[3] < H*.97);
    if (side.length && now - roadAt > (side.some(t => t.walk === 1 && bike(t.c)) ? 400 : side.some(t => t.walk === 1) ? 1000 : side.some(t => bike(t.c)) ? 1500 : 3000)) {      // ปกติดูทุก 3 วิ ถ้าเจอคันน่าสงสัยค่อยดูซ้ำเร็ว
      roadAt = now; const f = await roadMap(frame);
      for (const t of side) { const [sw, rd] = f(t.b); t.walk = walkNext(t.walk, sw, rd); }   // มอเตอร์ไซค์สวนมาบนทางเท้าผ่านไปใน 2-3 วินาที (31 ธ.ค. 10:37) จึงดูซ้ำในภาพถัดไปทันที
    }
    tracks.filter(t => t.walk > 0 && t.seen === now).slice(0, 2).forEach(t => look.add(t));
    // รถริมทาง: เริ่มหาป้ายตั้งแต่ตอนเข้าใกล้ ไม่รอให้ยืนยันว่าอยู่บนทางเท้าก่อน (29 ธ.ค. เคสทางเท้าไม่พบป้ายทุกเรื่อง เพราะเริ่มหาช้าจนรถผ่านไปแล้ว)
    side.filter(t => t.walk !== 0).sort((a, b) => (b.b[2]-b.b[0]) - (a.b[2]-a.b[0])).slice(0, 2).forEach(t => look.add(t));
    tracks.filter(t => t.seen === now && (t.c === 7 || t.c === 5) && t.b[2]-t.b[0] > .12*W).slice(0, 2).forEach(t => look.add(t));
  }
  // ภาพหลักฐาน: ระหว่างรอ ถ้ารถเป้าหมายใหญ่ขึ้น (เข้าใกล้) และยังอยู่ในภาพทั้งคัน ใช้ภาพนี้แทน (29 ธ.ค. รถบนทางเท้าถูกเก็บตอนยังไกล เหลือกว้างแค่ 300 จุด)
  pending.forEach(e => { const b = e.t.b; if (e.t.seen !== now || b[2]-b[0] < 1.15*(e.box[2]-e.box[0]) || b[0] < 5 || b[2] > W-5 || b[3] > H-5) return;
    const c = canvas(W, H); g2(c).drawImage(frame, 0, 0); Object.assign(e, {img:c, box:b.slice(), c:e.t.c, p:here() || e.p, rest:objs.filter(q => q.t !== e.t).map(q => ({b:q.b, c:q.c}))}); });
  // หาป้ายทีละคันต่อภาพ (2 คันถ้ากำลังเก็บหลักฐาน) คันที่กำลังเก็บได้ก่อน แล้วคันที่ไม่ได้ดูนานสุด: เดิมดูทุกคันทุกภาพ กินเวลา AI 22-67%
  const held = new Set(pending.map(e => e.t)), turn = [...look].filter(t => now - (t.lookAt || 0) >= 800).sort((a, b) => held.has(b) - held.has(a) || (a.lookAt || 0) - (b.lookAt || 0));
  for (const t of turn.slice(0, held.size ? 2 : 1)) { t.lookAt = now; await lookPlate(frame, t, objs, now); }
  for (const t of look) {
    // เห็นด้านข้างรถบรรทุก: ถามเรื่องล็อกตู้ 1 ครั้งต่อคัน ถ้าเคยถามจากท้ายรถแล้ว รับเฉพาะเรื่องล็อก
    const tw = t.b[2]-t.b[0];
    const real = (t.s ?? 1) >= SURE_BIG;
    if (cfg.cand && cfg.aiOn && !t.askedSide && sideOn(t.c, t.b) && tw > .3*W && (real || cutOnce(t, 'weak')) && (tall(t.b, H) || cutOnce(t, 'low'))) {
      const only = !!t.asked; t.asked = t.askedSide = true;
      trigger(frame, objs, t, 'lock', 'AI คัดรถ', now, {cand:true, hint:only ? 'truck side lock only' : 'truck side'});
    }
    if (cfg.cand && !t.asked) {
      t.since ||= now; const wide = t.b[2]-t.b[0], big = (t.c === 7 || t.c === 5) && wide > .12*W, lead = t === main && wide > NEAR*W && near(t);
      if (t.walk >= 2 && (t.s ?? 1) >= (bike(t.c) ? SURE_BIKE : SURE_CAR)) { t.asked = true; if (!sameSpot(t, here(), now)) trigger(frame, objs, t, 'sidewalk', 'AI ในเครื่อง: รถอยู่บนทางเท้า', now, {cand:true, local:true, hint:'sidewalk'}); }
      else if (cfg.aiOn && (big && real || !big && lead && withUs(t, here(), now)) && now - t.since > 2500) { t.asked = true; trigger(frame, objs, t, big ? 'cargo' : 'light', 'AI คัดรถ', now, {cand:true, hint:big ? 'truck' : 'lead vehicle'}); }
    }
    if (!cfg.auto || !near(t) || t.plateSent || stillFor(now) > 120000) continue;      // รถเราจอดเกิน 2 นาที (นานกว่าติดไฟแดง) ไม่ตรวจเรื่องป้าย
    if (carSide(t.c, t.b)) { t.first = 0; t.near = 0; continue; }      // หันท้ายมาเมื่อไรค่อยเริ่มนับใหม่
    t.first ||= now; t.near++;
    const L = t.looks.filter(l => l.t >= t.first);
    // มอเตอร์ไซค์: ตรวจเฉพาะคันที่วิ่งไปทางเดียวกับเราและเห็นท้ายรถ เพราะด้านหน้าและด้านข้างไม่มีป้ายอยู่แล้ว
    if (bike(t.c) && (!withUs(t, here(), now) || t.b[2]-t.b[0] > 1.1*(t.b[3]-t.b[1]))) continue;
    if (t.near >= (bike(t.c) ? 5 : 8) && L.length >= 5 && now - t.first >= 2000) {
      const w = plateWhy(L); if (w) trigger(frame, objs, t, 'plate', w, now, {local:true});
    }
  }
  const ready = pending.filter(e => now >= e.now + POST); pending = pending.filter(e => !ready.includes(e));
  await liveShot(frame, objs, now).catch(e => logErr('ภาพตรวจ', e));
  ready.forEach(e => finish(e).catch(err => { toast('บันทึกไม่สำเร็จ: ' + err.message); logErr('finish', err); }));
  draw(main);
}
function draw(main) {
  if ($('dim').style.display === 'flex') return;
  o.width = 960; o.height = Math.round(960*frame.height/frame.width); const x = o.getContext('2d'), k = 960/frame.width;
  last.forEach(q => { if (!q.t) return; x.strokeStyle = q.t === main ? '#ff3b3b' : '#4be08a'; x.lineWidth = q.t === main ? 4 : 2; x.strokeRect(q.b[0]*k, q.b[1]*k, (q.b[2]-q.b[0])*k, (q.b[3]-q.b[1])*k); });
}
async function loop() {
  startedAt = Date.now(); heat = heatNew(); act = actNew(); see = seeNew();
  while (running) {
    if (clipPause) { await new Promise(r => setTimeout(r, 200)); continue; }
    const t = performance.now();
    try { await step(); } catch (e) { logErr('step', e); toast('ประมวลผลผิดพลาด: ' + e.message); await new Promise(r => setTimeout(r, 1000)); }
    const dt = performance.now() - t; await new Promise(r => setTimeout(r, Math.max((slow ? .8 : REST)*dt, (slow ? 900 : FRAME_GAP) - dt)));      // พักอย่างน้อย 40% ของเวลาที่ใช้ ให้เครื่องคลายร้อน
    fps = fps*.8 + .2*1000/(performance.now() - t); ms.all = ms.all*.9 + .1*dt; heatLoop(dt, performance.now() - t); act.loops++;
  }
}
let why = '';
function showStatus(msg) {
  if (msg) why = msg; if (running) why = '';
  $('s1').textContent = running ? 'กำลังทำงาน' : why || 'หยุดอยู่';
  $('s2').textContent = (running ? `${fps.toFixed(1)} ภาพ/วิ ${engine} · ${v.videoWidth}x${v.videoHeight} · ${here() ? 'GPS พร้อม' : 'ไม่มี GPS'} · ` : '') + (waiting ? `รอส่ง ${waiting} ไฟล์` : 'ส่งครบแล้ว') + (sendErr ? ` · ${sendErr}` : '') + (cfg.cand ? (cfg.aiOn ? ` · AI ตรวจ ${judged} พบ ${judgeHit}` : ' · ยังไม่ได้ใส่กุญแจ AI') : '');
  $('s2').textContent += cfg.loop ? ` · บันทึกวน ${(loopSize()/1e9).toFixed(1)}/${cfg.gb} GB${loopErr ? ' · ' + loopErr : ''}` : '';
  $('bKeep').disabled = !running;
  $('dimState').textContent = running ? 'กล้องกำลังบันทึก' : why || 'กล้องหยุดแล้ว';
  $('dimInfo').textContent = loopErr || waiting ? `รอส่ง ${waiting} ไฟล์` : '';
  $('bSend').textContent = sendRest() ? '▶ เปิดกล้อง' : '⬆ ส่งภาพ';
  if (sendRest()) { const [a, b] = sendText(); $('s1').textContent = $('dimState').textContent = a; $('s2').textContent = $('dimInfo').textContent = b; }
  document.querySelectorAll('#marks button').forEach(b => b.disabled = !running);
}
const powerOk = () => !cfg.charge || !battery || battery.charging;
// ปุ่มบนจอ: สลับว่าต้องเสียบสายชาร์จถึงทำงานไหม ระหว่างเดินทางจะได้ใช้สายชาร์จอย่างอื่น
const powLabel = () => { $('bPow').textContent = cfg.charge ? '🔌 ชาร์จ' : '🔋 แบต'; };
let starting = false;
// ตั้งกล้องให้คมที่ถนนข้างหน้า: โฟกัส วัดแสง และสมดุลสีแบบต่อเนื่อง โดยเล็งกลางภาพ ไม่ใช่คอนโซลด้านล่างหรือท้องฟ้า
// ตั้งทีละค่า เครื่องไหนไม่รองรับค่าใดก็ข้ามไป แล้วบันทึกค่าที่ได้จริงลง Log เพื่อตรวจทีหลัง
async function tuneCamera(tr, cap) {
  const want = [], sup = navigator.mediaDevices.getSupportedConstraints?.() || {};
  for (const k of ['focusMode', 'exposureMode', 'whiteBalanceMode']) if (cap[k]?.includes('continuous')) want.push({[k]: 'continuous'});
  if (sup.pointsOfInterest) want.push({pointsOfInterest: [{x: .5, y: .45}]});
  for (const c of want) await tr.applyConstraints({advanced: [c]}).catch(e => logErr('กล้อง ' + Object.keys(c)[0], e));
  const g = tr.getSettings?.() || {};
  logErr('ข้อมูลกล้อง', JSON.stringify({w: g.width, h: g.height, fps: g.frameRate, focus: g.focusMode, exposure: g.exposureMode, zoom: g.zoom, poi: !!sup.pointsOfInterest, can: Object.keys(cap).join(' ')}));
}
async function start() {
  if (running || starting || document.hidden || !powerOk()) return; starting = true; if (parked) { logErr('จอดพัก', JSON.stringify({on:false, min:Math.round((Date.now() - parkedAt)/60000), batt:battPct()})); parked = sendNow = false; lock?.release().catch(() => {}); }
  if (still) still.t = Date.now();
  try {
    if (!vehicle || !plateModel || !roadModel) { showStatus('กำลังโหลด AI ครั้งแรกอาจนาน'); await loadModels(); }
    const h = +cfg.res;
    stream = await navigator.mediaDevices.getUserMedia({audio:false, video:{facingMode:{ideal:'environment'}, width:{ideal:h*16/9}, height:{ideal:h}, frameRate:{ideal:30}}});
    const tr = stream.getVideoTracks()[0], cap = tr.getCapabilities?.() || {};
    if (cap.zoom) await tr.applyConstraints({advanced:[{zoom:Math.min(cap.zoom.max, Math.max(cap.zoom.min, +cfg.zoom))}]}).catch(() => {});
    await tuneCamera(tr, cap);
    tr.onended = () => { stop('กล้องถูกแอปอื่นใช้อยู่'); setTimeout(start, 3000); };
    v.srcObject = stream; await v.play(); running = true;
    lock = await navigator.wakeLock?.request('screen').catch(() => null); recStart(); loop(); showStatus(); logErr('กล้องเริ่ม', JSON.stringify({batt:battPct(), plug:!!battery?.charging, res:cfg.res, needCharge:cfg.charge, loop:cfg.loop, clip:cfg.clip}));
  } catch (e) { stop(e.name === 'NotAllowedError' ? 'ต้องอนุญาตให้ใช้กล้องก่อน' : 'เปิดกล้องไม่ได้: ' + e.message); }
  starting = false;
}
function stop(msg) {
  if (running) { powerLog(); logErr('กล้องหยุด', JSON.stringify({why:msg || 'บันทึกการตั้งค่า', min:Math.round((Date.now() - startedAt)/60000), batt:battPct()})); }
  running = false; recRotate(false); stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); stream = null; lock?.release().catch(() => {}); lock = null;
  pending.splice(0).forEach(e => finish(e).catch(err => logErr('finish', err))); showStatus(msg);
}
let powerTimer;
function onPower() {
  clearTimeout(powerTimer); if (parked && (sendNow || !battery?.charging)) return;      // ดับเครื่องตอนจอด ไม่ต้องปลุก แต่ถ้าไฟชาร์จมา แปลว่าสตาร์ตรถแล้ว
  if (powerOk()) start(); else powerTimer = setTimeout(() => { stop('ปิดกล้องแล้ว เพราะไฟชาร์จดับ'); dim(true); }, 15000);   // กันไฟตกชั่วขณะตอนสตาร์ต
}
document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return stop('พักไว้ เพราะแอปไม่ได้อยู่บนจอ');
  if (!sendRest()) return start();
  dim(true); lock = await navigator.wakeLock?.request('screen').catch(() => null); backShots();      // ออกจากแอปแล้วกลับมาระหว่างส่งภาพ ส่งต่อ ไม่เปิดกล้อง
});

// ---------- ปุ่ม ----------
// เลขรุ่นที่ติดตั้งอยู่จริงในเครื่อง (ชื่อแคชของ sw.js) ไว้ดูว่าอัปเดตแล้วหรือยัง
async function showVer() { try { const v = (await caches.keys()).filter(k => /^dashcam-v\d+$/.test(k)).sort((a, b) => +b.slice(9) - +a.slice(9))[0] || ''; document.querySelectorAll('.ver').forEach(e => e.textContent = v.replace('dashcam-', '')); } catch {} }
// ขอบขาวแดง (พักไว้ ปุ่มถูกปิดใน index.html เพราะยังไม่พบส่วนแบ่ง): รถที่จอดอยู่ริมซ้ายมักไม่ใช่คันหน้า จึงเลือกคันใหญ่สุดที่เพิ่งเห็นในครึ่งซ้ายของภาพ
const leftCar = W => tracks.filter(t => Date.now() - t.seen < 1500 && (t.b[0] + t.b[2])/2 < W/2).sort((a, b) => (b.b[2]-b.b[0]) - (a.b[2]-a.b[0]))[0];
$('marks').onclick = e => { const k = e.target.dataset.case; if (!k || !frame) return; const t = k === 'redcurb' && leftCar(frame.width) || mainCar(frame.width); t && Date.now() - t.seen < 1500 ? trigger(frame, last, t, k, 'คนกดบันทึก', Date.now(), {must:true}) : toast('ยังไม่เห็นรถในภาพ'); };
$('cam').onclick = e => { if (!frame) return; const r = $('cam').getBoundingClientRect(), k = Math.min(r.width/frame.width, r.height/frame.height), x = (e.clientX - (r.width - frame.width*k)/2)/k, y = (e.clientY - (r.height - frame.height*k)/2)/k;
  picked = tracks.filter(t => x >= t.b[0] && x <= t.b[2] && y >= t.b[1] && y <= t.b[3]).sort((a, b) => (a.b[2]-a.b[0]) - (b.b[2]-b.b[0]))[0] || null; };
$('bKeep').onclick = () => saveMoment('keep', 'คนกดบันทึก');
// ---------- ย้อนดู ----------
let view = [], cur = -1, viewUrl = '';
async function show(i) {
  if (i < 0 || i >= view.length) return; cur = i; const x = view[i];
  try { const f = await (await (await loopDir()).getFileHandle(x.n)).getFile(); URL.revokeObjectURL(viewUrl); viewUrl = URL.createObjectURL(f); $('pv').src = viewUrl; $('pv').play().catch(() => {}); $('pt').textContent = thTime(x.t0) + (locks.has(x.n) ? ' · ล็อกไว้' : ''); $('pl').textContent = locks.has(x.n) ? 'ปลดล็อก' : 'ล็อก'; $('pr').value = i; } catch { $('pt').textContent = 'คลิปนี้ถูกลบแล้ว'; }
}
$('bView').onclick = () => { view = loopIdx.slice(); $('play').style.display = 'block'; $('pr').max = Math.max(0, view.length-1); if (view.length) show(view.length-1); else $('pt').textContent = 'ยังไม่มีคลิป'; };
$('pv').onended = () => show(cur+1); $('pr').onchange = e => show(+e.target.value); $('pb').onclick = () => show(cur-1); $('pn').onclick = () => show(cur+1);
$('pl').onclick = () => { const x = view[cur]; if (!x) return; locks.has(x.n) ? locks.delete(x.n) : locks.add(x.n); saveLocks(); show(cur); };
$('pd').onclick = () => { const x = view[cur]; if (!x) return; const a = document.createElement('a'); a.href = viewUrl; a.download = `dashcam_${idTime(x.t0)}.${x.n.split('.')[1]}`; a.click(); toast('ไฟล์นี้ไม่ได้เบลอ ห้ามเผยแพร่'); };
$('px').onclick = () => { $('pv').pause(); $('play').style.display = 'none'; };
const dim = on => $('dim').style.display = on ? 'flex' : 'none';
$('bDim').onclick = () => dim(true); $('dim').onclick = () => { dim(false); if (parked && !sendNow) wake(); };
$('bSend').onclick = sendMode;
addEventListener('pointerdown', () => lastTouch = Date.now());
setInterval(() => { showStatus(); if (running && Date.now() - lastTouch > 60000 || sendRest() && Date.now() - lastTouch > 20000) dim(true); }, 1000);
const F = $('f');
function readForm() { for (const k in DEF) { const e = F.elements[k]; if (e) cfg[k] = e.type === 'checkbox' ? e.checked : e.value.trim(); } localStorage.cfg = JSON.stringify(cfg); }
function openSettings() { for (const k in DEF) { const e = F.elements[k]; if (!e) continue; e.type === 'checkbox' ? e.checked = cfg[k] : e.value = cfg[k]; } showLog(); $('set').style.display = 'block'; }
function showLog() { $('errN').textContent = errLog.length; $('errOut').textContent = errLog.slice().reverse().map(x => `${x.at} [${x.where}]${x.n > 1 ? ' x' + x.n : ''}${x.sent ? '' : ' (ยังไม่ส่ง)'}\n${x.msg}`).join('\n\n') || 'ยังไม่มีข้อผิดพลาด'; }
$('bErrClr').onclick = () => { errLog = []; localStorage.errlog = '[]'; showLog(); };
$('bSet').onclick = openSettings;
$('bPow').onclick = () => { cfg.charge = !cfg.charge; localStorage.cfg = JSON.stringify(cfg); powLabel();
  toast(cfg.charge ? 'ต้องเสียบสายชาร์จ: ถอดสายแล้วกล้องปิดเองใน 15 วินาที' : 'ใช้แบตได้: กล้องทำงานต่อแม้ไม่เสียบสาย ปิดแอปเองเมื่อเลิกใช้'); onPower(); };
F.onsubmit = e => { e.preventDefault(); readForm(); powLabel(); $('set').style.display = 'none'; navigator.storage?.persist?.(); startGps(); stop(); if (!powerOk()) showStatus('พักไว้ เพราะไม่ได้ชาร์จ เสียบสายชาร์จเพื่อเริ่ม'); start(); flush(); if (cfg.url) post({test:true}).then(r => setAi(r.ai)).catch(() => {}); };
// ส่งค่าเชื่อมต่อให้แอป native ในเครื่องเดียวกันเท่านั้น (ระบุชื่อแพ็กเกจ แอปอื่นรับไม่ได้) ไม่ออกอินเทอร์เน็ต และแอปปลายทางถามยืนยันก่อนรับ
const apkLink = c => 'intent://setup?' + new URLSearchParams({url:c.url, key:c.key, place:c.place || ''}) + '#Intent;scheme=dashcam;package=th.s23.dashcam;end';
$('bApk').onclick = () => { readForm(); if (!cfg.url || !cfg.key) { toast('ยังไม่มีลิงก์หรือรหัสในเครื่องนี้'); return; } location.href = apkLink(cfg); };
$('bWipe').onclick = async () => { if (!confirm('ลบคลิปและรายการที่รอส่งทั้งหมดในมือถือ? กู้คืนไม่ได้')) return; await wipeAll(); $('testOut').textContent = 'ลบข้อมูลในมือถือแล้ว'; };
$('bTest').onclick = async () => { readForm(); $('testOut').textContent = 'กำลังทดสอบ...'; try { const r = await post({test:true}); setAi(r.ai); $('testOut').textContent = 'เชื่อมต่อ Drive สำเร็จ' + (r.ai ? ' และ AI อ่านภาพพร้อมใช้' : ' แต่ยังไม่ได้ใส่ GEMINI_KEY'); } catch (e) { $('testOut').textContent = 'ยังเชื่อมต่อไม่ได้: ' + (e.name === 'TypeError' ? 'ตรวจลิงก์ หรือการตั้งค่า "ทุกคน" ตอน Deploy' : e.message); } };

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  showVer(); navigator.serviceWorker?.addEventListener('controllerchange', () => setTimeout(showVer, 1500));
  battery = await navigator.getBattery?.().catch(() => null) || null; battery?.addEventListener('chargingchange', onPower);
  await loopLoad(); await loopExpire(); showStatus(); flush();
  if (!localStorage.cfg || !cfg.pdpa) return openSettings();
  powLabel(); startGps(); if (!powerOk()) showStatus('พักไว้ เพราะไม่ได้ชาร์จ เสียบสายชาร์จเพื่อเริ่ม'); start();
})();
