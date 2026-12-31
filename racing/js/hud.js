// In-race HUD drawing: minimap, speedometer with rev counter, standings board.
import { $, fmt, esc } from './util.js';

export class HUD {
  constructor() {
    this.mm = $('minimap').getContext('2d'); this.gc = $('gauge').getContext('2d');
    this.el = { pos: $('pos'), lap: $('lap'), time: $('time'), best: $('best'), speed: $('speedTxt'), gear: $('gear'), nitro: $('nitroFill'),
      center: $('center'), notice: $('notice'), board: $('board'), mode: $('modeTxt'), net: $('netTxt'), fps: $('fpsTxt') };
    this.centerT = 0; this.noticeT = 0; this.frame = 0; this.cache = {};
  }
  set(key, el, value) { if (this.cache[key] !== value) { this.cache[key] = value; el.textContent = value; } }
  setTrack(track) {
    let minX = 1e9, maxX = -1e9, minZ = 1e9, maxZ = -1e9;
    for (const p of track.P) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z); }
    const s = 260 / Math.max(maxX - minX, maxZ - minZ), cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    this.tf = (x, z) => [150 + (x - cx) * s, 150 + (z - cz) * s];
    this.path = new Path2D();
    track.P.forEach((p, i) => { const [x, y] = this.tf(p.x, p.z); i ? this.path.lineTo(x, y) : this.path.moveTo(x, y); });
    this.path.closePath(); this.start = this.tf(track.P[0].x, track.P[0].z);
    this.cache = {};
  }
  showCenter(t, time = 1) { this.el.center.textContent = t; this.el.center.classList.toggle('long', t.length > 9); this.centerT = time; }
  showNotice(t, time = 2) { this.el.notice.textContent = t; this.noticeT = time; }
  update(dt, g) {
    const p = g.player, N = g.track.N; this.frame++;
    const order = g.order;
    const pos = order.indexOf(p) + 1;
    this.el.pos.innerHTML = g.mode === 'time' ? 'TT' : `${pos}<small>/${order.filter(c => !c.eliminated).length}</small>`;
    this.set('lap', this.el.lap, `LAP ${Math.min(g.laps, Math.max(1, p.lap))}/${g.laps}`);
    this.set('time', this.el.time, fmt(Math.max(0, g.raceTime)));
    this.set('best', this.el.best, (g.mode === 'time' && g.targets ? `GOLD ${fmt(g.targets.gold)}  ·  ` : '') + 'BEST ' + fmt(p.bestLap));
    this.speedo(p);
    if (this.frame % 2 === 0) this.drawMap(g);
    if (this.frame % 10 === 0 && g.mode !== 'time') this.drawBoard(order, p, g);
    this.centerT -= dt; this.el.center.style.opacity = this.centerT > 0 ? Math.min(1, this.centerT * 2.5) : 0;
    this.noticeT -= dt; this.el.notice.style.opacity = this.noticeT > 0 ? Math.min(1, this.noticeT * 3) : 0;
  }
  // speed, gear, nitro and rev counter (also used in the city)
  speedo(p) {
    const kmh = Math.round(p.speed * 3.6);
    this.set('spd', this.el.speed, String(kmh));
    this.set('gear', this.el.gear, p.gear < 0 ? 'R' : p.speed < 0.4 && p.input.throttle === 0 ? 'N' : String(p.gear + 1));
    this.el.nitro.style.width = (p.nitro * 100).toFixed(1) + '%';
    this.drawGauge(kmh, p.rpm, p.nitroOn);
  }
  drawBoard(order, p, g) {
    const N = g.track.N, me = order.indexOf(p);
    const rows = order.map((c, i) => ({ c, i })).filter(({ i }) => i < 4 || Math.abs(i - me) <= 1);
    const lead = order[0];
    this.el.board.innerHTML = rows.map(({ c, i }) => {
      let gap = '';
      if (i > 0 && !c.eliminated) {
        if (c.finished && lead.finished) gap = '+' + (c.finishTime - lead.finishTime).toFixed(1) + 's';
        else { const d = lead.progress(N) - c.progress(N); gap = d > N ? '+' + Math.floor(d / N) + 'L' : '+' + Math.round(d * 2) + 'm'; }
      }
      const cls = (c === p ? 'me' : c.friend ? 'friend' : '') + (c.eliminated ? ' out' : '');
      return `<div class="${cls}">${i + 1}. ${esc(c.name)} <span style="opacity:.7">${gap}</span></div>`;
    }).join('');
  }
  drawGauge(kmh, rpm, nitro) {
    const g = this.gc, cx = 200, cy = 190, r = 150, a0 = Math.PI * 0.78, a1 = Math.PI * 2.22;
    g.clearRect(0, 0, 400, 280); g.lineCap = 'round';
    g.beginPath(); g.arc(cx, cy, r, a0, a1); g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 24; g.stroke();
    const k = Math.min(1, rpm / 9000), red = 8200 / 9000;
    g.beginPath(); g.arc(cx, cy, r, a0 + (a1 - a0) * red, a1); g.strokeStyle = 'rgba(255,50,40,.45)'; g.lineWidth = 24; g.stroke();
    const grd = g.createLinearGradient(40, 0, 360, 0); grd.addColorStop(0, '#35ff6a'); grd.addColorStop(0.65, '#ffcf3f'); grd.addColorStop(1, '#ff3b30');
    g.beginPath(); g.arc(cx, cy, r, a0, a0 + (a1 - a0) * k); g.strokeStyle = nitro ? '#6fd0ff' : grd; g.lineWidth = 15; g.stroke();
    g.fillStyle = 'rgba(255,255,255,.75)'; g.font = 'bold 18px Arial'; g.textAlign = 'center'; g.textBaseline = 'middle';
    for (let i = 0; i <= 9; i++) { const a = a0 + (a1 - a0) * i / 9; g.fillText(String(i), cx + Math.cos(a) * (r - 34), cy + Math.sin(a) * (r - 34)); }
  }
  drawMap(gm) {
    const m = this.mm; m.clearRect(0, 0, 300, 300); m.lineJoin = 'round';
    m.strokeStyle = 'rgba(0,0,0,.6)'; m.lineWidth = 16; m.stroke(this.path);
    m.strokeStyle = 'rgba(255,255,255,.88)'; m.lineWidth = 8; m.stroke(this.path);
    m.fillStyle = '#ffcf3f'; m.fillRect(this.start[0] - 6, this.start[1] - 6, 12, 12);
    for (const c of gm.cars) {
      if (!c.visible || c.eliminated) continue;
      const [x, y] = this.tf(c.rx ?? c.pos.x, c.rz ?? c.pos.y);
      m.beginPath(); m.arc(x, y, c === gm.player ? 11 : 8, 0, 7);
      m.fillStyle = c === gm.player ? '#35ff6a' : c.friend ? '#35a8ff' : '#ff3b30'; m.fill(); m.lineWidth = 3; m.strokeStyle = '#000'; m.stroke();
    }
  }
}
