'use strict';
const panels = [...document.querySelectorAll('section')];
let state = null;
let receivedAt = 0;
const formatTemperature = value => typeof value === 'number' && Number.isFinite(value) ? `${value.toFixed(1)}°C` : '--.-°C';
panels.forEach((panel, i) => {
  const heading = panel.querySelector('h2');
  const number = String(i + 1).padStart(2, '0');
  const button = document.createElement('button');
  button.className = 'probe-name'; button.type = 'button';
  button.textContent = heading.textContent;
  button.setAttribute('aria-label', `Rename probe ${number}`);
  button.title = 'Click to rename';
  const input = document.createElement('input');
  input.className = 'name-editor'; input.type = 'text'; input.maxLength = 40;
  input.setAttribute('aria-label', `Probe ${number} name`);
  input.autocomplete = 'off'; input.hidden = true;
  const message = document.createElement('span');
  message.className = 'name-error'; message.setAttribute('role', 'status');
  heading.replaceChildren(button, input, message);
  let saving = false;
  const close = () => { input.hidden = true; button.hidden = false; message.textContent = ''; };
  button.addEventListener('click', () => {
    input.value = state?.probes[i]?.name || button.textContent;
    button.hidden = true; input.hidden = false;
    message.textContent = ''; input.focus(); input.select();
  });
  async function save() {
    if (saving || input.hidden) return;
    saving = true; input.disabled = true; message.textContent = '';
    try {
      const response = await fetch(`/api/probes/${i + 1}/name`, {
        method:'PUT', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({name:input.value}), signal:AbortSignal.timeout(5000)
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Name could not be saved');
      if (state) state.probes[i].name = result.name;
      button.textContent = result.name; button.title = `${result.name} — click to rename`;
      close(); button.focus();
    } catch (error) {
      message.textContent = error.name === 'TimeoutError' || error instanceof TypeError ? 'Could not save. Press Enter to retry.' : error.message;
    } finally { saving = false; input.disabled = false; }
  }
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); save(); }
    if (event.key === 'Escape' && !saving) { event.preventDefault(); close(); button.focus(); }
  });
  input.addEventListener('blur', () => { if (!saving) save(); });
});
function chart(canvas, points, now) {
  const box = canvas.getBoundingClientRect(), ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(box.width * ratio); canvas.height = Math.round(box.height * ratio);
  const ctx = canvas.getContext('2d'); ctx.scale(ratio, ratio);
  const w = box.width, h = box.height, left = 48, right = w - 10, top = 12, bottom = h - 28;
  if (right <= left || bottom <= top) return;
  const start = now - 3600;
  const visible = points.filter(p => p[0] >= start && p[0] <= now);
  const values = visible.filter(p => p[1] !== null).map(p => p[1]);
  const low = 0;
  const high = values.length ? Math.max(10, Math.ceil(Math.max(0, ...values) * 1.12 / 10) * 10) : 100;
  const x = t => left + (t - start) / 3600 * (right - left);
  const y = v => bottom - (v - low) / (high - low) * (bottom - top);
  ctx.font = '11px "Courier New", monospace'; ctx.lineWidth = 1;
  ctx.strokeStyle = '#292929'; ctx.fillStyle = '#888';
  for (const value of [low, (low + high) / 2, high]) {
    const yy = y(value); ctx.beginPath(); ctx.moveTo(left, yy); ctx.lineTo(right, yy); ctx.stroke();
    ctx.textAlign = 'right'; ctx.fillText(value.toFixed(1), left - 7, yy + 4);
  }
  const tickInterval = 15 * 60;
  for (let time = Math.ceil(start / tickInterval) * tickInterval; time <= now; time += tickInterval) {
    const label = new Date(time * 1000).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hour12:false});
    const halfWidth = ctx.measureText(label).width / 2;
    ctx.textAlign = 'center';
    ctx.fillText(label, Math.max(left + halfWidth, Math.min(right - halfWidth, x(time))), h - 7);
  }
  ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip();
  ctx.strokeStyle = '#eee'; ctx.lineWidth = 1.25; ctx.beginPath(); let previous = null;
  for (const point of visible) {
    if (point[1] === null) { previous = null; continue; }
    if (!previous || point[0] - previous[0] >= 15) ctx.moveTo(x(point[0]), y(point[1]));
    else ctx.lineTo(x(point[0]), y(point[1]));
    previous = point;
  }
  ctx.stroke();
  // A lone real observation must be visible without inventing a line segment.
  ctx.fillStyle = '#eee';
  for (let i = 0; i < visible.length; i++) {
    const p = visible[i]; if (p[1] === null) continue;
    const before = visible[i - 1], after = visible[i + 1];
    if ((!before || before[1] === null || p[0] - before[0] >= 15) &&
        (!after || after[1] === null || after[0] - p[0] >= 15)) ctx.fillRect(x(p[0]) - 1, y(p[1]) - 1, 2, 2);
  }
  ctx.restore();
}
function render() {
  const elapsed = (performance.now() - receivedAt) / 1000;
  const online = state && elapsed < 5;
  document.getElementById('connection').textContent = online ? state.status : 'OFFLINE';
  panels.forEach((panel, i) => {
    const probe = state?.probes[i];
    const name = probe?.name || `PROBE ${String(i + 1).padStart(2, '0')}`;
    const button = panel.querySelector('.probe-name');
    button.textContent = name; button.title = `${name} — click to rename`;
    panel.querySelector('canvas').setAttribute('aria-label', `${name} temperature history`);
    panel.querySelector('output').textContent = formatTemperature(online && state.status === 'LIVE' ? probe?.temperatureC : null);
    chart(panel.querySelector('canvas'), probe?.history || [], state ? state.now + elapsed : Date.now() / 1000);
  });
}
async function poll() {
  try {
    const response = await fetch('/api/state', {cache:'no-store', signal:AbortSignal.timeout(4000)});
    if (!response.ok) throw new Error('unavailable');
    state = await response.json(); receivedAt = performance.now();
  } catch { if (state) state.status = 'OFFLINE'; }
  render(); setTimeout(poll, 1000);
}
window.addEventListener('resize', render);
document.addEventListener('visibilitychange', () => {if (!document.hidden) render();});
poll();
