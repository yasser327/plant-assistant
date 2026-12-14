// The tools the assistant may call, as an MCP server lists them, and what each one does on the plant.
// Every tool reads the plant except acknowledge_alarm, which records that the operator has seen an alarm. The
// assistant gets no tool that starts, stops or resets equipment: a restart after a trip stays a decision for a
// person at the machine, who checks why it tripped first.

const LINE_IDS = ['L1', 'L2'];
const MAX_MINUTES = 60;

const READ_ONLY = { readOnlyHint: true };

export const PLANT_TOOLS = [
  {
    name: 'get_plant_overview',
    title: 'Plant overview',
    description: 'The state of each production line (running or stopped, and why it stopped), every reading of its '
      + 'equipment, and the alarms still in the alarm list. Call it first to see what is going on.',
    inputSchema: { type: 'object', properties: {} },
    annotations: READ_ONLY,
  },
  {
    name: 'get_equipment_trend',
    title: 'Equipment trend',
    description: 'The readings of one piece of equipment over the last minutes, one sample per minute, to see how a '
      + 'value moved before an alarm or a trip. Tags: T-101, P-101, M-101 (line 1), T-201, P-201, M-201 (line 2).',
    inputSchema: {
      type: 'object',
      properties: {
        tag: { type: 'string', description: 'The equipment tag, such as P-201.' },
        minutes: { type: 'number', minimum: 1, maximum: MAX_MINUTES, description: 'How far back to look. 30 when left out.' },
      },
      required: ['tag'],
    },
    annotations: READ_ONLY,
  },
  {
    name: 'list_alarms',
    title: 'Alarm history',
    description: 'Alarms raised in the last minutes, newest first, including the ones that have cleared and the ones '
      + 'already acknowledged, optionally for one line only.',
    inputSchema: {
      type: 'object',
      properties: {
        minutes: { type: 'number', minimum: 1, maximum: MAX_MINUTES, description: 'How far back to look. 60 when left out.' },
        line: { type: 'string', enum: LINE_IDS, description: 'Only the alarms of this line. Both lines when left out.' },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'get_event_log',
    title: 'Event log',
    description: 'The plant\'s event log in time order: trips, line stops, alarms raised and cleared, acknowledgements '
      + 'and valve actions. Use it to explain why something happened.',
    inputSchema: {
      type: 'object',
      properties: {
        minutes: { type: 'number', minimum: 1, maximum: MAX_MINUTES, description: 'How far back to look. 60 when left out.' },
        line: { type: 'string', enum: LINE_IDS, description: 'Only the events of this line. Both lines when left out.' },
      },
    },
    annotations: READ_ONLY,
  },
  {
    name: 'acknowledge_alarm',
    title: 'Acknowledge alarm',
    description: 'Records that the operator has seen an alarm, with an optional note. It does not reset a trip, '
      + 'restart a line or change any reading. Only call it when the operator asks to acknowledge that alarm.',
    inputSchema: {
      type: 'object',
      properties: {
        alarmId: { type: 'string', description: 'The alarm id from the alarm list, such as ALM-0003.' },
        note: { type: 'string', maxLength: 200, description: 'A short note from the operator, such as who will check the pump.' },
      },
      required: ['alarmId'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
];

// Minutes the model sent, which it may write as text such as "15". Missing means `fallback`.
function readMinutes(value, fallback) {
  if (value === undefined || value === null) {
    return { minutes: fallback };
  }
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number) || number < 1 || number > MAX_MINUTES) {
    return { error: `minutes must be a number from 1 to ${MAX_MINUTES}, or left out. It was ${JSON.stringify(value)}.` };
  }
  return { minutes: number };
}

function readLine(value) {
  if (value === undefined || value === null) {
    return { line: null };
  }
  const line = typeof value === 'string' ? value.trim().toUpperCase() : value;
  return LINE_IDS.includes(line) ? { line } : { error: `line must be L1 or L2, or left out. It was ${JSON.stringify(value)}.` };
}

function trend(plant, args) {
  const tag = typeof args.tag === 'string' ? args.tag.trim().toUpperCase() : '';
  const item = plant.equipment[tag];
  if (!item) {
    return { error: `No equipment has the tag ${JSON.stringify(args.tag)}. Tags: ${Object.keys(plant.equipment).join(', ')}.` };
  }
  const read = readMinutes(args.minutes, 30);
  if ('error' in read) {
    return read;
  }
  const since = plant.now - read.minutes * 60_000;
  // One sample per minute keeps the answer short enough for the model to read whole.
  // The plant samples every 10 seconds, so every sixth sample, counted back from the latest, is one a minute.
  const recent = (plant.history[tag] ?? []).filter((sample) => sample.time >= since);
  const samples = recent.filter((_, index) => (recent.length - 1 - index) % 6 === 0);
  return {
    equipment: plant.equipmentView(item),
    samples: samples.map(({ time, ...values }) => ({ time: new Date(time).toISOString(), ...values })),
  };
}

function alarms(plant, args) {
  const read = readMinutes(args.minutes, 60);
  const line = readLine(args.line);
  if ('error' in read || 'error' in line) {
    return 'error' in read ? read : line;
  }
  const since = plant.now - read.minutes * 60_000;
  const found = plant.alarms
    .filter((alarm) => (alarm.raisedAt >= since || alarm.active) && (!line.line || alarm.line === line.line))
    .reverse()
    .map((alarm) => plant.alarmView(alarm));
  return { alarms: found };
}

function events(plant, args) {
  const read = readMinutes(args.minutes, 60);
  const line = readLine(args.line);
  if ('error' in read || 'error' in line) {
    return 'error' in read ? read : line;
  }
  const since = plant.now - read.minutes * 60_000;
  const found = plant.events
    .filter((event) => event.time >= since && (!line.line || event.line === line.line || event.line === null))
    .map((event) => ({ ...event, time: new Date(event.time).toISOString() }));
  return { events: found };
}

function acknowledge(plant, args) {
  if (typeof args.alarmId !== 'string' || args.alarmId.trim() === '') {
    return { error: 'alarmId must be an alarm id from the alarm list, such as ALM-0003.' };
  }
  const note = typeof args.note === 'string' ? args.note.trim().slice(0, 200) : '';
  return plant.acknowledge(args.alarmId.trim().toUpperCase(), note);
}

const HANDLERS = {
  get_plant_overview: (plant) => plant.snapshot(),
  get_equipment_trend: trend,
  list_alarms: alarms,
  get_event_log: events,
  acknowledge_alarm: acknowledge,
};

// Runs a tool on the plant. The result is what the model reads; `{ error }` is a mistake the model can correct.
export function callPlantTool(plant, name, args = {}) {
  const handler = HANDLERS[name];
  if (!handler) {
    return { error: `Unknown tool ${name}.` };
  }
  return handler(plant, args ?? {});
}
