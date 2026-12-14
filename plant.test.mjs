// The plant's story, the tools the assistant reads it with, and the server's refusal of requests for other hosts.

import assert from 'node:assert/strict';
import test from 'node:test';
import { allowedHosts, refusalOf } from './guard.mjs';
import { plantWithHistory } from './plant.mjs';
import { callPlantTool, PLANT_TOOLS } from './tools.mjs';

const NOW = Date.parse('2026-12-14T12:00:00Z');
const plant = () => plantWithHistory({ seed: 1, now: NOW });

test('line 2 is stopped by the interlock after P-201 trips on overcurrent, and line 1 keeps running', () => {
  const { lines } = plant().snapshot();
  const [line1, line2] = lines;
  assert.equal(line1.state, 'running');
  assert.equal(line2.state, 'stopped');
  assert.match(line2.stopReason, /P-201 tripped on overcurrent/);
  const pump = line2.equipment.find((item) => item.tag === 'P-201');
  assert.equal(pump.tripped, true);
  assert.equal(pump.current, 0);
});

test('the high-current warning comes before the trip, and a deadband keeps it from chattering', () => {
  const { alarms, events } = plant();
  const warnings = alarms.filter((alarm) => alarm.key === 'P-201:current-high');
  const [trip] = alarms.filter((alarm) => alarm.key === 'P-201:trip');
  assert.equal(warnings.length, 1);
  assert.ok(warnings[0].raisedAt < trip.raisedAt);
  assert.equal(trip.active, true);
  assert.ok(events.some((event) => event.type === 'stop' && event.line === 'L2'));
});

test('the same seed tells the same story', () => {
  assert.deepEqual(plant().snapshot(), plant().snapshot());
});

test('every tool the server lists has a handler, and only acknowledge_alarm is not read only', () => {
  const p = plant();
  for (const tool of PLANT_TOOLS) {
    const args = tool.name === 'get_equipment_trend' ? { tag: 'P-201' } : tool.name === 'acknowledge_alarm' ? { alarmId: 'ALM-0001' } : {};
    assert.ok(!('error' in callPlantTool(p, tool.name, args)), tool.name);
  }
  const writes = PLANT_TOOLS.filter((tool) => tool.annotations.readOnlyHint !== true).map((tool) => tool.name);
  assert.deepEqual(writes, ['acknowledge_alarm']);
});

test('the P-201 trend shows the current climbing before the trip, one sample a minute', () => {
  const { samples } = callPlantTool(plant(), 'get_equipment_trend', { tag: 'p-201', minutes: '20' });
  assert.ok(samples.length >= 19 && samples.length <= 21, `${samples.length} samples`);
  const beforeTrip = samples.filter((sample) => sample.current > 0);
  assert.ok(beforeTrip.at(-1).current > beforeTrip[0].current + 2);
  assert.equal(samples.at(-1).current, 0);
});

test('a wrong tag, line or minutes is an error the model can read and correct', () => {
  const p = plant();
  assert.match(callPlantTool(p, 'get_equipment_trend', { tag: 'X-1' }).error, /Tags: T-101/);
  assert.match(callPlantTool(p, 'list_alarms', { line: 'L3' }).error, /L1 or L2/);
  assert.match(callPlantTool(p, 'get_event_log', { minutes: 0 }).error, /from 1 to 60/);
  assert.match(callPlantTool(p, 'nope').error, /Unknown tool/);
});

test('acknowledging an alarm records the note once and changes no equipment', () => {
  const p = plant();
  const [trip] = callPlantTool(p, 'list_alarms', {}).alarms.filter((alarm) => alarm.tag === 'P-201' && alarm.severity === 'critical');
  const before = JSON.stringify(p.equipment);
  const { alarm } = callPlantTool(p, 'acknowledge_alarm', { alarmId: trip.id.toLowerCase(), note: 'Maintenance checks the bearing' });
  assert.equal(alarm.state, 'active, acknowledged');
  assert.equal(alarm.acknowledgeNote, 'Maintenance checks the bearing');
  assert.equal(JSON.stringify(p.equipment), before);
  assert.equal(p.lines.L2.running, false);
  assert.match(callPlantTool(p, 'acknowledge_alarm', { alarmId: trip.id }).error, /already acknowledged/);
});

test('the server answers its own address, and refuses a rebound DNS name or a page on another site', () => {
  const hosts = allowedHosts(7110);
  assert.equal(refusalOf({ host: 'localhost:7110', origin: 'http://localhost:7110' }, hosts), null);
  assert.equal(refusalOf({ host: '127.0.0.1:7110' }, hosts), null);
  assert.equal(refusalOf({ host: 'attacker.example:7110', origin: 'http://attacker.example:7110' }, hosts).status, 421);
  assert.equal(refusalOf({ host: 'localhost:7110', origin: 'https://attacker.example' }, hosts).status, 403);
  assert.equal(refusalOf({ host: 'localhost:7110', origin: 'null' }, hosts).status, 403);
  assert.equal(refusalOf({ host: 'plant.example' }, allowedHosts(7110, 'Plant.example')), null);
});
