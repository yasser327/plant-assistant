// A small simulated plant: two production lines with a tank, a pump and a motor each, the alarms their
// readings raise, and an event log. The simulation advances one second per step and is deterministic for a
// given seed, so the tests can check the same story the demo shows.
//
// The story the plant starts with, 30 minutes before the server starts:
// - Line 2's feed pump P-201 has a worn bearing. Its current climbs, raises a high-current warning, and the
//   pump trips on overcurrent. The line's interlock then stops the agitator, so line 2 stands still.
// - Line 1's tank T-101 drains while the line runs and refills from a supply valve when it gets low, so its
//   low-level alarm comes and goes.
// - Line 1's conveyor motor M-101 ran hot for a few minutes early on, then cooled down: a cleared alarm in the
//   history.

// Alarm limits, in the units of each reading.
export const LIMITS = {
  pumpCurrentHigh: 13.5,
  pumpCurrentHighClear: 13,
  pumpCurrentTrip: 15,
  motorTempHigh: 80,
  motorTempHighClear: 77,
  tankLevelLow: 20,
  tankLevelLowClear: 22,
  tankLevelRefillStart: 15,
  tankLevelRefillStop: 60,
};

// Seconds into the simulation at which the scripted faults start.
const SCENARIO = {
  motorHeatFrom: 300,
  motorHeatTo: 640,
  pumpWearFrom: 600,
  pumpWearAmpsPerSecond: 0.0105,
};

const HISTORY_SAMPLE_SECONDS = 10;
const HISTORY_KEEP_SECONDS = 60 * 60;

// A small seeded random generator (mulberry32), so a run with the same seed gives the same readings.
function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function equipmentOf() {
  return {
    'T-101': { tag: 'T-101', line: 'L1', kind: 'tank', name: 'Product buffer tank', level: 35, unit: '%', refilling: false },
    'P-101': { tag: 'P-101', line: 'L1', kind: 'pump', name: 'Transfer pump', running: true, tripped: false, current: 10, unit: 'A' },
    'M-101': { tag: 'M-101', line: 'L1', kind: 'motor', name: 'Filler conveyor motor', running: true, speed: 1450, temperature: 60 },
    'T-201': { tag: 'T-201', line: 'L2', kind: 'tank', name: 'Mixing tank', level: 55, unit: '%', refilling: false },
    'P-201': { tag: 'P-201', line: 'L2', kind: 'pump', name: 'Feed pump', running: true, tripped: false, current: 10, unit: 'A' },
    'M-201': { tag: 'M-201', line: 'L2', kind: 'motor', name: 'Agitator motor', running: true, speed: 960, temperature: 58 },
  };
}

export class Plant {
  constructor({ seed = 1, startTime = Date.now() } = {}) {
    this.random = randomFrom(seed);
    this.elapsed = 0;
    this.now = startTime;
    this.equipment = equipmentOf();
    this.lines = {
      L1: { id: 'L1', name: 'Line 1 (filling)', running: true, stopReason: null, stoppedAt: null },
      L2: { id: 'L2', name: 'Line 2 (mixing)', running: true, stopReason: null, stoppedAt: null },
    };
    this.alarms = [];
    this.events = [];
    this.history = {};
    this.nextAlarmNumber = 1;
    this.log('info', null, 'Simulation started, both lines running.');
    this.sample();
  }

  // Advances the plant by one second, ending at `now` (milliseconds since 1970).
  step(now = this.now + 1000) {
    this.elapsed += 1;
    this.now = now;
    this.updateTanks();
    this.updatePumps();
    this.updateMotors();
    this.applyInterlocks();
    this.updateAlarms();
    if (this.elapsed % HISTORY_SAMPLE_SECONDS === 0) {
      this.sample();
    }
  }

  noise(spread) {
    return (this.random() - 0.5) * 2 * spread;
  }

  updateTanks() {
    const tank = this.equipment['T-101'];
    if (tank.level <= LIMITS.tankLevelRefillStart && !tank.refilling) {
      tank.refilling = true;
      this.log('info', 'L1', 'T-101 supply valve opened to refill the tank.');
    }
    if (tank.level >= LIMITS.tankLevelRefillStop && tank.refilling) {
      tank.refilling = false;
      this.log('info', 'L1', 'T-101 supply valve closed, tank refilled.');
    }
    const draw = this.lines.L1.running ? 0.012 : 0;
    tank.level = Math.min(100, Math.max(0, tank.level - draw + (tank.refilling ? 0.08 : 0)));

    // The mixing tank holds steady while the feed pump runs and slowly settles when it stops.
    const mix = this.equipment['T-201'];
    const feed = this.equipment['P-201'].running ? 0 : -0.002;
    mix.level = Math.min(100, Math.max(0, mix.level + feed + this.noise(0.01)));
  }

  updatePumps() {
    for (const tag of ['P-101', 'P-201']) {
      const pump = this.equipment[tag];
      if (!pump.running) {
        pump.current = 0;
        continue;
      }
      let current = 10 + this.noise(0.3);
      if (tag === 'P-201' && this.elapsed > SCENARIO.pumpWearFrom) {
        current += (this.elapsed - SCENARIO.pumpWearFrom) * SCENARIO.pumpWearAmpsPerSecond;
      }
      pump.current = current;
      if (current >= LIMITS.pumpCurrentTrip) {
        pump.running = false;
        pump.tripped = true;
        pump.current = 0;
        this.log('trip', pump.line, `${tag} tripped on overcurrent at ${round(current, 2)} A (trip limit ${LIMITS.pumpCurrentTrip} A).`);
      }
    }
  }

  updateMotors() {
    for (const tag of ['M-101', 'M-201']) {
      const motor = this.equipment[tag];
      const nominalSpeed = tag === 'M-101' ? 1450 : 960;
      const heat = tag === 'M-101' && this.elapsed > SCENARIO.motorHeatFrom && this.elapsed < SCENARIO.motorHeatTo
        ? 25 * Math.sin(((this.elapsed - SCENARIO.motorHeatFrom) / (SCENARIO.motorHeatTo - SCENARIO.motorHeatFrom)) * Math.PI)
        : 0;
      const target = motor.running ? 60 + heat : 25;
      motor.speed = motor.running ? nominalSpeed + this.noise(5) : 0;
      // The winding temperature follows its target with a lag, as a real motor's does.
      motor.temperature += (target - motor.temperature) * 0.02 + this.noise(0.05);
    }
  }

  // A line runs only while its pump runs: a tripped pump stops the line's motor and the line.
  applyInterlocks() {
    for (const line of Object.values(this.lines)) {
      const pumpTag = line.id === 'L1' ? 'P-101' : 'P-201';
      const motorTag = line.id === 'L1' ? 'M-101' : 'M-201';
      const pump = this.equipment[pumpTag];
      if (line.running && !pump.running) {
        line.running = false;
        line.stoppedAt = this.now;
        line.stopReason = `Interlock: feed pump ${pumpTag} tripped on overcurrent, so ${motorTag} was stopped.`;
        this.equipment[motorTag].running = false;
        this.log('stop', line.id, `${line.name} stopped. ${line.stopReason}`);
      }
    }
  }

  // Whether a reading is past its limit, with a deadband: an active alarm clears only once the reading is back past
  // `clear`, so a noisy reading near the limit does not raise and clear the alarm every second (a chattering alarm).
  beyond(key, value, raise, clear, below = false) {
    const limit = this.alarmActive(key) ? clear : raise;
    return below ? value < limit : value >= limit;
  }

  // Raises an alarm when its condition starts and marks it cleared when the condition ends. An alarm stays in
  // the list until it is both cleared and acknowledged, as an operator's alarm list keeps it (ISA-18.2).
  updateAlarms() {
    const conditions = [
      {
        key: 'P-201:current-high', tag: 'P-201', line: 'L2', severity: 'high',
        active: this.beyond('P-201:current-high', this.equipment['P-201'].current, LIMITS.pumpCurrentHigh, LIMITS.pumpCurrentHighClear),
        message: `P-201 motor current high (above ${LIMITS.pumpCurrentHigh} A).`,
      },
      {
        key: 'P-201:trip', tag: 'P-201', line: 'L2', severity: 'critical',
        active: this.equipment['P-201'].tripped,
        message: 'P-201 tripped on overcurrent. Line 2 stopped by interlock.',
      },
      {
        key: 'M-101:temp-high', tag: 'M-101', line: 'L1', severity: 'medium',
        active: this.beyond('M-101:temp-high', this.equipment['M-101'].temperature, LIMITS.motorTempHigh, LIMITS.motorTempHighClear),
        message: `M-101 winding temperature high (above ${LIMITS.motorTempHigh} °C).`,
      },
      {
        key: 'T-101:level-low', tag: 'T-101', line: 'L1', severity: 'low',
        active: this.beyond('T-101:level-low', this.equipment['T-101'].level, LIMITS.tankLevelLow, LIMITS.tankLevelLowClear, true),
        message: `T-101 level low (below ${LIMITS.tankLevelLow} %).`,
      },
    ];
    for (const condition of conditions) {
      const open = this.alarms.find((alarm) => alarm.key === condition.key && alarm.active);
      if (condition.active && !open) {
        const alarm = {
          id: `ALM-${String(this.nextAlarmNumber).padStart(4, '0')}`,
          key: condition.key,
          tag: condition.tag,
          line: condition.line,
          severity: condition.severity,
          message: condition.message,
          raisedAt: this.now,
          active: true,
          clearedAt: null,
          acknowledged: false,
          acknowledgedAt: null,
          acknowledgeNote: null,
        };
        this.nextAlarmNumber += 1;
        this.alarms.push(alarm);
        this.log('alarm', condition.line, `${alarm.id} raised (${alarm.severity}): ${alarm.message}`);
      }
      if (!condition.active && open) {
        open.active = false;
        open.clearedAt = this.now;
        this.log('alarm', condition.line, `${open.id} returned to normal: ${open.message}`);
      }
    }
  }

  alarmActive(key) {
    return this.alarms.some((alarm) => alarm.key === key && alarm.active);
  }

  // Acknowledging tells the plant an operator has seen the alarm. It does not reset a trip or change a reading.
  acknowledge(alarmId, note = '') {
    const alarm = this.alarms.find((item) => item.id === alarmId);
    if (!alarm) {
      return { error: `No alarm has the id ${JSON.stringify(alarmId)}. List the alarms to see their ids.` };
    }
    if (alarm.acknowledged) {
      return { error: `${alarm.id} was already acknowledged at ${new Date(alarm.acknowledgedAt).toISOString()}.` };
    }
    alarm.acknowledged = true;
    alarm.acknowledgedAt = this.now;
    alarm.acknowledgeNote = note || null;
    this.log('ack', alarm.line, `${alarm.id} acknowledged by the operator through the assistant.${note ? ` Note: ${note}` : ''}`);
    return { alarm: this.alarmView(alarm) };
  }

  log(type, line, message) {
    this.events.push({ time: this.now, type, line, message });
  }

  sample() {
    for (const item of Object.values(this.equipment)) {
      const series = this.history[item.tag] ?? (this.history[item.tag] = []);
      series.push({ time: this.now, ...this.readingsOf(item) });
      while (series.length > 0 && series[0].time < this.now - HISTORY_KEEP_SECONDS * 1000) {
        series.shift();
      }
    }
  }

  readingsOf(item) {
    switch (item.kind) {
      case 'tank':
        return { level: round(item.level) };
      case 'pump':
        return { current: round(item.current, 2) };
      default:
        return { speed: Math.round(item.speed), temperature: round(item.temperature) };
    }
  }

  equipmentView(item) {
    const state = item.kind === 'tank'
      ? { refilling: item.refilling }
      : { running: item.running, ...(item.kind === 'pump' ? { tripped: item.tripped } : {}) };
    return { tag: item.tag, name: item.name, line: item.line, kind: item.kind, ...state, ...this.readingsOf(item) };
  }

  alarmView(alarm) {
    const iso = (time) => (time === null ? null : new Date(time).toISOString());
    return {
      id: alarm.id,
      tag: alarm.tag,
      line: alarm.line,
      severity: alarm.severity,
      message: alarm.message,
      state: `${alarm.active ? 'active' : 'cleared'}, ${alarm.acknowledged ? 'acknowledged' : 'unacknowledged'}`,
      raisedAt: iso(alarm.raisedAt),
      clearedAt: iso(alarm.clearedAt),
      acknowledgedAt: iso(alarm.acknowledgedAt),
      acknowledgeNote: alarm.acknowledgeNote,
    };
  }

  lineView(line) {
    return {
      id: line.id,
      name: line.name,
      state: line.running ? 'running' : 'stopped',
      stopReason: line.stopReason,
      stoppedAt: line.stoppedAt === null ? null : new Date(line.stoppedAt).toISOString(),
      equipment: Object.values(this.equipment).filter((item) => item.line === line.id).map((item) => this.equipmentView(item)),
    };
  }

  // What an operator's overview screen shows: each line, the alarms still in the list, and the time.
  snapshot() {
    return {
      time: new Date(this.now).toISOString(),
      lines: Object.values(this.lines).map((line) => this.lineView(line)),
      alarms: this.alarms.filter((alarm) => alarm.active || !alarm.acknowledged).map((alarm) => this.alarmView(alarm)),
    };
  }
}

// A plant whose story has already run for `minutes`, ending now, so the demo opens with a history to ask about.
export function plantWithHistory({ seed = 1, minutes = 30, now = Date.now() } = {}) {
  const seconds = minutes * 60;
  const plant = new Plant({ seed, startTime: now - seconds * 1000 });
  for (let i = 1; i <= seconds; i += 1) {
    plant.step(now - (seconds - i) * 1000);
  }
  return plant;
}
