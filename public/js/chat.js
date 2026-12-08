// The chat: nothing on screen but the conversation.

import { autosize, h, icon, param, toast } from './common.js';
import { helpSay, sendMessage } from './coach.js';
import { PHASES, splitPhase, visibleWhileStreaming } from './conversation.js';
import { Recorder, speechSupported } from './speech.js';
import { getMoment, updateMoment } from './store.js';

const id = param('id');
let moment;
try {
  moment = getMoment(id);
} catch (err) {
  document.body.append(h('div.loading', null, h('p', null, err.message), h('a.btn', { href: 'index.html' }, 'Back to home')));
  throw err;
}

let items = moment.items;
let mode = moment.mode === 'speak' && speechSupported ? 'speak' : 'type';
let busy = false;

const thread = h('div.thread', { 'aria-live': 'polite' });
const dock = h('div.dock');
const scrollDown = () => window.scrollTo({ top: document.body.scrollHeight });

// --- The conversation -------------------------------------------------------

const coachBubble = (...body) => h('div.coach', null, h('span.mark', null, icon('mark', 14, 2.8)), h('div.body', null, body));

// A divider at the start of each phase, so the student always knows where they are.
const phaseDivider = (n) =>
  h('div.phase', { role: 'separator', 'aria-label': `Phase ${n} of ${PHASES.length}: ${PHASES[n - 1]}` }, h('span', null, `Phase ${n} of ${PHASES.length} · ${PHASES[n - 1]}`));

// Under the first divider: the coach digging for detail is expected, not a sign the answer was wrong.
const phaseOneNote = () =>
  h('p.phase-note', null, "The coach may ask follow-up questions to get more specific details. That's normal: the specifics are what make the next step useful.");

// --- Progress through the four phases ----------------------------------------

const progress = h('nav.progress', { 'aria-label': 'Progress through the chat' });

/** The phase the chat is in: the latest one started. 5 once the coach offers to wrap up, so all four show as done. */
function currentPhase(list, streaming = null) {
  if (list.some((item) => item.widget?.tool === 'offer_wrap_up')) return PHASES.length + 1;
  return Math.max(1, streaming ?? 0, ...list.map((item) => item.phase ?? 0));
}

function drawProgress(current) {
  progress.replaceChildren(
    h(
      'ol',
      null,
      PHASES.map((title, i) => {
        const n = i + 1;
        const state = n < current ? 'done' : n === current ? 'current' : 'next';
        return h(
          `li.${state}`,
          { 'aria-current': state === 'current' ? 'step' : null },
          h('span.dot', { 'aria-hidden': 'true' }, state === 'done' ? icon('check', 12, 3) : String(n)),
          h('span.label', null, h('span.eyebrow', null, `Phase ${n}`), h('b', null, title)),
          h('span.sr-only', null, state === 'done' ? '(done)' : state === 'current' ? '(now)' : '')
        );
      })
    )
  );
}

function widget(item, isLast) {
  const w = item.widget;
  const open = isLast && !w.answered && !busy;
  if (w.tool === 'offer_wrap_up') {
    return h('div.choices', null, h('a.btn.primary', { href: `summary.html?id=${id}` }, 'See what you worked out', icon('arrow', 16, 2.2)));
  }
  const options =
    w.tool === 'offer_earlier_moments'
      ? [
          { label: 'Yes, show me', value: 'yes', style: '.outline' },
          { label: 'Not now', value: 'no', style: '' }
        ]
      : w.options.map((label) => ({ label, value: label, style: '' }));
  return h(
    'div.choices',
    { role: 'group', 'aria-label': w.tool === 'offer_earlier_moments' ? 'Look at earlier moments?' : 'Places to look' },
    options.map((o) =>
      h(`button.chip${o.style}`, { disabled: !open, 'aria-pressed': String(w.picked === o.value), onclick: () => send({ choice: o.value }) }, o.label)
    )
  );
}

function render() {
  drawProgress(currentPhase(items));
  thread.replaceChildren(
    ...items.flatMap((item, i) => {
      if (item.role === 'student') {
        const spoken = item.spoken != null && h('span.eyebrow', null, `Spoken · ${clock(item.spoken)}`);
        return [h('div.student', null, spoken, h('p', null, item.text))];
      }
      const bubble = coachBubble(item.text && h('p', null, item.text), item.widget && widget(item, i === items.length - 1));
      if (!item.phase) return [bubble];
      return item.phase === 1 ? [phaseDivider(1), phaseOneNote(), bubble] : [phaseDivider(item.phase), bubble];
    })
  );
}

const clock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

// --- Sending a message and streaming the reply -------------------------------

async function send({ text = '', choice = '', spokenSeconds } = {}) {
  if (busy) return false;
  busy = true;
  clearSuggestions();

  // Show the student's side straight away, then the coach "typing".
  const before = items;
  items = structuredClone(items);
  const last = items.at(-1);
  if (last?.widget && !last.widget.answered) {
    last.widget.answered = true;
    last.widget.picked = choice || null;
  }
  if (text) items.push({ role: 'student', text, spoken: spokenSeconds ?? null });
  render();
  const reply = h('p');
  const waiting = h('span.dots', { 'aria-label': 'The coach is writing' }, h('i'), h('i'), h('i'));
  const bubble = coachBubble(waiting);
  thread.append(bubble);
  scrollDown();

  let finished = false;
  let raw = '';
  let divider = null;
  try {
    const saved = await sendMessage(id, { text, choice, spokenSeconds }, (piece) => {
      raw += piece;
      const { phase } = splitPhase(raw);
      if (phase && !divider) {
        divider = phaseDivider(phase);
        bubble.before(divider);
        drawProgress(currentPhase(items, phase));
      }
      const shown = visibleWhileStreaming(raw);
      if (!shown) return;
      if (waiting.isConnected) waiting.replaceWith(reply);
      reply.textContent = shown;
      scrollDown();
    });
    items = saved.items;
    finished = true;
  } catch (err) {
    items = before;
    toast(err.message);
  }
  busy = false;
  render();
  scrollDown();
  return finished;
}

// --- Typing ------------------------------------------------------------------

const input = h('textarea', { id: 'msg', rows: 2, placeholder: 'Type it however it comes…' });
const fit = autosize(input);
const suggestions = h('div.suggestions', { hidden: true });

function clearSuggestions() {
  suggestions.hidden = true;
  suggestions.replaceChildren();
}

async function sendTyped() {
  const text = input.value.trim();
  if (!text || busy) return;
  input.value = '';
  fit();
  if (!(await send({ text }))) {
    input.value = text;
    fit();
  }
  input.focus();
}

input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    sendTyped();
  }
});

// "Aa": sentence starters when the box is empty, clearer wordings of a draft.
async function helpMeSayIt(event) {
  const button = event.currentTarget;
  const draft = input.value.trim();
  button.disabled = true;
  try {
    const list = await helpSay(id, draft);
    suggestions.replaceChildren(
      draft ? 'Another way to say it:' : 'Ways to start:',
      ...list.map((s) =>
        h(
          'button.btn.small',
          {
            onclick: () => {
              input.value = draft ? s : `${s.replace(/\s*(…|\.\.\.)\s*$/, '')} `;
              clearSuggestions();
              fit();
              input.focus();
            }
          },
          s
        )
      ),
      h('button.btn.small.quiet', { 'aria-label': 'Close suggestions', onclick: clearSuggestions }, icon('close', 14))
    );
    suggestions.hidden = !list.length;
  } catch (err) {
    toast(err.message);
  }
  button.disabled = false;
}

function setMode(next) {
  if (next === 'speak' && !speechSupported) {
    toast('Speaking needs Chrome, Edge or Safari. You can type here instead.', 'info');
    return;
  }
  mode = next;
  updateMoment(id, { mode });
  drawDock();
  if (mode === 'type') input.focus();
}

const typeComposer = () =>
  h(
    'div.composer',
    null,
    h('label.sr-only', { htmlFor: 'msg' }, 'Your message'),
    input,
    h('button.square.ghost', { 'aria-label': 'Help me say it', title: 'Help me say it', onclick: helpMeSayIt }, 'Aa'),
    h('button.square', { 'aria-label': 'Switch to speaking', title: 'Switch to speaking', onclick: () => setMode('speak') }, icon('mic', 18)),
    h('button.square.send', { 'aria-label': 'Send', onclick: sendTyped }, icon('up', 18, 2.2))
  );

// --- Speaking ----------------------------------------------------------------

const BARS = 48;
let recorder = null;

function speakComposer() {
  const bars = Array.from({ length: BARS }, () => h('i'));
  const levels = new Array(BARS).fill(0);
  const timer = h('span.timer', null, '0:00');
  const live = h('div.student.live', null, h('p'));
  const composer = h('div.composer.speak');
  let tick;

  const showText = (final, interim) => {
    live.firstChild.replaceChildren(final, final && interim ? ' ' : '', h('span.interim', null, interim), h('span.caret'));
    if (!live.isConnected) thread.append(live);
    scrollDown();
  };

  const idle = () => {
    clearInterval(tick);
    recorder = null;
    live.remove();
    composer.classList.remove('recording');
    composer.replaceChildren(
      h('button.square', { 'aria-label': 'Switch to typing', title: 'Switch to typing', onclick: () => setMode('type') }, icon('keyboard', 18)),
      h('span.rec-dot'),
      h('span.wave-hint', null, 'Say it however it comes.'),
      h('button.btn.primary', { style: 'height: 44px', disabled: busy, onclick: record }, icon('mic', 16), 'Start speaking')
    );
  };

  const record = () => {
    recorder = new Recorder({
      onText: showText,
      onLevel: (level) => {
        levels.push(level);
        levels.shift();
        bars.forEach((bar, i) => (bar.style.height = `${4 + Math.round(levels[i] * 28)}px`));
      },
      onError: (message) => {
        toast(message);
        setMode('type');
      }
    });
    recorder.start();
    const started = Date.now();
    tick = setInterval(() => (timer.textContent = clock(Math.round((Date.now() - started) / 1000))), 500);
    composer.classList.add('recording');
    composer.replaceChildren(
      h('button.square', { 'aria-label': 'Stop and switch to typing', title: 'Switch to typing', onclick: () => setMode('type') }, icon('keyboard', 18)),
      h('span.rec-dot'),
      h('div.wave', { 'aria-hidden': 'true' }, bars),
      timer,
      h('button.btn.primary', { style: 'height: 44px', 'aria-label': 'Finish speaking', onclick: done }, h('span', { style: 'width: 12px; height: 12px; border-radius: 2px; background: currentColor' }), 'Done')
    );
    showText('', '');
  };

  const done = async () => {
    const { text, seconds } = await recorder.stop();
    idle();
    if (!text) {
      toast("Didn't catch anything. Try again, or switch to typing.", 'info');
      return;
    }
    await send({ text, spokenSeconds: seconds });
    drawDock();
  };

  idle();
  return composer;
}

function drawDock() {
  recorder?.stop();
  recorder = null;
  document.querySelector('.student.live')?.remove();
  dock.replaceChildren(suggestions, mode === 'speak' ? speakComposer() : typeComposer());
}

// --- Page --------------------------------------------------------------------

document.body.append(
  h(
    'div.chat',
    null,
    h('header', null, h('a.btn.quiet', { href: 'index.html' }, icon('close'), 'Save & leave')),
    h(
      'main',
      null,
      progress,
      h(
        'div.column',
        null,
        h('div.moment-head', null, h('span.eyebrow', null, 'Your moment'), h('h1', null, moment.title)),
        thread,
        h('div.spacer'),
        dock
      )
    )
  )
);
render();
drawDock();
scrollDown();
if (mode === 'type') input.focus();
