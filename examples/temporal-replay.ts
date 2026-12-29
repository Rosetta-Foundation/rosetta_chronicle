import {
  parseIntervalRequest,
  projectIntervals,
} from '../src/utils/temporal-intervals.utils';
import example from './temporal-intervals.json';

/** Store the visitor's choice, never the palette inferred from the device. */
function bindAppearance(
  menu: HTMLSelectElement,
  key: string,
  apply: (theme: string) => void,
) {
  const media = window.matchMedia('(prefers-color-scheme: dark)');
  const valid = (value: string | null) =>
    Array.from(menu.options).some((option) => option.value === value);
  try {
    const saved = localStorage.getItem(key);
    if (saved && valid(saved)) menu.value = saved;
  } catch {
    /* Storage is optional. */
  }
  function refresh() {
    const system = menu.value === 'system';
    const resolved = system
      ? media.matches
        ? 'midnight'
        : 'daylight'
      : menu.value;
    apply(resolved);
    menu.title = system
      ? 'Following device · ' + (media.matches ? 'Dark' : 'Light')
      : 'Appearance override · Choose System to follow your device';
  }
  menu.addEventListener('change', () => {
    refresh();
    try {
      if (menu.value === 'system') localStorage.removeItem(key);
      else localStorage.setItem(key, menu.value);
    } catch {
      /* Keep the choice for this page. */
    }
  });
  media.addEventListener('change', () => {
    if (menu.value === 'system') refresh();
  });
  refresh();
}

const picker = document.querySelector<HTMLSelectElement>('#theme');
if (picker)
  bindAppearance(picker, 'chronicle-replay-theme', (theme) => {
    document.documentElement.dataset.riTheme = theme;
  });

type Part = [number, number | null, string, string];
function get(id: string) {
  const element = document.getElementById(id);
  if (!element) throw Error('Missing replay control ' + id);
  return element;
}
const end = document.querySelector<HTMLInputElement>('#end');
if (!end) throw Error('Missing time control');
const slider = end;
const steps = [
  ...document.querySelectorAll<HTMLButtonElement>('button[data-step]'),
];
const minute = 60000;
const clock = (ms: number) =>
  Math.floor(ms / minute) +
  ':' +
  String(Math.floor(ms / 1000) % 60).padStart(2, '0');
let step = 0;
function draw() {
  const records = example.records.slice(0, [3, 4, 7, 8][step]);
  const callEnd = Number(slider.value);
  if (step === 3 && records[7].end !== undefined)
    records[7] = {
      ...records[7],
      end: new Date(Date.parse(example.start) + callEnd * minute).toISOString(),
    };
  const result = projectIntervals(
    parseIntervalRequest({ ...example, records }),
  );
  const { elapsedMs, totals, activities, segments, concurrentEngagementMs } =
    result;
  const puzzle = activities[0];
  steps.forEach((button, i) =>
    button.setAttribute('aria-pressed', String(i === step)),
  );
  get('options').hidden = step !== 3;
  get('value').textContent = clock(callEnd * minute);
  get('focus').textContent = clock(totals.foregroundMs);
  get('puzzle').textContent =
    step < 2 ? 'Unknown' : clock(puzzle.reportedEngagedMs);
  get('overlap').textContent =
    step < 2 ? 'Unknown' : clock(concurrentEngagementMs);
  get('caption').textContent = [
    'The board stayed in focus. Two actions were recorded 7 minutes and 59 seconds apart. The player might have been thinking, away, or both.',
    'An idle rule guesses the player stepped away. That guess contributes zero seconds to the reported totals.',
    'The player reports thinking for two minutes, stepping away for three, then playing for three more. The original focus and event records stay intact.',
    'The player also reports a call. Move its end time and watch the overlap change. The same minute can belong to both activities.',
  ][step];
  const chart = get('chart');
  chart.replaceChildren();
  function row(label: string, parts: Part[]) {
    const line = document.createElement('div');
    line.className = 'row';
    const title = document.createElement('span');
    title.textContent = label;
    const track = document.createElement('div');
    track.className = 'track';
    for (const [a, b, kind, text] of parts) {
      const bar = document.createElement('span');
      bar.className = kind;
      bar.style.left = (100 * a) / elapsedMs + '%';
      if (b !== null) bar.style.width = (100 * (b - a)) / elapsedMs + '%';
      bar.title =
        label +
        ' · ' +
        clock(a) +
        (b === null ? '' : ' – ' + clock(b)) +
        ' ' +
        text;
      bar.setAttribute('aria-label', bar.title);
      if (b !== null && b - a >= 2 * minute) bar.textContent = text;
      track.append(bar);
    }
    line.append(title, track);
    chart.append(line);
  }
  const lane = (
    fn: (s: (typeof segments)[number]) => false | [string, string],
  ): Part[] =>
    segments.flatMap<Part>((s) => {
      const state = fn(s);
      if (!state) return [];
      const a = Date.parse(s.start) - Date.parse(result.start);
      return [[a, a + s.durationMs, ...state]];
    });
  row(
    'Game events',
    result.events.map((e) => [e.offsetMs, null, 'dot', e.id]),
  );
  row('Browser', [[0, totals.foregroundMs, 'focus', 'In focus']]);
  row(
    'Hypothesis',
    step >= 1 ? [[0, elapsedMs, 'guess', 'Possibly away']] : [],
  );
  row(
    'Puzzle',
    step < 2
      ? [[0, elapsedMs, 'unknown', 'No report']]
      : lane((s) =>
          s.engaged.includes('puzzle') ? ['on', 'Playing'] : ['off', 'Away'],
        ),
  );
  row(
    'Call',
    lane((s) => s.engaged.includes('call') && ['call', 'On call']),
  );
  row(
    'Overlap',
    lane((s) => s.engaged.length > 1 && ['both', 'Both']),
  );
  get('math').textContent =
    step === 3
      ? clock(puzzle.reportedEngagedMs) +
        ' puzzle + ' +
        clock(activities[1].reportedEngagedMs) +
        ' call − ' +
        clock(concurrentEngagementMs) +
        ' overlap = ' +
        clock(totals.reportedEngagedMs) +
        ' reported in total'
      : clock(totals.unreportedMs) + ' without a report';
  get('raw').textContent = JSON.stringify(result, null, 2);
}
steps.forEach(
  (b, i) =>
    (b.onclick = () => {
      step = i;
      draw();
    }),
);
slider.oninput = draw;
draw();
