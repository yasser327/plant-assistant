// The live overview of the operator page: it reads /api/state every two seconds and redraws the lines and the
// alarm list. Values outside their limits are drawn in red, everything else stays grey.

const SEVERITY_COLOURS = { critical: 'var(--critical)', high: 'var(--high)', medium: 'var(--medium)', low: 'var(--low)' };

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (name === 'style') {
      Object.assign(node.style, value);
    } else {
      node.setAttribute(name, value);
    }
  }
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}

// The text of an item's reading, and whether it is outside its alarm limit.
function reading(item) {
  switch (item.kind) {
    case 'tank':
      return [`${item.level} %${item.refilling ? ' (refilling)' : ''}`, item.level < 20];
    case 'pump':
      return [item.tripped ? 'TRIPPED' : `${item.current.toFixed(2)} A`, item.tripped || item.current >= 13.5];
    default:
      return [item.running ? `${item.speed} rpm, ${item.temperature} °C` : `stopped, ${item.temperature} °C`, item.temperature >= 80];
  }
}

function lineCard(line) {
  const rows = line.equipment.map((item) => {
    const [text, abnormal] = reading(item);
    return element('tr', {},
      element('td', {}, item.tag),
      element('td', {}, item.name),
      element('td', { class: `value${abnormal ? ' abnormal' : ''}` }, text));
  });
  return element('div', { class: 'card', style: { marginBottom: '16px' } },
    element('h2', {}, line.name, element('span', { class: `state ${line.state}` }, line.state)),
    line.stopReason ? element('p', { class: 'reason' }, line.stopReason) : null,
    element('table', {},
      element('thead', {}, element('tr', {}, element('th', {}, 'Tag'), element('th', {}, 'Equipment'),
        element('th', { style: { textAlign: 'right' } }, 'Reading'))),
      element('tbody', {}, ...rows)));
}

function alarmRow(alarm) {
  const time = new Date(alarm.raisedAt).toLocaleTimeString();
  return element('div', { class: `alarm${alarm.state.startsWith('cleared') ? ' cleared' : ''}` },
    element('span', { class: 'mark', style: { background: SEVERITY_COLOURS[alarm.severity] } }),
    element('div', {}, element('strong', {}, `${alarm.id} · ${alarm.tag}`), element('div', {}, alarm.message)),
    element('div', { class: 'meta' }, time, element('br'), alarm.state));
}

function draw(state) {
  document.getElementById('clock').textContent = new Date(state.time).toLocaleTimeString();
  document.getElementById('lines').replaceChildren(...state.lines.map(lineCard));
  const list = state.alarms.slice().reverse();
  document.getElementById('alarms').replaceChildren(
    ...(list.length > 0 ? list.map(alarmRow) : [element('p', { class: 'none' }, 'No alarms.')]));
}

async function refresh() {
  try {
    const response = await fetch('/api/state');
    if (response.ok) {
      draw(await response.json());
    }
  } catch {
    // The server restarts or the network drops: the next refresh tries again.
  }
}

refresh();
setInterval(refresh, 2000);
