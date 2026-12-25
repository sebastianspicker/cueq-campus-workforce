/** The demo keeps everything in memory: no request, no storage. Times are minutes of the day. */
const NOW = 14 * 60 + 26;
const START = 6 * 60;
const SPAN = 14 * 60;
const TARGET = 478;
const DAYS = [
  ['Montag', 9],
  ['Dienstag', 10],
  ['Mittwoch', 11],
  ['Donnerstag', 12],
  ['Freitag', 13],
];
const TODAY = 3;

const state = {
  blocks: [
    { day: 0, from: 482, to: 730 },
    { day: 0, from: 765, to: 996 },
    { day: 1, from: 475, to: 720 },
    { day: 1, from: 755, to: 1040 },
    { day: 2, from: 490, to: 725 },
    { day: 2, from: 760, to: 1015 },
    { day: 3, from: 454, to: 722 },
    { day: 3, from: 758, to: null },
  ],
  day: TODAY,
  correcting: null,
  list: 'waiting',
  open: 0,
  requests: [
    {
      person: 'Jonas Becker',
      kind: 'Abwesenheit',
      line: 'Urlaub, 7.–10. April 2026',
      filed: '10. März 2026',
      due: 'bis 16. März 2026',
      facts: [
        ['Zeitraum', '7.–10. April 2026'],
        ['Arbeitstage', '4'],
        ['Urlaub 2026 danach', 'noch 18 Tage'],
        ['Gleichzeitig abwesend', 'Mira Sommer, 9.–10. April 2026'],
        ['Schon eingeplant', 'nichts'],
      ],
    },
    {
      person: 'Mira Sommer',
      kind: 'Korrektur einer Buchung',
      line: 'Korrektur, 5. März 2026, 08:00–12:00',
      filed: '6. März 2026',
      due: 'überfällig seit 11. März 2026',
      overdue: true,
      facts: [
        ['Bisher', '5. März 2026, 08:30–12:00, Arbeit'],
        ['Neu', '5. März 2026, 08:00–12:00, Arbeit'],
        ['Begründung', 'Das Terminal am Eingang war aus.'],
      ],
    },
    {
      person: 'Ali Demir',
      kind: 'Überstunden',
      line: '6,5 Stunden im Februar 2026',
      filed: '11. März 2026',
      due: 'bis 17. März 2026',
      facts: [
        ['Monat', 'Februar 2026'],
        ['Beantragt', '6,5 Stunden'],
        ['Begründung', 'Umzug des Magazins an zwei Abenden.'],
      ],
    },
  ],
  mine: [],
};

const $ = (selector) => document.querySelector(selector);
const clock = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const minutesOf = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));
const hours = (minutes) => `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
const share = (minutes) => `${((minutes / SPAN) * 100).toFixed(2)}%`;
const running = () => state.blocks.find((block) => block.to === null);

/** Builds an element; text is set as text, never as markup. */
function el(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (value !== null && value !== false) element.setAttribute(name, value);
  }
  element.append(...children.filter((child) => child !== null));
  return element;
}

function lane(day, side, size) {
  const blocks = state.blocks
    .filter((block) => block.day === day)
    .sort((left, right) => left.from - right.from);
  const items = blocks.flatMap((block, index) => {
    const to = block.to ?? NOW;
    const place = (from, length) => `${side}: ${share(from - START)}; ${size}: ${share(length)}`;
    const worked = el(
      'div',
      {
        class: `cq-block ${block.to === null ? 'cq-block-running' : 'cq-block-worked'}`,
        style: place(block.from, to - block.from),
      },
      el('span', {}, clock(block.from)),
      block.to === null ? null : el('span', { class: 'cq-sr-only' }, 'bis'),
      block.to === null ? null : el('span', {}, clock(block.to)),
    );
    const next = blocks[index + 1];
    if (!next || block.to === null) return [worked];
    const pause = next.from - block.to;
    return [
      worked,
      el(
        'div',
        { class: 'cq-block cq-block-gap', style: place(block.to, pause) },
        el('span', { class: 'cq-sr-only' }, `${pause} Minuten Pause`),
        el('span', { 'aria-hidden': 'true' }, String(pause)),
      ),
    ];
  });
  if (day === TODAY)
    items.push(
      el('div', {
        class: 'cq-now',
        'aria-hidden': 'true',
        style: `${side}: ${share(NOW - START)}`,
      }),
    );
  return items;
}

const worked = (day) =>
  state.blocks
    .filter((block) => block.day === day)
    .reduce((sum, block) => sum + (block.to ?? NOW) - block.from, 0);

function renderWeek() {
  const open = running();
  $('[data-punch-state]').textContent = open ? `Gekommen um ${clock(open.from)}` : '';
  $('[data-punch]').textContent = open ? 'Gehen buchen' : 'Kommen buchen';
  const ticks = [6, 8, 10, 12, 14, 16, 18, 20];
  $('[data-axis]').replaceChildren(
    ...ticks.map((hour) =>
      el('span', { style: `left: ${share(hour * 60 - START)}` }, String(hour)),
    ),
  );
  $('[data-week]').replaceChildren(
    ...DAYS.map(([name, date], day) =>
      el(
        'li',
        { 'aria-current': day === TODAY ? 'date' : null },
        el('h2', {}, name, el('small', {}, `${date}. März`)),
        el('div', { class: 'cq-timetable-lane' }, ...lane(day, 'left', 'width')),
        el(
          'p',
          { class: 'cq-timetable-sum' },
          hours(worked(day)),
          el('small', {}, `Soll ${hours(TARGET)}`),
        ),
      ),
    ),
  );
  $('[data-strip]').replaceChildren(
    ...DAYS.map(([name, date], day) =>
      el(
        'button',
        {
          type: 'button',
          'aria-pressed': String(day === state.day),
          'aria-label': `${name}, ${date}. März`,
          onclick: () => {
            state.day = day;
            renderWeek();
            $('[data-strip] [aria-pressed="true"]').focus();
          },
        },
        name.slice(0, 2),
        el('b', {}, String(date)),
      ),
    ),
  );
  $('[data-day-title]').replaceChildren(
    DAYS[state.day][0],
    el('small', {}, `${hours(worked(state.day))} von ${hours(TARGET)} Stunden`),
  );
  $('[data-day]').replaceChildren(
    ...ticks.map((hour) =>
      el('i', { 'aria-hidden': 'true', style: `top: ${share(hour * 60 - START)}` }, String(hour)),
    ),
    ...lane(state.day, 'top', 'height'),
  );
  const count = state.mine.filter((request) => !request.outcome).length;
  $('[data-open-text]').textContent = count
    ? `${count === 1 ? 'Ein Antrag' : `${count} Anträge`} von Ihnen ${count === 1 ? 'wartet' : 'warten'} auf eine Entscheidung.`
    : 'In dieser Woche ist nichts offen.';
}

function renderBookings() {
  $('[data-bookings]').replaceChildren(
    ...[...state.blocks]
      .sort((left, right) => right.day - left.day || right.from - left.from)
      .map((block) => {
        const [name, date] = DAYS[block.day];
        const time =
          block.to === null
            ? `seit ${clock(block.from)}`
            : `${clock(block.from)} bis ${clock(block.to)}`;
        return el(
          'tr',
          {},
          el('th', { scope: 'row' }, `${name.slice(0, 2)}, ${date}.3.2026`),
          el('td', {}, time, el('small', {}, 'Arbeit')),
          el('td', { class: 'cq-num' }, block.to === null ? '' : hours(block.to - block.from)),
          el(
            'td',
            { class: 'cq-num' },
            block.to === null
              ? ''
              : el(
                  'button',
                  {
                    type: 'button',
                    class: 'cq-btn-ghost cq-btn-sm',
                    'aria-label': `Buchung vom ${date}. März 2026, ${clock(block.from)} korrigieren`,
                    onclick: () => openCorrection(block),
                  },
                  'Korrigieren',
                ),
          ),
        );
      }),
  );
}

function openCorrection(block) {
  state.correcting = block;
  const form = $('[data-correction]');
  form.hidden = false;
  form.elements.from.value = clock(block.from);
  form.elements.to.value = clock(block.to);
  form.elements.reason.value = '';
  const title = $('[data-correction-title]');
  title.textContent = `Buchung vom ${DAYS[block.day][1]}. März 2026 korrigieren`;
  title.focus();
}

function sendCorrection(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const [from, to] = [minutesOf(form.elements.from.value), minutesOf(form.elements.to.value)];
  form.elements.to.setCustomValidity(to > from ? '' : 'Das Ende muss nach dem Beginn liegen.');
  if (!form.reportValidity()) return;
  const block = state.correcting;
  const date = `${DAYS[block.day][1]}. März 2026`;
  state.mine.unshift({
    person: 'Lea Leitung',
    kind: 'Korrektur einer Buchung',
    line: `Korrektur, ${date}, ${clock(from)}–${clock(to)}`,
    filed: '12. März 2026',
    due: 'bis 18. März 2026',
    waitsFor: 'Hanna Personal',
    facts: [
      ['Bisher', `${date}, ${clock(block.from)}–${clock(block.to)}, Arbeit`],
      ['Neu', `${date}, ${clock(from)}–${clock(to)}, Arbeit`],
      ['Begründung', form.elements.reason.value.trim()],
    ],
  });
  form.hidden = true;
  say('[data-booking-status]', 'Die Korrektur ist beantragt. Sie steht unter „Meine Anträge“.');
  renderWeek();
}

function say(region, text) {
  $(region).replaceChildren(...(text ? [el('p', { class: 'cq-status-ok' }, text)] : []));
}

/** Phones show the list or one request, wider screens both. */
function closeOnPhone() {
  if (window.matchMedia('(width <= 60rem)').matches) delete $('[data-split]').dataset.open;
  else $('[data-split]').dataset.open = 'true';
}

function renderRequests() {
  const waiting = state.requests.filter((request) => !request.outcome);
  const count = $('[data-count]');
  count.textContent = String(waiting.length);
  count.hidden = waiting.length === 0;
  const items = state.list === 'waiting' ? waiting : state.mine;
  for (const button of document.querySelectorAll('[data-list]'))
    button.setAttribute('aria-pressed', String(button.dataset.list === state.list));
  const empty = $('[data-no-requests]');
  empty.hidden = items.length > 0;
  empty.textContent =
    state.list === 'waiting'
      ? 'Zurzeit wartet kein Antrag auf Ihre Entscheidung.'
      : 'Sie haben noch keinen Antrag gestellt.';
  state.open = Math.min(state.open, Math.max(items.length - 1, 0));
  $('[data-requests]').replaceChildren(
    ...items.map((request, index) =>
      el(
        'li',
        {},
        el(
          'button',
          {
            type: 'button',
            'aria-current': index === state.open ? 'true' : null,
            onclick: () => {
              state.open = index;
              say('[data-request-status]', '');
              renderRequests();
              $('[data-split]').dataset.open = 'true';
              $('#request-title').focus();
            },
          },
          el('strong', {}, request.person),
          el('span', {}, request.line),
          el('small', { 'data-overdue': request.overdue ? 'true' : null }, request.due),
        ),
      ),
    ),
  );
  $('[data-request]').replaceChildren(...(items[state.open] ? [detail(items[state.open])] : []));
}

function detail(request) {
  const own = state.list === 'mine';
  const note = el('textarea', { rows: '3', maxlength: '1000', id: 'note' });
  const decide = (outcome) => {
    note.setCustomValidity(
      outcome === 'abgelehnt' && !note.value.trim() ? 'Bitte begründen Sie die Ablehnung.' : '',
    );
    if (!note.reportValidity()) return;
    request.outcome = outcome;
    say('[data-request-status]', `${request.kind} von ${request.person}: ${outcome}.`);
    closeOnPhone();
    renderRequests();
    $('[data-view="antraege"] h1').focus();
  };
  return el(
    'article',
    { class: 'cq-detail', 'aria-labelledby': 'request-title' },
    el(
      'button',
      {
        type: 'button',
        class: 'cq-btn-link cq-split-back',
        onclick: closeOnPhone,
      },
      'Zurück zur Liste',
    ),
    el(
      'h2',
      { id: 'request-title', tabindex: '-1' },
      own ? request.kind : `${request.kind}: ${request.person}`,
    ),
    el(
      'ol',
      { class: 'cq-route', 'aria-label': 'Weg des Antrags' },
      el(
        'li',
        { 'data-state': 'done' },
        el('strong', {}, `Gestellt von ${request.person}`),
        request.filed,
      ),
      el(
        'li',
        { 'data-state': 'current', 'aria-current': 'step' },
        el('strong', {}, `Wartet auf ${request.waitsFor ?? 'Lea Leitung'}`),
        request.due,
      ),
    ),
    el(
      'dl',
      { class: 'cq-kv-grid' },
      ...request.facts.map(([term, value]) =>
        el('div', {}, el('dt', {}, term), el('dd', {}, value)),
      ),
    ),
    own
      ? null
      : el(
          'section',
          { 'aria-labelledby': 'decision-title' },
          el('h3', { id: 'decision-title' }, 'Entscheiden'),
          el(
            'div',
            { class: 'cq-form-field' },
            el('label', { class: 'cq-form-label', for: 'note' }, `Anmerkung für ${request.person}`),
            note,
            el('p', { class: 'cq-form-hint' }, 'Bei einer Ablehnung nötig.'),
          ),
          el(
            'div',
            { class: 'cq-inline-actions' },
            el('button', { type: 'button', onclick: () => decide('genehmigt') }, 'Genehmigen'),
            el(
              'button',
              {
                type: 'button',
                class: 'cq-btn-secondary',
                onclick: () => decide('abgelehnt'),
              },
              'Ablehnen',
            ),
          ),
        ),
  );
}

function show(focus) {
  const wanted = window.location.hash.slice(1);
  const view = ['woche', 'buchungen', 'antraege'].includes(wanted) ? wanted : 'woche';
  for (const section of document.querySelectorAll('[data-view]'))
    section.hidden = section.dataset.view !== view;
  for (const link of document.querySelectorAll('[data-area]')) {
    const active = link.dataset.area.split(' ').includes(view);
    link.toggleAttribute('data-active', active);
    if (active) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
  for (const link of document.querySelectorAll('[data-demo-view]')) {
    if (link.dataset.demoView === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  $('[data-pages]').hidden = view === 'antraege';
  renderWeek();
  renderBookings();
  renderRequests();
  if (focus) $(`[data-view="${view}"] h1`).focus();
}

$('[data-punch]').addEventListener('click', () => {
  const open = running();
  if (open) open.to = NOW;
  else state.blocks.push({ day: TODAY, from: NOW, to: null });
  renderWeek();
});
$('[data-correction]').addEventListener('submit', sendCorrection);
$('[data-correction]').addEventListener('input', () =>
  $('[data-correction]').elements.to.setCustomValidity(''),
);
$('[data-cancel]').addEventListener('click', () => {
  $('[data-correction]').hidden = true;
  $('[data-view="buchungen"] h1').focus();
});
for (const button of document.querySelectorAll('[data-list]'))
  button.addEventListener('click', () => {
    state.list = button.dataset.list;
    state.open = 0;
    say('[data-request-status]', '');
    renderRequests();
  });
$('[data-demo-reset]').addEventListener('click', () => window.location.reload());
const themeButton = $('[data-demo-theme]');
const dark = () =>
  document.documentElement.dataset.theme
    ? document.documentElement.dataset.theme === 'dark'
    : window.matchMedia('(prefers-color-scheme: dark)').matches;
const nameTheme = () => (themeButton.textContent = dark() ? 'Hell anzeigen' : 'Dunkel anzeigen');
themeButton.addEventListener('click', () => {
  document.documentElement.dataset.theme = dark() ? 'light' : 'dark';
  nameTheme();
});
window.addEventListener('hashchange', () => show(true));
nameTheme();
closeOnPhone();
show(false);
