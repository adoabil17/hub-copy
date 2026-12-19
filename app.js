// Logistics Hub front end: plain JavaScript, no libraries.
const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');

/** Escapes text before putting it into HTML. */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// The read-only copy online (built by src/publish.ts): answers come from the unlocked snapshot, nothing can be changed.
const READONLY = !!window.READONLY_DATA;
const READONLY_MSG = 'This is the read-only copy. Open the hub on your Mac to do this.';

function fromSnapshot(method, url) {
  if (method !== 'GET') throw new Error(READONLY_MSG);
  const [pathname, query] = url.split('?');
  if (pathname === '/api/library' && query) { // filters run here, on the saved list
    const f = Object.fromEntries(new URLSearchParams(query));
    const words = (f.q ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    return window.SNAPSHOT['/api/library'].filter((i) => (!f.mode || i.mode === f.mode)
      && (!f.course || i.topics.some((t) => t.course === f.course)) && words.every((w) => i.title.toLowerCase().includes(w)));
  }
  const key = query ? url : pathname; // "/api/library?" (no filters) is the same as "/api/library"
  if (!(key in window.SNAPSHOT)) throw new Error('This part is not in the read-only copy. Open the hub on your Mac.');
  return structuredClone(window.SNAPSHOT[key]);
}

/** Asks for the password, then unlocks the copy (AES-GCM; key from PBKDF2, same settings as src/publish.ts). */
async function unlockCopy() {
  document.body.classList.add('readonly');
  const locked = await (await fetch(window.READONLY_DATA, { cache: 'no-store' })).json();
  const bytes = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const open = async (key) => JSON.parse(new TextDecoder().decode(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(locked.iv) }, key, bytes(locked.data))));
  const remembered = localStorage.getItem('hub-copy-key');
  if (remembered) {
    try {
      window.SNAPSHOT = await open(await crypto.subtle.importKey('raw', bytes(remembered), 'AES-GCM', true, ['decrypt']));
      return;
    } catch {
      localStorage.removeItem('hub-copy-key'); // password changed: ask again
    }
  }
  $('#today').textContent = '';
  $('#usage').textContent = 'Locked';
  view.innerHTML = `<form id="unlock" class="card stack" style="max-width:420px;margin:48px auto">
      <h1>Logistics Hub</h1>
      <p class="sub" style="margin:0">Read-only copy. Enter the password to open it.</p>
      <label class="field">Password<input id="pw" type="password" autocomplete="current-password" required autofocus></label>
      <label class="check"><input id="remember" type="checkbox"> Remember on this device (not on shared computers)</label>
      <div class="row"><button type="submit">Open</button><span id="pw-msg" class="muted" role="status"></span></div>
    </form>`;
  return new Promise((done) => {
    $('#unlock').addEventListener('submit', async (e) => {
      e.preventDefault();
      $('#pw-msg').textContent = 'Opening…';
      try {
        const base = await crypto.subtle.importKey('raw', new TextEncoder().encode($('#pw').value), 'PBKDF2', false, ['deriveKey']);
        const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(locked.salt), iterations: locked.iter },
          base, { name: 'AES-GCM', length: 256 }, true, ['decrypt']);
        window.SNAPSHOT = await open(key);
        if ($('#remember').checked) localStorage.setItem('hub-copy-key', btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey('raw', key)))));
        done();
      } catch {
        $('#pw-msg').textContent = "That password doesn't open this copy.";
        $('#pw').select();
      }
    });
  });
}

async function api(method, url, body) {
  if (READONLY) return fromSnapshot(method, url);
  const res = await fetch(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** A line icon from the sprite in index.html. */
const icon = (name) => `<svg class="i" aria-hidden="true"><use href="#i-${name}"/></svg>`;

// ---------- Sidebar: today's week and AI usage ----------
async function refreshHeader() {
  const [week, usage] = await Promise.all([api('GET', '/api/week'), api('GET', '/api/usage/today')]);
  if (READONLY) {
    const built = new Date(window.SNAPSHOT.__meta.builtAt);
    $('#today').textContent = `${week.week ? `Week ${week.week}` : 'No teaching week'} (when copied)`;
    $('#usage').textContent = `Read-only copy · updated ${built.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}, ${built.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    $('#usage').title = 'Made by the hub on your Mac. Changes, Ask and new briefings happen there.';
    return;
  }
  const day = new Date().toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  $('#today').textContent = `${day} · ${week.week ? `Week ${week.week}${week.setByYou ? ' (set by you)' : ''}` : 'no teaching week'}`;
  const pill = $('#usage');
  pill.textContent = `${usage.calls} AI call${usage.calls === 1 ? '' : 's'} today${usage.sonnet ? ` · ${usage.sonnet} Sonnet` : ''}`;
  pill.className = usage.overLimit ? 'pill warn' : 'pill';
  pill.title = usage.overLimit
    ? `Past your daily number (${usage.warnAt}). Nothing is blocked; this is just a heads-up.`
    : 'AI calls made today through your Claude subscription';
}

// ---------- Recall cards (used on the briefing and the Recall screen) ----------
const GRADE_NAMES = { got: 'Got it', partly: 'Partly', missed: 'Missed' };

function recallCardHtml(c, { done = false, typeBox = false } = {}) {
  return `
    <div class="recall-card" data-id="${c.id}">
      <p class="q">${esc(c.question)}</p>
      ${done ? `<p class="meta row" style="gap:6px">${icon('check')}Reviewed today</p>` : `
        ${typeBox ? '<textarea class="my-answer" rows="2" aria-label="Your answer (optional, not saved)" placeholder="Your answer (optional, not saved)"></textarea>' : ''}
        <div class="row" style="margin-top:8px"><button type="button" class="ghost show-answer">Show answer</button></div>
        <div class="answer" hidden></div>`}
    </div>`;
}

function bindRecall(root, onGraded) {
  root.querySelectorAll('.recall-card').forEach((el) => {
    const btn = $('.show-answer', el);
    if (!btn) return;
    btn.addEventListener('click', async () => {
      const a = await api('GET', `/api/recall/${el.dataset.id}/answer`);
      btn.parentElement.hidden = true;
      const box = $('.answer', el);
      box.hidden = false;
      box.innerHTML = `
        <p class="meta" style="margin:0 0 4px">${a.label === 'AI-generated' ? '<span class="tag ai">AI-generated</span>' : 'From the source'}</p>
        <p style="margin:0">${esc(a.answer).replace(/\n\n/g, '<br><br>')}</p>
        <p class="meta" style="margin:8px 0 12px">${a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">${esc(a.sourceTitle)}</a>` : esc(a.sourceTitle)}</p>
        <div class="row">${Object.entries(GRADE_NAMES).map(([g, n]) => `<button type="button" class="ghost grade" data-grade="${g}">${n}</button>`).join('')}
          <span class="meta grade-msg" role="status"></span></div>`;
      box.querySelectorAll('.grade').forEach((gb) => gb.addEventListener('click', async () => {
        const r = await api('POST', `/api/recall/${el.dataset.id}/grade`, { grade: gb.dataset.grade });
        box.querySelectorAll('.grade').forEach((x) => (x.disabled = true));
        $('.grade-msg', box).textContent = `${GRADE_NAMES[gb.dataset.grade]}. Next review in ${r.days} day${r.days === 1 ? '' : 's'} (box ${r.box} of 5)`;
        onGraded?.();
      }));
    });
  });
}

// ---------- Home: the daily briefing ----------
const plural = (n, w) => `${n.toLocaleString('en-GB')} ${w}${n === 1 ? '' : 's'}`;

/** The week gauge: a half disc like the logo's, filling navy → cyan from week 1 to the last syllabus week. */
function weekGauge(week) {
  const r = 76, cx = 84, cy = 14, w = 168;
  const p = week.week && week.lastWeek ? Math.min(1, week.week / week.lastWeek) : 0;
  const pt = (t) => [cx - r * Math.cos(Math.PI * t), cy + r * Math.sin(Math.PI * t)].map((v) => v.toFixed(2)).join(' ');
  const fill = p > 0 ? `<path d="M ${cx} ${cy} L ${pt(0)} A ${r} ${r} 0 0 0 ${pt(p)} Z" fill="url(#g-week)"/>` : '';
  const caption = week.week
    ? `Week ${week.week}${week.lastWeek ? ` of ${week.lastWeek}` : ''}${week.setByYou ? ' · set by you' : ''}`
    : 'No teaching week';
  return `
    <div class="gauge" role="img" aria-label="${esc(caption)}">
      <svg width="${w + 12}" height="${cy + r + 4}" viewBox="-12 0 ${w + 12} ${cy + r + 4}">
        <defs><linearGradient id="g-week" x1="0" y1="1" x2="1" y2="0">
          <stop offset="0" stop-color="#0a1466"/><stop offset=".55" stop-color="#1d4f8c"/><stop offset="1" stop-color="#33fff8"/>
        </linearGradient></defs>
        <path d="M ${pt(0)} A ${r} ${r} 0 0 0 ${pt(1)} Z" style="fill:var(--soft)"/>
        ${fill}
        <path d="M ${cx - r - 10} ${cy} A ${r + 10} ${r + 10} 0 0 0 ${cx - (r + 10) * Math.cos(Math.PI * .42)} ${cy + (r + 10) * Math.sin(Math.PI * .42)}"
              fill="none" style="stroke:var(--accent)" stroke-width="2" stroke-linecap="round"/>
      </svg>
      <span class="num">${esc(caption)}</span>
    </div>`;
}

const TIER_LABEL = { A: 'A · peer-reviewed', B: 'B · institutional', C: 'C · market signal' };
const MODE_LABEL = { air: 'Air', maritime: 'Maritime', 'supply chain': 'Supply chain' };
const JUNK_REASONS = ['off-topic', 'shallow', 'not credible', 'repeated'];

function itemCard(i) {
  const deep = i.kind === 'deep';
  const badges = i.tier
    ? `<span class="tag tier-${i.tier}">${TIER_LABEL[i.tier]}</span> <span class="tag">${esc(MODE_LABEL[i.mode] ?? '')}</span> `
    : `${esc(i.trust)} · `; // briefings built before 6 Dec 2026 have no tier
  const field = (label, text) => (text ? `<dt>${label}</dt><dd>${esc(text)}</dd>` : '');
  return `
    <article class="card item${deep ? ' deep' : ''}" data-id="${i.id}">
      <div class="meta">${badges}${esc(i.source)}${i.published ? ` · <span class="num">${esc(i.published)}</span>` : ''} · ${esc(i.textLevel)}
        ${i.slot === 'focus' ? ' <span class="tag on">This week</span>' : ''}</div>
      <h3><a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a></h3>
      <p>${i.aiGenerated ? '<span class="tag ai">AI summary</span><br>' : '<span class="meta">From the source</span><br>'}${i.claim ? '' : esc(i.summary)}</p>
      <dl>${field('Claim', i.claim)}${field('Evidence', i.evidence)}${field('Limitation', i.limitation)}
        ${field('Why it matters for my teaching', i.whyItMatters)}${field('Use it in class', i.useInClass)}
        ${i.fact ? `<dt>From the article</dt><dd class="fact">“${esc(i.fact)}”</dd>` : ''}</dl>
      <p class="reason">Why this item: ${esc(i.reason)}</p>
      <div class="actions">
        <a class="open" href="${esc(i.link)}" target="_blank" rel="noopener">Open article ${icon('open')}</a>
        <span class="fb-msg" role="status"></span>
        <button type="button" class="icon-btn fb" data-kind="keep" aria-label="Keep" title="Keep: good item">${icon('up')}</button>
        <button type="button" class="icon-btn junk" aria-label="Junk" title="Junk: tell me why" aria-expanded="false">${icon('down')}</button>
        <button type="button" class="icon-btn fb" data-kind="save" aria-label="Save" title="Save, with a recall question">${icon('save')}</button>
      </div>
      <div class="junk-reasons" hidden><span class="meta">Junk because it is</span>
        ${JUNK_REASONS.map((r) => `<button type="button" class="ghost small fb" data-kind="junk" data-reason="${r}">${r}</button>`).join('')}</div>
    </article>`;
}

/** Signals under Air / Maritime / Supply chain headings; old briefings (no category) stay one list. */
function signalsHtml(list) {
  const groups = Object.keys(MODE_LABEL).map((m) => [MODE_LABEL[m], list.filter((i) => i.mode === m)]).filter(([, l]) => l.length);
  const other = list.filter((i) => !MODE_LABEL[i.mode]);
  return groups.map(([label, l]) => `<h3 class="group-title">${label}</h3>${l.map(itemCard).join('')}`).join('') + other.map(itemCard).join('');
}

function renderBriefing(r) {
  const b = r.briefing;
  const signals = b.signals ?? b.items ?? [];
  const count = (b.deepRead ? 1 : 0) + signals.length;
  const mins = Math.max(1, Math.round(r.words / 200));
  // The read-only copy shows the day it was made, not the day it is read.
  const day = (READONLY ? new Date(window.SNAPSHOT.__meta.builtAt) : new Date()).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' });
  return `
    <section class="today-panel">
      <div>
        <p class="meta" style="margin:0 0 4px">Today's briefing</p>
        <h1>${esc(day)}</h1>
        <p class="meta num" style="margin:8px 0 0" title="About 200 words a minute">~${mins} min read · ${plural(r.words, 'word')} · ${plural(count, 'item')}</p>
      </div>
      ${weekGauge(r.week)}
    </section>
    ${b.notes.map((n) => `<div class="banner info" role="note">${esc(n)}</div>`).join('')}
    ${b.recall.length ? `<div class="section-title"><h2>Recall</h2><span class="meta">2 min</span></div>
      <section class="card" id="recall-slot">
      ${b.recall.map((c) => recallCardHtml(c, { done: !r.dueIds.includes(c.id) })).join('')}</section>` : ''}
    ${b.deepRead ? `<div class="section-title"><h2>Deep read</h2><span class="meta">Research or institutional</span></div>
      ${itemCard(b.deepRead)}` : ''}
    ${signals.length ? `<div class="section-title"><h2>Signals</h2><span class="meta">Short, with a class link</span></div>
      ${signalsHtml(signals)}` : ''}
    ${b.concept ? `
      <div class="section-title"><h2>Concept of the day</h2><span class="tag ai">AI-generated</span></div>
      <section class="card concept">
        <p class="meta" style="margin:0">${esc(b.concept.courseCode)} · ${esc(b.concept.topic)}</p>
        <h3 style="margin-top:4px">${esc(b.concept.title)}</h3>
        <dl><dt>Simple version</dt><dd>${esc(b.concept.simple)}</dd>
          <dt>Deeper</dt><dd>${esc(b.concept.deeper)}</dd>
          <dt>Logistics example</dt><dd>${esc(b.concept.example)}</dd></dl>
      </section>` : ''}
    <div class="row mac-only" style="margin:24px 0"><button id="rebuild" type="button" class="ghost">Rebuild</button>
      <span class="meta">Reads new items and writes the briefing again (uses AI)</span></div>`;
}

async function renderHome() {
  view.innerHTML = `
    <div id="briefing"><p class="muted">Loading…</p></div>
    <details class="card mac-only"><summary>Library folder and backups</summary>
      <div id="library" class="banner" role="status" style="margin-top:16px">Checking library folder…</div>
      <p id="backup-info">…</p>
      <div class="row"><button id="backup-btn" type="button">Back up now</button><span id="backup-msg" class="muted" role="status"></span></div>
    </details>`;
  const box = $('#briefing');
  const show = async (r) => {
    const [due, week] = await Promise.all([
      r.briefing.recall.length ? api('GET', '/api/recall') : { due: [] }, api('GET', '/api/week'),
    ]);
    r.dueIds = due.due.map((c) => c.id);
    r.week = week;
    box.innerHTML = renderBriefing(r);
    box.classList.add('fade-in');
    bindRecall(box);
    $('#rebuild').addEventListener('click', () => build(true));
    box.querySelectorAll('.junk').forEach((btn) => btn.addEventListener('click', () => {
      const reasons = $('.junk-reasons', btn.closest('.item'));
      reasons.hidden = !reasons.hidden;
      btn.setAttribute('aria-expanded', String(!reasons.hidden));
    }));
    box.querySelectorAll('.fb').forEach((btn) => btn.addEventListener('click', async () => {
      const card = btn.closest('.item');
      const msg = $('.fb-msg', card);
      const { kind, reason } = btn.dataset;
      if (kind === 'save') msg.textContent = 'Saving and writing a recall question…';
      try {
        await api('POST', `/api/items/${card.dataset.id}/feedback`, { kind, reason });
        msg.textContent = { keep: 'Kept', junk: `Junk: ${reason}`, save: 'Saved, recall question tomorrow' }[kind];
        btn.classList.add('on');
        if (kind === 'junk') {
          card.style.opacity = '0.6';
          $('.junk-reasons', card).hidden = true;
        }
        if (kind === 'save') btn.disabled = true;
      } catch (e) {
        msg.textContent = e.message;
      }
    }));
  };
  const build = async (rebuild) => {
    box.innerHTML = `<div class="banner info" role="status">${rebuild ? 'Rebuilding' : 'Building'} today's briefing: reading the news feeds,
      matching items to your courses and writing summaries. This takes about a minute…</div>`;
    try {
      await show(await api('POST', '/api/briefing', { rebuild }));
      refreshHeader();
    } catch (e) {
      box.innerHTML = `<div class="banner bad" role="alert">The briefing could not be built: ${esc(e.message)}</div>
        <button id="retry" type="button">Try again</button>`;
      $('#retry').addEventListener('click', () => build(false));
    }
  };

  const load = async () => {
    const s = await api('GET', '/api/status');
    $('#library').className = `banner ${s.library.ok ? 'ok' : 'bad'}`;
    $('#library').innerHTML = `<span class="row" style="gap:8px">${icon(s.library.ok ? 'check' : 'alert')}${esc(s.library.ok ? `Library folder OK: ${s.library.dir}` : s.library.problem)}</span>`;
    $('#backup-btn').disabled = !s.library.ok;
    $('#backup-info').textContent = s.lastBackup
      ? `Latest backup: ${s.lastBackup} (${s.backupsKept} of ${s.keepLimit} kept)` : 'No backups yet.';
  };
  $('#backup-btn').addEventListener('click', async () => {
    $('#backup-btn').disabled = true;
    $('#backup-msg').textContent = 'Backing up…';
    try {
      $('#backup-msg').textContent = `Saved ${(await api('POST', '/api/backup')).file}`;
    } catch (e) {
      $('#backup-msg').textContent = e.message;
    }
    await load();
  });
  if (READONLY) {
    const cached = await api('GET', '/api/briefing');
    if (cached.briefing) await show(cached);
    else box.innerHTML = '<p class="muted">No briefing in this copy yet. It appears after the hub on your Mac builds one.</p>';
    return;
  }
  load();
  const cached = await api('GET', '/api/briefing');
  if (cached.briefing) await show(cached);
  else await build(false);
}

// ---------- Courses ----------
let regionsCache = [];

async function renderCourses(message) {
  const [{ regions }, semester] = await Promise.all([api('GET', '/api/courses'), api('GET', '/api/settings/semester')]);
  regionsCache = regions;
  const regionOptions = (selected) =>
    regions.map((r) => `<option value="${esc(r.id)}"${r.id === selected ? ' selected' : ''}>${esc(r.name)}</option>`).join('');
  const teachingCount = regions.flatMap((r) => r.courses).filter((c) => c.teachingNow).length;

  view.innerHTML = `
    <h1>Courses &amp; Syllabi</h1>
    <p class="sub">Tick the courses you teach now and upload their syllabi. ${teachingCount} ticked.</p>
    ${message ? `<div class="banner ${message.kind}" role="status">${esc(message.text)}</div>` : ''}
    <section class="card">
      <h2>Semester</h2>
      <div class="row">
        <label for="sem-start">Week 1 started on</label>
        <input type="date" id="sem-start" value="${esc(semester.startDate ?? '')}">
      </div>
      <h3 class="small" style="margin:14px 0 4px">Breaks <span class="muted">(weeks with no teaching; they are skipped when counting weeks)</span></h3>
      <div id="breaks"></div>
      <div class="row" style="margin-top:6px">
        <button type="button" class="ghost" id="add-break">+ Add break</button>
        <button id="sem-save" type="button">Save semester</button>
        <span id="sem-msg" class="small" role="status"></span>
      </div>
      <h3 class="small" style="margin:16px 0 4px">This week</h3>
      <p id="week-now" style="margin:0 0 6px"></p>
      <div class="row">
        <label for="week-pick">Set this week as Week</label>
        <input type="number" id="week-pick" min="1" max="60" style="width:70px" value="${esc(semester.today.week ?? '')}">
        <button id="week-save" type="button">Use this week</button>
        <button id="week-auto" type="button" class="ghost"${semester.chosenBy === 'you' ? '' : ' hidden'}>Back to automatic</button>
      </div>
      <p id="week-preview" class="small muted" role="status" style="margin:4px 0 0"></p>
      <div class="row" style="margin-top:10px">
        <label for="check-date">Check a date</label>
        <input type="date" id="check-date" value="${todayIso()}">
        <strong id="check-result" role="status">…</strong>
      </div>
    </section>
    ${regions.map((r) => `
      <section class="card region">
        <h2>${esc(r.name)}</h2>
        ${r.description ? `<p class="muted small" style="margin:-4px 0 8px">${esc(r.description)}</p>` : ''}
        <table>
          <thead><tr><th>Course</th><th>Teaching now</th><th class="hide-sm">Region</th><th>Syllabus</th></tr></thead>
          <tbody>
          ${r.courses.map((c) => `
            <tr data-code="${esc(c.code)}">
              <td><span class="code">${esc(c.code)}</span> ${esc(c.title)}
                <div class="muted small">Semester ${esc(c.semester ?? '?')}${c.elective ? ' · elective' : ''}</div>
                <div class="topics-slot"></div></td>
              <td><label><input type="checkbox" class="teach"${c.teachingNow ? ' checked' : ''}>
                <span class="tag${c.teachingNow ? ' on' : ''}">${c.teachingNow ? 'Yes' : 'No'}</span></label></td>
              <td class="hide-sm"><select class="region-select" aria-label="Region for ${esc(c.code)}">${regionOptions(c.regionId)}</select></td>
              <td>
                ${c.syllabus
                  ? `<div class="small">Version ${c.syllabus.version} · ${c.syllabus.weeks} weeks · ${c.syllabus.topics} topics</div>
                     <button type="button" class="ghost view-topics">View topics</button>`
                  : '<div class="muted small">No syllabus uploaded</div>'}
                <label class="btn" style="display:inline-block;margin-top:4px">
                  ${c.syllabus ? 'Upload new version' : 'Upload syllabus'}
                  <input type="file" class="upload" hidden accept=".pdf,.docx,.doc,.rtf,.odt,.txt,.md">
                </label>
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </section>`).join('')}`;

  let breaks = semester.breaks.map((b) => ({ ...b }));
  const renderBreaks = () => {
    $('#breaks').innerHTML = breaks.length
      ? breaks.map((b, i) => `
        <div class="row break-row" data-i="${i}" style="margin:4px 0">
          <input type="text" class="b-label" value="${esc(b.label)}" aria-label="Break name" style="width:190px">
          <label>from <input type="date" class="b-from" value="${esc(b.from)}"></label>
          <label>to <input type="date" class="b-to" value="${esc(b.to)}"></label>
          <button type="button" class="icon-btn b-del" aria-label="Remove break">${icon('x')}</button>
        </div>`).join('')
      : '<p class="muted small" style="margin:0">No breaks added.</p>';
  };
  const readBreaks = () => [...view.querySelectorAll('.break-row')].map((r) => ({
    label: $('.b-label', r).value, from: $('.b-from', r).value, to: $('.b-to', r).value,
  }));
  const confirmLine = (sem) => `Saved. Today: ${sem.today.label}. Coming ${sem.nextSunday.pretty}: ${sem.nextSunday.label}.`;
  renderBreaks();
  $('#add-break').addEventListener('click', () => {
    breaks = readBreaks();
    breaks.push({ label: 'Mid-semester break', from: '', to: '' });
    renderBreaks();
  });
  $('#breaks').addEventListener('click', (e) => {
    if (!e.target.closest('.b-del')) return;
    breaks = readBreaks();
    breaks.splice(Number(e.target.closest('.break-row').dataset.i), 1);
    renderBreaks();
  });

  const checkDate = async () => {
    try {
      $('#check-result').textContent = (await api('GET', `/api/week?date=${$('#check-date').value}`)).label;
    } catch (e) {
      $('#check-result').textContent = e.message;
    }
  };
  $('#check-date').addEventListener('change', checkDate);
  $('#sem-save').addEventListener('click', async () => {
    try {
      const r = await api('POST', '/api/settings/semester', { startDate: $('#sem-start').value, breaks: readBreaks() });
      breaks = r.breaks;
      renderBreaks();
      $('#sem-msg').className = 'small';
      $('#sem-msg').textContent = confirmLine(r);
      Object.assign(semester, r);
      weekNow(r);
      await Promise.all([checkDate(), refreshHeader()]);
    } catch (e) {
      $('#sem-msg').className = 'small banner bad';
      $('#sem-msg').textContent = e.message;
    }
  });
  checkDate();

  // ----- Choose the week yourself -----
  const weekNow = (sem) => {
    const w = sem.today.week;
    $('#week-now').innerHTML = !w
      ? esc(sem.today.label)
      : sem.chosenBy === 'you'
        ? `<strong>Week ${w}</strong> <span class="tag on">set by you</span>
           <span class="small muted">(the calendar alone would say ${sem.automaticWeek ? `Week ${sem.automaticWeek}` : 'no teaching week'})</span>`
        : `<strong>Week ${w}</strong> <span class="small muted">(worked out from the start date and breaks)</span>`;
    $('#week-auto').hidden = sem.chosenBy !== 'you';
  };
  const preview = () => {
    const n = Number($('#week-pick').value);
    if (!Number.isInteger(n) || n < 1 || n > 60) { $('#week-preview').textContent = 'Choose a week from 1 to 60.'; return; }
    const autoToday = semester.automaticWeek;
    const autoNext = semester.automaticNextSunday;
    const sunday = semester.nextSunday.pretty;
    const next = autoNext === null ? null : autoToday === null ? n : n + (autoNext - autoToday);
    $('#week-preview').textContent = sunday && semester.nextSunday.date !== todayIso()
      ? `Today: Week ${n} · From ${sunday}: ${next ? `Week ${next}` : 'a break'}. Later weeks count on from there, skipping breaks.`
      : `From today: Week ${n}. Later weeks count on from there, skipping breaks.`;
  };
  const saveWeek = async (week) => {
    try {
      const r = await api('POST', '/api/settings/week', { week });
      Object.assign(semester, r);
      weekNow(r);
      $('#week-preview').textContent = `Saved. Today: ${r.today.label}. Coming ${r.nextSunday.pretty}: ${r.nextSunday.label}. `
        + 'Today\'s briefing will be rebuilt for this week when you open Home.';
      if (r.today.week) $('#week-pick').value = r.today.week;
      await Promise.all([checkDate(), refreshHeader()]);
    } catch (e) {
      $('#week-preview').textContent = e.message;
    }
  };
  weekNow(semester);
  $('#week-pick').addEventListener('input', preview);
  $('#week-save').addEventListener('click', () => saveWeek(Number($('#week-pick').value)));
  $('#week-auto').addEventListener('click', () => saveWeek(null));

  view.querySelectorAll('tr[data-code]').forEach((row) => {
    const code = row.dataset.code;
    $('.teach', row).addEventListener('change', async (e) => {
      await api('POST', `/api/courses/${code}/teaching`, { on: e.target.checked });
      renderCourses();
      refreshHeader();
    });
    $('.region-select', row).addEventListener('change', async (e) => {
      await api('POST', `/api/courses/${code}/region`, { region: e.target.value });
      renderCourses({ kind: 'ok', text: `${code} moved to ${regionsCache.find((r) => r.id === e.target.value).name}.` });
    });
    $('.upload', row).addEventListener('change', (e) => e.target.files[0] && uploadSyllabus(code, e.target.files[0]));
    const viewBtn = $('.view-topics', row);
    if (viewBtn) viewBtn.addEventListener('click', async () => {
      const slot = $('.topics-slot', row);
      if (slot.innerHTML) { slot.innerHTML = ''; return; }
      const s = await api('GET', `/api/courses/${code}/syllabus`);
      slot.innerHTML = `<ul class="weeks-list small">${s.weeks.map((w) =>
        `<li><strong>${w.week ? `Week ${w.week}` : 'No week'}:</strong> ${w.topics.map(esc).join('; ')}</li>`).join('')}</ul>
        <div class="muted small">File: ${esc(s.version?.original_file_path)}</div>`;
    });
  });
}

// ---------- Upload + review ----------
async function uploadSyllabus(code, file) {
  view.innerHTML = `<h1>Reading ${esc(file.name)}…</h1>
    <p class="sub">Reading the text, then asking Claude (Haiku) for a draft of the weeks and topics. This can take up to a minute.</p>`;
  try {
    const res = await fetch(`/api/courses/${code}/syllabus`, {
      method: 'POST', headers: { 'X-Filename': encodeURIComponent(file.name) }, body: file,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    refreshHeader();
    renderReview(code, data);
  } catch (e) {
    renderCourses({ kind: 'bad', text: e.message });
  }
}

function renderReview(code, upload) {
  let weeks = upload.weeks.length ? upload.weeks.map((w) => ({ ...w })) : [{ week: 1, topics: [] }];
  let comparison = upload.comparison;

  view.innerHTML = `
    <h1>Review syllabus: ${esc(code)}</h1>
    <p class="sub">${esc(upload.fileName)}. Nothing is saved until you click Save.</p>
    ${upload.aiGenerated
      ? '<div class="banner warn"><span class="tag ai">AI-generated draft</span> Claude read the file and suggested these weeks and topics. Check them before saving.</div>'
      : `<div class="banner bad">${esc(upload.aiError || 'No draft available.')} Type the weeks and topics below.</div>`}
    ${upload.isUpdate ? '<section class="card"><h2>What changed</h2><div id="diff" class="diff"></div></section>' : ''}
    <section class="card">
      <details id="weeks-details" ${upload.isUpdate ? '' : 'open'}>
        <summary><strong>${upload.isUpdate ? 'Edit all weeks' : 'Weeks and topics'}</strong>
          <span class="muted small">(one topic per line)</span></summary>
        <table style="margin-top:8px"><thead><tr><th>Week</th><th>Topics</th><th></th></tr></thead><tbody id="weeks"></tbody></table>
        <button type="button" class="ghost" id="add-week">+ Add week</button>
      </details>
    </section>
    <div class="row">
      <button type="button" id="save">Save syllabus</button>
      <button type="button" class="ghost" id="cancel">Cancel</button>
      <span id="save-msg" class="muted" role="status"></span>
    </div>`;

  const renderWeeks = () => {
    $('#weeks').innerHTML = weeks.map((w, i) => `
      <tr class="week-row" data-i="${i}">
        <td><input type="number" min="1" max="60" class="wk" value="${esc(w.week)}" aria-label="Week number"></td>
        <td><textarea class="tp" aria-label="Topics for week ${esc(w.week)}">${esc(w.topics.join('\n'))}</textarea></td>
        <td><button type="button" class="icon-btn del" aria-label="Remove week">${icon('x')}</button></td>
      </tr>`).join('');
  };

  const readWeeks = () => [...view.querySelectorAll('.week-row')].map((r) => ({
    week: Number($('.wk', r).value),
    topics: $('.tp', r).value.split('\n').map((t) => t.trim()).filter(Boolean),
  }));

  const renderDiff = () => {
    if (!upload.isUpdate) return;
    const c = comparison;
    const none = !c.added.length && !c.removed.length && !c.moved.length;
    $('#diff').innerHTML = none
      ? `<p class="muted">No changes found: all ${c.unchanged.length} topics are the same.</p>`
      : `<p class="muted small">${c.unchanged.length} topics unchanged (not listed). Untick anything you don't want to apply.</p>
        ${c.added.length ? `<h3 class="small">New topics</h3><ul>${c.added.map((t) =>
          `<li><label><input type="checkbox" class="ok-add" data-name="${esc(t.name)}" checked> Add “${esc(t.name)}” (week ${t.week})</label></li>`).join('')}</ul>` : ''}
        ${c.removed.length ? `<h3 class="small">No longer in the syllabus</h3><ul>${c.removed.map((t) =>
          `<li><label><input type="checkbox" class="ok-remove" data-id="${t.id}" checked> Archive “${esc(t.name)}” (was week ${esc(t.week ?? '-')})</label></li>`).join('')}</ul>` : ''}
        ${c.moved.length ? `<h3 class="small">Moved to another week</h3><ul>${c.moved.map((t) =>
          `<li>“${esc(t.name)}”: week ${esc(t.week ?? '-')} → ${t.toWeek}</li>`).join('')}</ul>` : ''}`;
  };

  let timer;
  const recompare = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      weeks = readWeeks();
      if (upload.isUpdate) {
        comparison = await api('POST', `/api/courses/${code}/compare`, { weeks });
        renderDiff();
      }
    }, 400);
  };

  renderWeeks();
  renderDiff();
  $('#weeks').addEventListener('input', recompare);
  $('#weeks').addEventListener('click', (e) => {
    if (!e.target.closest('.del')) return;
    weeks = readWeeks();
    weeks.splice(Number(e.target.closest('tr').dataset.i), 1);
    renderWeeks();
    recompare();
  });
  $('#add-week').addEventListener('click', () => {
    weeks = readWeeks();
    weeks.push({ week: (weeks.at(-1)?.week ?? 0) + 1, topics: [] });
    renderWeeks();
  });
  $('#cancel').addEventListener('click', async () => {
    await api('POST', `/api/pending/${upload.pendingId}/cancel`).catch(() => {});
    renderCourses({ kind: 'info', text: 'Upload cancelled. Nothing was saved.' });
  });
  $('#save').addEventListener('click', async () => {
    $('#save').disabled = true;
    $('#save-msg').textContent = 'Saving…';
    try {
      const skipAdded = [...view.querySelectorAll('.ok-add:not(:checked)')].map((el) => el.dataset.name);
      const keepIds = [...view.querySelectorAll('.ok-remove:not(:checked)')].map((el) => Number(el.dataset.id));
      const r = await api('POST', `/api/courses/${code}/syllabus/${upload.pendingId}/save`, { weeks: readWeeks(), skipAdded, keepIds });
      const parts = [`${r.added} added`, `${r.unchanged} unchanged`, r.moved && `${r.moved} moved`, r.archived && `${r.archived} archived`, r.kept && `${r.kept} kept`];
      renderCourses({ kind: 'ok', text: `${code} syllabus saved (${parts.filter(Boolean).join(', ')}). Original copied to your OneDrive: ${r.file}` });
      refreshHeader();
    } catch (e) {
      $('#save').disabled = false;
      $('#save-msg').textContent = e.message;
    }
  });
}

// ---------- Sources ----------
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '');

async function renderSources(message) {
  const [src, items, quality] = await Promise.all([api('GET', '/api/sources'), api('GET', '/api/items?limit=60'), api('GET', '/api/quality')]);
  const topReason = (r) => Object.entries(r).sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  const statusCell = (last) => !last
    ? '<span class="muted small">not read yet</span>'
    : last.ok
      ? `<span class="tag on">OK</span> <span class="small muted">${last.found} recent, ${last.added} new · ${fmtDate(last.at)}</span>`
      : `<span class="tag" style="background:var(--bad-bg);color:var(--bad)">Failed</span> <span class="small">${esc(last.error)}</span>`;
  view.innerHTML = `
    <h1>Sources</h1>
    <p class="sub">${src.itemCount} items stored. Last fetched: ${esc(src.lastFetchDay ?? 'never')}.
      News feeds come from <code>config/feeds.json</code>; journal articles from OpenAlex, only from the journals in <code>config/journals.json</code>, searched with this week's topics.</p>
    ${message ? `<div class="banner ${message.kind}" role="status">${esc(message.text)}</div>` : ''}
    <div class="row" style="margin-bottom:16px"><button id="fetch-now" type="button">Fetch now</button>
      <span id="fetch-msg" class="muted" role="status"></span></div>
    <section class="card">
      <h2>Briefing quality</h2>
      ${quality.length ? `<p class="small muted">Items shown in briefings, and how many you marked Keep or Junk. Worst junk rate first.</p>
      <table><thead><tr><th>Source</th><th class="num">Shown</th><th class="num">Kept</th><th class="num">Junk</th><th class="num">Junk rate</th><th class="hide-sm">Top reason</th></tr></thead><tbody>
      ${quality.map((q) => `<tr><td>${esc(q.source)}</td><td class="num">${q.shown}</td><td class="num">${q.kept}</td><td class="num">${q.junk}</td>
        <td class="num">${Math.round(q.junkRate * 100)}%</td><td class="hide-sm small">${esc(topReason(q.reasons))}</td></tr>`).join('')}
      </tbody></table>` : '<p class="muted">No briefings yet.</p>'}
    </section>
    <section class="card">
      <h2>News feeds</h2>
      <table><thead><tr><th>Feed</th><th>Tier</th><th class="hide-sm">Category</th><th>Last read</th></tr></thead><tbody>
      ${src.feeds.map((f) => `<tr><td>${esc(f.name)} ${f.region === 'gcc' ? '<span class="tag">GCC</span>' : ''}</td>
        <td><span class="tag tier-${f.tier}">${f.tier}</span></td><td class="hide-sm small">${esc(MODE_LABEL[f.mode] ?? 'Mixed')}</td><td>${statusCell(f.last)}</td></tr>`).join('')}
      </tbody></table>
    </section>
    ${src.journals.length ? `<section class="card"><h2>Journal searches (OpenAlex)</h2><table><tbody>
      ${src.journals.map((j) => `<tr><td>${esc(j.source.replace('OpenAlex: ', ''))}</td><td>${statusCell(j)}</td></tr>`).join('')}
      </tbody></table></section>` : ''}
    <section class="card">
      <h2>Latest items</h2>
      ${items.length ? `<ul class="weeks-list" style="padding-left:0;list-style:none">${items.map((i) => `
        <li style="margin-bottom:10px"><a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a>
          <div class="small muted">${esc(i.source)} · ${esc(i.published ?? '')} · <span class="tag">${esc(i.trust)}</span>
          <span class="tag">${esc(i.textLevel)}</span></div></li>`).join('')}</ul>`
        : '<p class="muted">Nothing yet. Click "Fetch now".</p>'}
    </section>`;
  $('#fetch-now').addEventListener('click', async () => {
    $('#fetch-now').disabled = true;
    $('#fetch-msg').textContent = 'Reading feeds and searching journals… (up to a minute)';
    try {
      const r = await api('POST', '/api/sources/fetch');
      const failed = [...r.feeds, ...r.journals].filter((x) => !x.ok);
      renderSources({
        kind: failed.length ? 'warn' : 'ok',
        text: `${r.added} new items added.` + (failed.length ? ` ${failed.length} source(s) failed: ${failed.map((f) => f.source).join(', ')}.` : ''),
      });
    } catch (e) {
      renderSources({ kind: 'bad', text: e.message });
    }
  });
}

// ---------- Recall screen ----------
async function renderRecall() {
  const r = await api('GET', '/api/recall');
  view.innerHTML = `
    <h1>Recall</h1>
    <p class="sub">Think of the answer (or type it), click "Show answer", then grade yourself honestly.
      Got it → the card comes back later; Missed → tomorrow. Cards come from items you save and from each concept of the day.</p>
    <div class="row" style="margin-bottom:12px">
      <span class="pill">${r.counts.due} due today</span>
      <span class="pill${r.counts.overdue ? ' warn' : ''}">${r.counts.overdue} overdue</span>
      <span class="pill">${r.counts.total} cards in total</span>
    </div>
    <section class="card"><h2 style="margin-top:0">Due now</h2>
      ${r.due.length ? r.due.map((c) => recallCardHtml(c, { typeBox: true })).join('') : '<p class="muted">Nothing due. Well done.</p>'}
    </section>
    <details class="card"><summary>All cards (${r.all.length})</summary>
      ${r.all.length ? `<table style="margin-top:8px"><thead><tr><th>Question</th><th>Box</th><th>Next review</th><th></th></tr></thead><tbody>
        ${r.all.map((c) => `<tr data-id="${c.id}"><td>${esc(c.question)}<div class="small muted">${esc(c.sourceTitle)}</div></td>
          <td>${c.box} of 5</td><td>${esc(c.due)}${c.due < r.today ? ' <span class="tag" style="background:var(--warn-bg);color:var(--warn)">overdue</span>' : ''}</td>
          <td><button type="button" class="ghost remove-card">Remove</button></td></tr>`).join('')}
        </tbody></table>` : '<p class="muted">No cards yet. Click "Save" on a briefing item to make one.</p>'}
    </details>`;
  bindRecall(view);
  view.querySelectorAll('.remove-card').forEach((b) => b.addEventListener('click', async () => {
    await api('DELETE', `/api/recall/${b.closest('tr').dataset.id}`);
    renderRecall();
  }));
}

// ---------- Library ----------
const TRUSTS = ['peer-reviewed', 'trade press', 'blog', 'news'];

/** After adding: edit the title and trust label, and tick which suggested topics to link (nothing is linked before). */
function reviewHtml(r, item) {
  return `<div class="review stack">
    <p class="meta">${r.existed ? 'This was already stored (e.g. from a feed); it is now saved in your library.' : 'Added to your library.'}
      Check the details and tick the topics it belongs to.</p>
    <label class="field">Title <input id="rv-title" value="${esc(item?.title ?? '')}"></label>
    <label class="field">Trust label <select id="rv-trust">${TRUSTS.map((t) => `<option ${item?.trust === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
    ${r.suggestions.length ? `<fieldset><legend class="meta">Suggested topics (nothing is linked until you tick it)</legend>
      ${r.suggestions.map((s) => `<label class="check"><input type="checkbox" value="${s.topicId}">
        <span><b>${esc(s.courseCode)}${s.week ? ` · Week ${s.week}` : ''} · ${esc(s.label)}</b><br><span class="small muted">${esc(s.reason)}</span></span></label>`).join('')}
      </fieldset>` : '<p class="muted">No topic matched well. You can still keep it in the library.</p>'}
    <div class="row"><button id="rv-save" type="button">Save</button><span id="rv-msg" class="muted" role="status"></span></div>
  </div>`;
}

async function renderLibrary(filters = {}) {
  const qs = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const [items, all] = await Promise.all([api('GET', `/api/library?${qs}`), qs ? api('GET', '/api/library') : null]);
  const courses = [...new Set((all ?? items).flatMap((i) => i.topics.map((t) => t.course)))].sort();
  view.innerHTML = `
    <h1>Library</h1>
    <p class="sub">Articles you saved from the briefing or added yourself. ${plural((all ?? items).length, 'item')}.</p>
    <section class="card mac-only">
      <h2>Add an item</h2>
      <div class="row" role="tablist">
        ${[['doi', 'DOI'], ['url', 'Web link'], ['pdf', 'PDF']].map(([k, l], n) => `<button type="button" role="tab" class="ghost add-tab${n ? '' : ' on'}" data-kind="${k}" aria-selected="${!n}">${l}</button>`).join('')}
      </div>
      <form id="add-form" class="row" style="margin-top:12px">
        <input id="add-text" placeholder="10.1016/j.tre.2025.104012" aria-label="DOI" style="flex:1;min-width:220px">
        <input id="add-file" type="file" accept=".pdf,application/pdf" aria-label="PDF file" hidden>
        <button type="submit">Add</button>
        <span id="add-msg" class="muted" role="status"></span>
      </form>
      <div id="review"></div>
    </section>
    <form id="lib-filter" class="row" style="margin-bottom:16px">
      <input id="f-q" type="search" placeholder="Search" aria-label="Search the library" value="${esc(filters.q ?? '')}" style="flex:1;min-width:180px">
      <select id="f-mode" aria-label="Category"><option value="">All categories</option>
        ${Object.entries(MODE_LABEL).map(([k, l]) => `<option value="${k}" ${filters.mode === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select id="f-course" aria-label="Course"><option value="">All courses</option>
        ${courses.map((c) => `<option ${filters.course === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
    </form>
    ${items.length ? items.map((i) => `
      <article class="card item" data-id="${i.id}">
        <div class="meta">${i.tier ? `<span class="tag tier-${i.tier}">${TIER_LABEL[i.tier]}</span> ` : ''}<span class="tag">${MODE_LABEL[i.mode]}</span>
          ${esc(i.source)} · <span class="num">${esc(i.published ?? i.added)}</span> · ${esc(i.trust)} · ${esc(i.textLevel)}</div>
        <h3>${i.link ? `<a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a>` : esc(i.title)}</h3>
        <p class="small">${i.topics.length ? i.topics.map((t) => `<span class="tag${t.origin === 'user' ? ' on' : ''}">${esc(t.course)}${t.week ? ` · W${t.week}` : ''} · ${esc(t.name)}</span>`).join(' ') : '<span class="muted">No topics linked</span>'}</p>
        <div class="actions"><span class="meta" style="margin-right:auto">Added ${esc(i.added)}</span>
          <button type="button" class="ghost link-topics">Topics</button>
          <button type="button" class="ghost unsave">Remove from library</button></div>
        <div class="item-review"></div>
      </article>`).join('')
      : `<p class="muted">${qs ? 'Nothing matches these filters.' : 'Nothing saved yet. Press the bookmark on a briefing item, or add one above.'}</p>`}`;

  let kind = 'doi';
  const text = $('#add-text'), file = $('#add-file');
  view.querySelectorAll('.add-tab').forEach((b) => b.addEventListener('click', () => {
    kind = b.dataset.kind;
    view.querySelectorAll('.add-tab').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', String(x === b)); });
    text.hidden = kind === 'pdf';
    file.hidden = kind !== 'pdf';
    text.placeholder = kind === 'doi' ? '10.1016/j.tre.2025.104012' : 'https://…';
    text.setAttribute('aria-label', kind === 'doi' ? 'DOI' : 'Web link');
  }));

  const showReview = (box, r, item, after) => {
    box.innerHTML = reviewHtml(r, item);
    $('#rv-save', box).addEventListener('click', async () => {
      try {
        await api('POST', `/api/items/${r.id}/confirm`, {
          title: $('#rv-title', box).value, trust: $('#rv-trust', box).value,
          topicIds: [...box.querySelectorAll('input[type=checkbox]:checked')].map((c) => Number(c.value)),
        });
        after();
      } catch (e) {
        $('#rv-msg', box).textContent = e.message;
      }
    });
  };

  $('#add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#add-msg');
    msg.textContent = kind === 'pdf' ? 'Reading the PDF…' : 'Looking it up…';
    try {
      let r;
      if (kind === 'pdf') {
        const f = file.files[0];
        if (!f) throw new Error('Choose a PDF first.');
        const res = await fetch('/api/library/pdf', { method: 'POST', headers: { 'X-Filename': encodeURIComponent(f.name) }, body: f });
        r = await res.json();
        if (!res.ok) throw new Error(r.error);
      } else {
        r = await api('POST', `/api/library/${kind}`, { [kind]: text.value });
      }
      msg.textContent = '';
      const item = (await api('GET', '/api/library')).find((i) => i.id === r.id);
      showReview($('#review'), r, item, () => renderLibrary(filters));
    } catch (err) {
      msg.textContent = err.message;
    }
  });

  const filter = () => renderLibrary({ q: $('#f-q').value.trim(), mode: $('#f-mode').value, course: $('#f-course').value });
  $('#lib-filter').addEventListener('submit', (e) => { e.preventDefault(); filter(); });
  $('#f-mode').addEventListener('change', filter);
  $('#f-course').addEventListener('change', filter);
  view.querySelectorAll('.unsave').forEach((b) => b.addEventListener('click', async () => {
    await api('POST', `/api/items/${b.closest('.item').dataset.id}/unsave`);
    renderLibrary(filters);
  }));
  view.querySelectorAll('.link-topics').forEach((b) => b.addEventListener('click', async () => {
    const card = b.closest('.item');
    const id = Number(card.dataset.id);
    const suggestions = await api('GET', `/api/items/${id}/suggestions`);
    showReview($('.item-review', card), { id, existed: true, suggestions }, items.find((i) => i.id === id), () => renderLibrary(filters));
  }));
}

// ---------- Brain ----------
// The brain picture is fixed (public/brain-outline.svg, 1000×680 world units). Every field, course, topic and item has a
// fixed position from the server, so things are always in the same place. Only the current zoom level is drawn.
const brainState = { mode: 'map', sort: 'date', q: '', cam: null, from: null };
const CHILD = { regions: 'courses', courses: 'topics', topics: 'items' };
const LEVEL_OF = { region: 'courses', course: 'topics', topic: 'items' };
const WORLD = { w: 1000, h: 680 };
let brainOutline = null;
let brainLoop = 0;
let brainResize = null;
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The level and parent live in the address (#/brain?parent=course:TL7202), so the browser's back button works. */
function brainTarget() {
  const parent = new URLSearchParams(location.hash.split('?')[1] ?? '').get('parent');
  return { level: parent ? LEVEL_OF[parent.split(':')[0]] ?? 'regions' : 'regions', parent: parent && LEVEL_OF[parent.split(':')[0]] ? parent : null };
}
const brainHref = (parent) => (parent ? `#/brain?parent=${encodeURIComponent(parent)}` : '#/brain');

async function outlineMarkup() {
  brainOutline ??= (await (await fetch('brain-outline.svg')).text()).replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
  return brainOutline;
}

/** Same id → same random numbers, so a neuron's dendrites look the same on every visit. */
function seeded(key) {
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h ^= h >>> 16) >>> 0) / 4294967296;
  };
}

/** The camera for a level: the whole brain for fields, otherwise the parent and its children with some margin. */
function cameraFor(v) {
  if (v.level === 'regions') return { x: 105, y: 40, w: 895, h: 640 }; // the brain picture, cropped to its edges
  const pts = [v.parent, ...v.nodes];
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const pad = v.level === 'items' ? 40 : 70;
  let x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad + 20;
  const minW = 260;
  if (x1 - x0 < minW) { const c = (x0 + x1) / 2; x0 = c - minW / 2; x1 = c + minW / 2; }
  if ((y1 - y0) < minW * 0.68) { const c = (y0 + y1) / 2; y0 = c - minW * 0.34; y1 = c + minW * 0.34; }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** World units per screen pixel for this camera in this stage (the SVG keeps the aspect ratio: "meet"). */
// On a narrow screen everything is drawn smaller (down to 55%), so labels still fit next to each other.
const unitsPerPx = (cam, el) => (Math.max(cam.w / el.clientWidth, cam.h / el.clientHeight) || 1) * Math.min(1, Math.max(0.55, el.clientWidth / 900));
const short = (t, n) => (t.length > n ? t.slice(0, n - 1) + '…' : t);

function neuronHtml(n, u, maxTotal, { parent = false } = {}) {
  const rnd = seeded(n.id);
  const amount = n.total ? Math.log2(1 + n.total) / Math.log2(1 + Math.max(1, maxTotal)) : 0;
  const item = n.level === 'items';
  const r = u * (item ? 5 : 7 + 9 * amount);
  const ink = `color-mix(in srgb, var(--accent) ${Math.round(item ? 70 : n.total ? 30 + 70 * amount : 0)}%, var(--neuron-empty))`;
  // Dendrites: a few branching strokes; busier neurons reach further.
  let d = '';
  const dots = [];
  if (!item) {
    const count = 6 + Math.floor(rnd() * 5);
    const reach = u * (16 + 34 * amount) + r;
    for (let k = 0; k < count; k++) {
      let a = (k / count) * Math.PI * 2 + rnd() * 0.6, x = n.x + Math.cos(a) * r, y = n.y + Math.sin(a) * r;
      d += `M${x.toFixed(1)},${y.toFixed(1)}`;
      const steps = 3;
      for (let s = 1; s <= steps; s++) {
        a += (rnd() - 0.5) * 0.7;
        x += Math.cos(a) * (reach / steps) * (0.6 + rnd() * 0.6); y += Math.sin(a) * (reach / steps) * (0.6 + rnd() * 0.6);
        d += ` L${x.toFixed(1)},${y.toFixed(1)}`;
        if (s === 2 && rnd() > 0.4) { // a side branch
          const b = a + (rnd() > 0.5 ? 0.8 : -0.8), l = reach * 0.35;
          d += ` M${x.toFixed(1)},${y.toFixed(1)} L${(x + Math.cos(b) * l).toFixed(1)},${(y + Math.sin(b) * l).toFixed(1)} M${x.toFixed(1)},${y.toFixed(1)}`;
        }
        if (dots.length < Math.min(12, n.total) && rnd() > 0.45) dots.push([x + (rnd() - 0.5) * u * 8, y + (rnd() - 0.5) * u * 8]);
      }
    }
  }
  const marks = [n.thisWeek ? 'taught this week' : '', n.overdue ? `${n.overdue} recall overdue` : '', n.note ?? ''].filter(Boolean);
  const stats = item ? '' : `${plural(n.total, 'item')}, ${n.fresh} new in 30 days`;
  const narrow = innerWidth < 600;
  const labelMax = narrow ? 18 : { regions: 32, courses: 34, topics: 22 }[n.level] ?? 26;
  const fontPx = { regions: 17, courses: 15, topics: 13 }[n.level] ?? 13;
  const showLabel = !item && !parent;
  return `<g class="neuron${parent ? ' parent' : ''}${n.overdue ? ' fading' : ''}" tabindex="0" role="button" data-id="${esc(n.id)}" data-level="${n.level}"
      data-children="${n.hasChildren}" data-x="${n.x}" data-y="${n.y}" data-r="${r.toFixed(1)}"
      data-full="${esc(n.label)}" data-info="${esc([stats, ...marks].filter(Boolean).join(' · '))}"
      aria-label="${esc(`${n.label}${stats ? `: ${stats}` : ''}${marks.length ? `, ${marks.join(', ')}` : ''}${parent ? ' (zoom out)' : ''}`)}">
    <title>${esc(n.label)}</title>
    ${d ? `<path class="dendrite" d="${d}" style="stroke:${ink}" stroke-width="${(u * 1.1).toFixed(2)}"/>` : ''}
    ${dots.map(([x, y]) => `<circle class="item-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(u * 2.2).toFixed(2)}"/>`).join('')}
    ${n.thisWeek ? `<circle class="ring" cx="${n.x}" cy="${n.y}" r="${(r + u * 5).toFixed(1)}" stroke-width="${(u * 3).toFixed(2)}"/>` : ''}
    <circle class="soma" cx="${n.x}" cy="${n.y}" r="${r.toFixed(1)}" style="fill:${ink}" stroke-width="${(u * 2).toFixed(2)}"/>
    ${!item && n.total && r / u >= 12 ? `<text class="count" x="${n.x}" y="${n.y}" dy=".35em" font-size="${(u * 13).toFixed(1)}">${n.total}</text>` : ''}
    ${showLabel ? `<text class="label" x="${n.x}" y="${(n.y + r + u * (fontPx + 4)).toFixed(1)}" font-size="${(u * fontPx).toFixed(1)}" stroke-width="${(u * 4).toFixed(1)}">${esc(short(n.short, labelMax))}</text>` : ''}
  </g>`;
}

/** Curved links between siblings that share items; cyan dots travel along them (at most 40 dots). */
function linksHtml(v, u) {
  const at = Object.fromEntries(v.nodes.map((n) => [n.id, n]));
  const links = v.links.filter((l) => at[l.a] && at[l.b]).sort((a, b) => b.weight - a.weight).slice(0, 200);
  let budget = 40;
  return links.map((l, k) => {
    const A = at[l.a], B = at[l.b];
    const mx = (A.x + B.x) / 2, my = (A.y + B.y) / 2, dx = B.x - A.x, dy = B.y - A.y;
    const bend = k % 2 ? 0.18 : -0.18;
    const dots = Math.min(budget, Math.min(3, l.weight));
    budget -= dots;
    return `<path class="link" d="M${A.x},${A.y} Q${(mx - dy * bend).toFixed(1)},${(my + dx * bend).toFixed(1)} ${B.x},${B.y}"
      stroke-width="${(u * (1 + Math.min(2, l.weight / 4))).toFixed(2)}" data-dots="${dots}" data-w="${l.weight}"><title>${plural(l.weight, 'shared item')}</title></path>`;
  }).join('');
}

function animateDots(svg, u) {
  cancelAnimationFrame(brainLoop);
  const layer = svg.querySelector('.dots');
  const runs = [];
  for (const p of svg.querySelectorAll('.link')) {
    const len = p.getTotalLength();
    for (let k = 0; k < Number(p.dataset.dots); k++) {
      const c = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      c.setAttribute('r', (u * 2.6).toFixed(2));
      c.setAttribute('class', 'travel');
      layer.append(c);
      runs.push({ p, len, c, off: k / Number(p.dataset.dots) });
    }
  }
  const place = (t) => {
    for (const r of runs) {
      const pt = r.p.getPointAtLength(((t + r.off) % 1) * r.len);
      r.c.setAttribute('cx', pt.x.toFixed(1)); r.c.setAttribute('cy', pt.y.toFixed(1));
    }
  };
  if (reducedMotion()) return place(0.5); // still dots in the middle of each link
  const start = performance.now();
  const tick = (now) => {
    if (!svg.isConnected) return; // left the page
    place(((now - start) / 4000) % 1);
    brainLoop = requestAnimationFrame(tick);
  };
  brainLoop = requestAnimationFrame(tick);
}

/** Moves the camera (the SVG viewBox) smoothly; jumps when reduced motion is on. */
function moveCamera(svg, from, to, ms = 600) {
  const set = (c) => svg.setAttribute('viewBox', `${c.x.toFixed(1)} ${c.y.toFixed(1)} ${c.w.toFixed(1)} ${c.h.toFixed(1)}`);
  if (reducedMotion() || !from) { set(to); return Promise.resolve(); }
  return new Promise((done) => {
    const t0 = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - t, 3);
      set({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, w: from.w + (to.w - from.w) * e, h: from.h + (to.h - from.h) * e });
      t < 1 ? requestAnimationFrame(step) : done();
    };
    requestAnimationFrame(step);
  });
}
const closeUp = (x, y, cam) => ({ x: x - cam.w / 8, y: y - cam.h / 8, w: cam.w / 4, h: cam.h / 4 });

async function showPanel(id) {
  const box = $('#brain-panel');
  box.hidden = false;
  if (!id.startsWith('item:')) return;
  const i = await api('GET', `/api/items/${id.slice(5)}/panel`);
  box.innerHTML = `<button type="button" class="ghost panel-x" aria-label="Close">×</button>
    <p class="meta">${esc(i.source)}${i.date ? ` · <span class="num">${esc(i.date)}</span>` : ''}</p>
    <h3>${esc(i.title)}</h3>
    <p class="small"><span class="tag">${esc(i.trust)}</span> <span class="tag">${esc(i.textLevel)}</span></p>
    ${i.summary ? `<p>${i.summaryIsAi ? '<span class="tag ai">AI summary</span>' : '<span class="meta">Abstract, from the source</span>'}<br>${esc(i.summary)}</p>` : ''}
    <dl>
      <dt>Relevance to your weeks</dt>
      <dd>${i.topics.length ? i.topics.map((t) => `<div>${esc(t.course)}${t.week ? ` week ${t.week}` : ''}: ${esc(t.name)}${t.thisWeek ? ' <span class="tag on">this week</span>' : ''}</div>`).join('') : 'Not linked to a topic yet'}</dd>
      ${i.useInClass ? `<dt>Use it in class</dt><dd>${esc(i.useInClass)}</dd>` : ''}
    </dl>
    ${i.link ? `<a class="open" href="${esc(i.link)}" target="_blank" rel="noopener">Open source ${icon('open')}</a>` : ''}`;
  box.querySelector('.panel-x').addEventListener('click', () => { box.hidden = true; });
  box.querySelector('.panel-x').focus();
}

function brainListHtml(rows) {
  const keys = { title: 'Item', region: 'Field', course: 'Course', topic: 'Topic', date: 'Date' };
  const s = brainState.sort;
  const sorted = [...rows].sort((a, b) => (s === 'date' ? String(b.date).localeCompare(String(a.date)) : String(a[s]).localeCompare(String(b[s]))));
  return `<table class="brain-list"><thead><tr>${Object.entries(keys).map(([k, l]) =>
      `<th aria-sort="${s === k ? (k === 'date' ? 'descending' : 'ascending') : 'none'}"><button type="button" class="sort" data-key="${k}">${l}</button></th>`).join('')}</tr></thead>
    <tbody>${sorted.map((r) => `<tr><td>${r.link ? `<a href="${esc(r.link)}" target="_blank" rel="noopener">${esc(r.title)}</a>` : esc(r.title)}
        <div class="small muted">${esc(r.source)} · ${esc(r.textLevel)}</div></td>
      <td class="small">${esc(r.region)}</td><td class="small">${esc(r.course)}</td>
      <td class="small">${r.week ? `W${r.week} · ` : ''}${esc(r.topic)}${r.confirmed ? ' <span class="tag on">ticked</span>' : ''}</td>
      <td class="small num">${esc(r.date)}</td></tr>`).join('')}</tbody></table>
    ${rows.length ? '' : '<p class="muted">No items match.</p>'}`;
}

const LEGEND = `<div class="legend" aria-label="Legend">
  <span><svg viewBox="0 0 24 12" aria-hidden="true"><circle cx="5" cy="6" r="3" class="lg-soma lg-light"/><circle cx="16" cy="6" r="5.5" class="lg-soma"/></svg>Bigger and darker: more material</span>
  <span><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="lg-ring"/></svg>Taught this week</span>
  <span><svg viewBox="0 0 14 14" aria-hidden="true"><circle cx="7" cy="7" r="5" class="lg-soma" opacity=".4"/></svg>Faded: recall overdue</span>
  <span><svg viewBox="0 0 24 12" aria-hidden="true"><path d="M2 9 Q12 0 22 9" class="lg-link"/><circle cx="12" cy="4.6" r="2" class="lg-dot"/></svg>Moving dots: shared items</span>
</div>`;

async function renderBrain() {
  const st = brainState;
  const { level, parent } = brainTarget();
  const toolbar = (list) => `
    <div class="search-box"><input id="brain-q" type="search" placeholder="Search" aria-label="Search items, topics and courses" value="${esc(st.q)}" autocomplete="off">
      <div id="brain-results" class="bp results" hidden></div></div>
    <div class="row view-toggle" role="group" aria-label="View">
      <button type="button" class="ghost view-btn${list ? '' : ' on'}" data-mode="map" aria-pressed="${!list}">Map</button>
      <button type="button" class="ghost view-btn${list ? ' on' : ''}" data-mode="list" aria-pressed="${list}">List</button>
    </div>`;

  if (st.mode === 'list') {
    document.body.classList.remove('brain-page');
    const rows = await api('GET', '/api/brain/list');
    const q = st.q.toLowerCase();
    const shown = q ? rows.filter((r) => `${r.title} ${r.topic} ${r.course} ${r.region} ${r.source}`.toLowerCase().includes(q)) : rows;
    view.innerHTML = `<h1>Brain</h1><p class="sub">Every item linked to a topic, as a list.</p>
      <div class="row brain-tools">${toolbar(true)}</div>
      <section class="card">${st.q ? `<p class="meta">${plural(shown.length, 'match')} for "${esc(st.q)}"</p>` : ''}${brainListHtml(shown)}</section>`;
    bindBrainTools(rows);
    view.querySelectorAll('.sort').forEach((b) => b.addEventListener('click', () => { st.sort = b.dataset.key; renderBrain(); }));
    return;
  }

  document.body.classList.add('brain-page');
  const [v, outline] = await Promise.all([
    api('GET', `/api/brain?level=${level}${parent ? `&parent=${encodeURIComponent(parent)}` : ''}`),
    outlineMarkup(),
  ]);
  const cam = cameraFor(v);
  view.innerHTML = `
    <div class="brain-stage">
      <svg id="brain-svg" class="brain-svg" preserveAspectRatio="xMidYMid meet" role="group" aria-label="Brain map: ${esc(v.parent?.label ?? 'all fields')}">
        <g class="brain-bg" aria-hidden="true">${outline}</g><g class="links"></g><g class="dots" aria-hidden="true"></g><g class="nodes"></g>
      </svg>
      <div class="bp brain-top">
        ${toolbar(false)}
        <nav class="crumbs" aria-label="Zoom level">
          <button type="button" class="ghost back" ${v.parent ? '' : 'disabled'} aria-label="Back one level">‹ Back</button>
          <a href="#/brain">All fields</a>${v.trail.map((t, k) => ` › ${k === v.trail.length - 1 ? `<span aria-current="location">${esc(t.label)}</span>` : `<a href="${brainHref(t.id)}">${esc(t.label)}</a>`}`).join('')}
        </nav>
      </div>
      <div class="bp brain-legend">${LEGEND}${v.more ? `<p class="small muted">${v.more} more items under this topic are in the List.</p>` : ''}
        ${v.nodes.length ? '' : '<p class="small">Nothing linked here yet.</p>'}</div>
      <div class="bp tip" id="brain-tip" hidden></div>
      <aside class="bp" id="brain-panel" hidden aria-live="polite"></aside>
    </div>`;
  const svg = $('#brain-svg');
  const draw = () => {
    const u = unitsPerPx(cam, svg);
    const maxTotal = Math.max(1, ...v.nodes.map((n) => n.total));
    svg.querySelector('.links').innerHTML = linksHtml(v, u);
    svg.querySelector('.dots').innerHTML = '';
    svg.querySelector('.nodes').innerHTML = (v.parent && v.level !== 'regions' ? neuronHtml(v.parent, u, Math.max(maxTotal, v.parent.total), { parent: true }) : '')
      + v.nodes.map((n) => neuronHtml(n, u, maxTotal)).join('');
    animateDots(svg, u);
    bindNeurons(svg, v);
    if (st.found) svg.querySelector(`.neuron[data-id="${CSS.escape(st.found)}"]`)?.classList.add('found');
  };
  // Arriving from a deeper level: start close to where we were, then pull back. Arriving deeper: the close-up already happened.
  const from = st.from && st.cam ? closeUp(st.from.x, st.from.y, cam) : null;
  svg.setAttribute('viewBox', `${cam.x} ${cam.y} ${cam.w} ${cam.h}`);
  draw();
  if (from) await moveCamera(svg, from, cam);
  st.cam = cam; st.from = null; st.found = null;
  brainResize?.disconnect();
  let timer = 0;
  brainResize = new ResizeObserver(() => { clearTimeout(timer); timer = setTimeout(() => svg.isConnected && draw(), 120); });
  brainResize.observe(svg);

  $('.back').addEventListener('click', () => v.parent && goUp(v));
  bindBrainTools(null);
  document.onkeydown = (e) => { if (e.key === 'Escape' && !$('#brain-panel')?.hidden) $('#brain-panel').hidden = true; };
}

/** Zoom out one level: remember where we were so the camera can pull back from it. */
function goUp(v) {
  brainState.from = { x: v.parent.x, y: v.parent.y };
  const up = v.trail[v.trail.length - 2];
  location.hash = brainHref(up ? up.id : null);
}

function bindNeurons(svg, v) {
  const tip = $('#brain-tip');
  const showTip = (g, x, y) => {
    tip.innerHTML = `<strong>${esc(g.dataset.full)}</strong>${g.dataset.info ? `<br><span class="small muted">${esc(g.dataset.info)}</span>` : ''}`;
    tip.hidden = false;
    const box = svg.parentElement.getBoundingClientRect();
    tip.style.left = `${Math.min(x - box.left + 14, box.width - tip.offsetWidth - 8)}px`;
    tip.style.top = `${y - box.top + 14}px`;
  };
  svg.querySelectorAll('.neuron').forEach((g) => {
    const open = async () => {
      tip.hidden = true;
      if (g.classList.contains('parent')) return goUp(v);
      if (g.dataset.level === 'items') return showPanel(g.dataset.id);
      if (g.dataset.children !== 'true') {
        const p = $('#brain-panel');
        p.hidden = false;
        p.innerHTML = `<button type="button" class="ghost panel-x" aria-label="Close">×</button><h3>${esc(g.dataset.full)}</h3>
          <p>No syllabus uploaded yet, so there are no topics to show. Upload one on <a href="#/courses">Courses</a>.</p>`;
        p.querySelector('.panel-x').addEventListener('click', () => { p.hidden = true; });
        return;
      }
      // Camera into the neuron, then the next level appears around it.
      const cam = brainState.cam;
      svg.classList.add('zooming');
      await moveCamera(svg, cam, closeUp(Number(g.dataset.x), Number(g.dataset.y), cam), 500);
      location.hash = brainHref(g.dataset.id);
    };
    g.addEventListener('click', open);
    g.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    g.addEventListener('pointermove', (e) => showTip(g, e.clientX, e.clientY));
    g.addEventListener('pointerleave', () => { tip.hidden = true; });
    g.addEventListener('focus', () => { const b = g.querySelector('.soma').getBoundingClientRect(); showTip(g, b.right, b.top); });
    g.addEventListener('blur', () => { tip.hidden = true; });
  });
}

/** Search (results jump the camera to the item's topic and open it), and the Map | List switch. */
function bindBrainTools(rowsCache) {
  const st = brainState;
  view.querySelectorAll('.view-btn').forEach((b) => b.addEventListener('click', () => { st.mode = b.dataset.mode; st.q = ''; renderBrain(); }));
  const qBox = $('#brain-q'), out = $('#brain-results');
  let rows = rowsCache;
  qBox.addEventListener('input', async () => {
    const q = qBox.value.trim().toLowerCase();
    if (q.length < 2) { out.hidden = true; return; }
    rows ??= await api('GET', '/api/brain/list');
    const hits = rows.filter((r) => `${r.title} ${r.topic} ${r.course} ${r.region}`.toLowerCase().includes(q));
    out.hidden = false;
    out.innerHTML = hits.length
      ? `${hits.slice(0, 8).map((r) => `<button type="button" class="hit" data-topic="${r.topicId}" data-item="${r.id}">${esc(short(r.title, 70))}
          <span class="small muted">${esc(r.course)}${r.week ? ` W${r.week}` : ''} · ${esc(r.topic)}</span></button>`).join('')}
         <button type="button" class="hit all">Show all ${hits.length} in the List</button>`
      : '<p class="small muted">No matches.</p>';
    out.querySelectorAll('.hit').forEach((h) => h.addEventListener('click', async () => {
      if (h.classList.contains('all')) { st.mode = 'list'; st.q = qBox.value.trim(); return renderBrain(); }
      if (st.mode === 'list') st.mode = 'map';
      st.openItem = `item:${h.dataset.item}`;
      const target = brainHref(`topic:${h.dataset.topic}`);
      if (location.hash === target) renderBrain(); else location.hash = target;
    }));
  });
  qBox.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); st.mode = 'list'; st.q = qBox.value.trim(); renderBrain(); }
    if (e.key === 'Escape') out.hidden = true;
  });
  if (st.openItem && st.mode === 'map' && $('#brain-panel')) {
    const id = st.openItem;
    st.openItem = null;
    st.found = id; // kept until the next level is opened, so a redraw (e.g. on resize) keeps the highlight
    view.querySelector(`.neuron[data-id="${CSS.escape(id)}"]`)?.classList.add('found');
    showPanel(id);
  }
}

// ---------- Weekly ----------
async function renderWeekly(message) {
  const w = await api('GET', '/api/weekly');
  const d = w.digest;
  const statusText = {
    built: '',
    due: `Due today (Thursday). ${plural(w.itemCount, 'item')} from this week to summarise.`,
    pending: `Pending: Thursday ${w.thursday} was missed. It stays here until next Thursday. ${plural(w.itemCount, 'item')} to summarise.`,
  }[w.status];
  view.innerHTML = `
    <h1>Weekly</h1>
    <p class="sub">A 5-minute look at the week's trends every Thursday, and three questions for your learning journal.</p>
    ${message ? `<div class="banner ${message.kind}" role="status">${esc(message.text)}</div>` : ''}
    <div class="section-title"><h2>Digest</h2>${d ? `<span class="tag ai">AI-generated · ${plural(d.words, 'word')}</span>` : ''}</div>
    <section class="card">
      ${d ? `<p class="meta">${esc(d.label)}</p><p>${esc(d.intro)}</p>
        ${Object.entries(MODE_LABEL).map(([m, label]) => {
          const ts = d.trends.filter((t) => t.mode === m);
          return ts.length ? `<h3 class="group-title">${label}</h3>${ts.map((t) => `
            <div class="trend"><h3>${esc(t.title)}</h3><p>${esc(t.text)}</p>
            <p class="small">Based on: ${t.items.map((i) => `<a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.title)}</a>`).join(' · ')}</p></div>`).join('')}` : '';
        }).join('')}
        <div class="row"><button type="button" id="digest-btn" class="ghost">Rebuild digest</button><span id="digest-msg" class="muted" role="status"></span></div>`
      : `<p>${esc(statusText)}</p>
        ${w.status === 'due' || w.status === 'pending'
          ? `<div class="row"><button type="button" id="digest-btn" ${w.itemCount ? '' : 'disabled'}>Build digest</button>
             <span id="digest-msg" class="muted" role="status">${w.itemCount ? 'Uses one Sonnet call' : 'No items that week'}</span></div>` : ''}`}
    </section>
    <div class="section-title mac-only"><h2>What I learned</h2><span class="meta">Week of ${esc(w.journal.weekStart)} · any day</span></div>
    <form class="card stack mac-only" id="journal">
      ${w.journal.questions.map((q, n) => `<label class="field">${esc(q)}
        <textarea name="q${n}" rows="3">${esc(w.journal.answers[q] ?? '')}</textarea></label>`).join('')}
      <div class="row"><button type="submit">Save journal</button><span id="journal-msg" class="muted" role="status"></span></div>
    </form>
    ${w.past.length ? `<details class="card"><summary>Earlier journal entries</summary>
      ${w.past.map((e) => `<p><span class="meta num">${esc(e.weekStart)}</span> · <b>${esc(e.question)}</b><br>${esc(e.answer)}</p>`).join('')}</details>` : ''}`;
  $('#digest-btn')?.addEventListener('click', async () => {
    $('#digest-btn').disabled = true;
    $('#digest-msg').textContent = 'Writing the digest… (about a minute)';
    try {
      await api('POST', '/api/weekly/digest');
      renderWeekly();
      refreshHeader();
    } catch (e) {
      renderWeekly({ kind: 'bad', text: e.message });
    }
  });
  $('#journal').addEventListener('submit', async (e) => {
    e.preventDefault();
    const answers = Object.fromEntries(w.journal.questions.map((q, n) => [q, e.target[`q${n}`].value]));
    try {
      const r = await api('POST', '/api/journal', { answers });
      $('#journal-msg').textContent = r.note ?? 'Saved, and written to your OneDrive journal folder';
    } catch (err) {
      $('#journal-msg').textContent = err.message;
    }
  });
}

// ---------- Ask My Library ----------
function answerHtml(a) {
  if (!a.covered) return `<div class="banner info" role="status">${esc(a.message)}</div>`;
  return `<section class="card">
    <p class="meta"><span class="tag ai">AI-generated from your saved items only</span></p>
    <p>${a.sentences.map((s) => `${esc(s.text)} ${s.cites.map((c) => `<a href="#src-${c}" class="cite">[${c}]</a>`).join('')}`).join(' ')}</p>
    ${a.abstractsOnly ? '<p class="small muted">All the sources for this answer are abstracts only, so it may miss detail from the full papers.</p>' : ''}
    <h3 class="group-title">Sources</h3>
    <ol class="sources">${a.sources.map((s) => `<li id="src-${s.n}" value="${s.n}">
      ${s.link ? `<a href="${esc(s.link)}" target="_blank" rel="noopener">${esc(s.title)}</a>` : esc(s.title)}
      <span class="small muted">· ${esc(s.source)} · ${esc(s.textLevel)}</span></li>`).join('')}</ol>
  </section>`;
}

async function renderAsk() {
  view.innerHTML = `
    <h1>Ask My Library</h1>
    <p class="sub">Answers come only from items in your Library, and every sentence cites its source. Nothing from outside.</p>
    <form id="ask" class="row" style="margin-bottom:16px">
      <input id="ask-q" placeholder="e.g. What drives repurchase intention in e-commerce logistics?" aria-label="Your question" style="flex:1;min-width:240px" maxlength="500">
      <button type="submit">Ask</button>
    </form>
    <div id="answer" aria-live="polite"></div>`;
  $('#ask').addEventListener('submit', async (e) => {
    e.preventDefault();
    const box = $('#answer');
    box.innerHTML = '<p class="muted">Searching your library…</p>';
    try {
      box.innerHTML = answerHtml(await api('POST', '/api/ask', { question: $('#ask-q').value }));
      refreshHeader();
    } catch (err) {
      box.innerHTML = `<div class="banner bad" role="alert">${esc(err.message)}</div>`;
    }
  });
}

// ---------- Settings ----------
async function renderSettings(message) {
  const st = await api('GET', '/api/settings');
  const byCourse = {};
  for (const t of st.topics) (byCourse[t.course] ??= []).push(t);
  view.innerHTML = `
    <h1>Settings</h1>
    <p class="sub">How the briefing picks items, and when the AI counter warns you. The theme is at the bottom of the sidebar; semester dates are on Courses.</p>
    ${message ? `<div class="banner ${message.kind}" role="status">${esc(message.text)}</div>` : ''}
    <form class="card stack" id="settings">
      <label class="field">Share of the briefing for this week's topics (%)
        <input name="focusRatio" type="number" min="50" max="90" step="5" value="${st.focusRatio}">
        <span class="small muted">The rest goes to your other courses. Default 70.</span></label>
      <label class="field">Warn me after this many AI calls a day
        <input name="dailyAiWarning" type="number" min="1" max="500" value="${st.dailyAiWarning}">
        <span class="small muted">The counter in the sidebar turns amber past it. Nothing is blocked.</span></label>
      <div class="row"><button type="submit">Save</button></div>
    </form>
    <div class="section-title"><h2>Pinned topics</h2><span class="meta" id="pin-count">${plural(st.topics.filter((t) => t.pinned).length, 'topic')} pinned</span></div>
    <section class="card">
      <p class="small muted">A pinned topic counts as "this week" in every briefing, until you unpin it.</p>
      ${Object.keys(byCourse).length ? Object.entries(byCourse).map(([course, ts]) => `
        <details${ts.some((t) => t.pinned) ? ' open' : ''}><summary>${esc(course)} · ${plural(ts.length, 'topic')}</summary>
          ${ts.map((t) => `<label class="check"><input type="checkbox" class="pin" data-id="${t.id}" ${t.pinned ? 'checked' : ''}>
            ${t.week ? `W${t.week} · ` : ''}${esc(t.name)}</label>`).join('')}
        </details>`).join('') : '<p>No topics yet: upload a syllabus on Courses.</p>'}
    </section>
    <div class="section-title"><h2>Read-only copy online</h2></div>
    <section class="card stack">
      <p>A locked copy of the Briefing, Weekly, Brain and Library that you can read on any computer, even when this Mac is off.
        It updates by itself after each new briefing or digest. Your journal is not included.</p>
      ${st.publish.url ? `<p>Address: <a href="${esc(st.publish.url)}" target="_blank" rel="noopener">${esc(st.publish.url)}</a><br>
        <span class="small muted">Last updated ${esc(new Date(st.publish.lastAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}.
        A new copy can take a minute or two to appear.</span></p>` : '<p class="small muted">Not published yet.</p>'}
      ${st.publish.problem ? `<div class="banner info" role="note">${esc(st.publish.problem)} Then restart the hub.</div>`
        : st.publish.lastError ? `<div class="banner bad" role="alert">${esc(st.publish.lastError)}</div>` : ''}
      <div class="row"><button type="button" id="publish-btn" ${st.publish.problem ? 'disabled' : ''}>Publish copy now</button>
        <span id="publish-msg" class="muted" role="status">${st.publish.url ? '' : 'The first time, this creates the GitHub repo "hub-copy" on your account.'}</span></div>
    </section>
    <div class="section-title"><h2>Source lists</h2></div>
    <section class="card small">
      <p>Edit these files in a text editor, then restart the hub.</p>
      <p>Feeds: <code>${esc(st.files.feeds)}</code><br>Journals: <code>${esc(st.files.journals)}</code><br>Programme map: <code>${esc(st.files.programmeMap)}</code></p>
    </section>`;
  $('#settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/settings', { focusRatio: Number(e.target.focusRatio.value), dailyAiWarning: Number(e.target.dailyAiWarning.value) });
      await refreshHeader();
      renderSettings({ kind: 'ok', text: 'Saved' });
    } catch (err) {
      renderSettings({ kind: 'bad', text: err.message });
    }
  });
  $('#publish-btn').addEventListener('click', async () => {
    $('#publish-btn').disabled = true;
    $('#publish-msg').textContent = 'Building the copy and uploading it… (about a minute)';
    try {
      const after = await api('POST', '/api/publish');
      renderSettings(after.publish.lastError ? { kind: 'bad', text: after.publish.lastError } : { kind: 'ok', text: 'Published' });
    } catch (err) {
      renderSettings({ kind: 'bad', text: err.message });
    }
  });
  view.querySelectorAll('.pin').forEach((box) => box.addEventListener('change', async () => {
    try {
      await api('POST', `/api/topics/${box.dataset.id}/pin`, { pinned: box.checked });
      $('#pin-count').textContent = `${plural(view.querySelectorAll('.pin:checked').length, 'topic')} pinned`;
    } catch (err) {
      box.checked = !box.checked;
      renderSettings({ kind: 'bad', text: err.message });
    }
  }));
}

// ---------- Router ----------
async function route() {
  const pages = { '#/settings': () => renderSettings(), '#/ask': renderAsk, '#/weekly': () => renderWeekly(), '#/brain': renderBrain, '#/library': () => renderLibrary(), '#/recall': renderRecall, '#/courses': renderCourses, '#/sources': renderSources };
  const base = location.hash.split('?')[0];
  const hash = pages[base] ? base : '#/';
  cancelAnimationFrame(brainLoop);
  brainResize?.disconnect();
  document.onkeydown = null;
  if (hash !== '#/brain') document.body.classList.remove('brain-page');
  document.querySelectorAll('nav a').forEach((a) => {
    if (a.getAttribute('href') === hash) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  try {
    await (pages[hash] ?? renderHome)();
  } catch (e) {
    view.innerHTML = `<div class="banner bad">${esc(e.message)}</div>`;
  }
}

const themePick = $('#theme');
themePick.value = localStorage.getItem('theme') || 'auto';
themePick.addEventListener('change', () => {
  localStorage.setItem('theme', themePick.value);
  applyTheme(); // defined in index.html
});
window.addEventListener('hashchange', route);
(READONLY ? unlockCopy() : Promise.resolve()).then(() => {
  route();
  refreshHeader().catch(() => {});
});
