import test from 'node:test';
import assert from 'node:assert/strict';
import { ENTRY_LOG_MAX, entryRecord, flagReadings, locationHistory, locationLogEntries, readingDetail, readingHeading } from '../src/domain/location-log.js';

const at = (minute, second = 0) => new Date(Date.UTC(2026, 9, 5, 4, minute, second));
const reading = (minute, extra = {}) => ({
  at: at(minute), trigger: 'timer', status: 'inRange', latitude: 30.3166, longitude: 78.0322, accuracyMeters: 15, distanceMeters: 11, ...extra
});

test('a try at Begin keeps where the device said it was, to 6 decimal places', () => {
  const entry = entryRecord({
    at: at(0), result: 'outside', status: 'outOfRange', distance: 4321.7,
    raw: { latitude: '30.41234567', longitude: 78.11111111, accuracyMeters: 12.4 }
  });
  assert.deepEqual(entry, {
    at: at(0), result: 'outside', status: 'outOfRange', latitude: 30.412346, longitude: 78.111111, accuracyMeters: 12, distanceMeters: 4322
  });
});

test('a try with no location keeps why, and nothing made up for the position', () => {
  const entry = entryRecord({ at: at(0), result: 'denied', raw: { reason: 'denied' } });
  assert.equal(entry.result, 'denied');
  assert.deepEqual([entry.latitude, entry.longitude, entry.accuracyMeters, entry.distanceMeters], [null, null, null, null]);
  // An unknown result, or a position off the Earth, is not kept as given.
  assert.equal(entryRecord({ at: at(0), result: 'hacked' }).result, 'unknown');
  assert.equal(entryRecord({ at: at(0), result: 'outside', raw: { latitude: 91, longitude: 10 } }).latitude, null);
  assert.ok(ENTRY_LOG_MAX >= 10, 'enough tries kept to see someone trying from home, then from the hall');
});

test('a location question left unanswered at Begin is kept as that, not as "took too long"', () => {
  assert.equal(entryRecord({ at: at(0), result: 'unanswered' }).result, 'unanswered');
  const line = { source: 'begin', result: 'unanswered', latitude: null, longitude: null };
  assert.equal(readingHeading(line), 'Refused at Begin: no location');
  assert.equal(readingDetail(line), 'the location question was not answered');
});

test('a 0 m accuracy is flagged: no phone reports it, a faked location may', () => {
  const [flagged] = flagReadings([reading(1, { accuracyMeters: 0 })]);
  assert.deepEqual(flagged.flags.map((flag) => flag.id), ['zero-accuracy']);
});

test('a precise position that never moves is flagged from the fifth identical reading', () => {
  const flagged = flagReadings([1, 2, 3, 4, 5].map((minute) => reading(minute)));
  assert.deepEqual(flagged.map((item) => item.flags.length), [0, 0, 0, 0, 1]);
  assert.equal(flagged[4].flags[0].id, 'still');
  // A vague position (a laptop's Wi-Fi guess) that never moves is not.
  assert.ok(flagReadings([1, 2, 3, 4, 5].map((minute) => reading(minute, { accuracyMeters: 80 }))).every((item) => !item.flags.length));
  // Nor is a phone whose GPS wavers, as a real one does.
  assert.ok(flagReadings([1, 2, 3, 4, 5].map((minute) => reading(minute, { longitude: 78.0322 + minute / 1e6 }))).every((item) => !item.flags.length));
});

test('a jump faster than anyone moves between rooms is flagged; a slow walk is not', () => {
  const jumped = flagReadings([reading(1), reading(1, { at: at(1, 30), latitude: 30.35, longitude: 78.0322 })]);
  assert.equal(jumped[1].flags[0].id, 'jump');
  assert.match(jumped[1].flags[0].text, /moved 3\.7 km in 30 s/);
  const walked = flagReadings([reading(1), reading(6, { latitude: 30.3186 })]);
  assert.equal(walked[1].flags.length, 0);
  // A reading with no position is passed over, not compared.
  const gap = flagReadings([reading(1), reading(2, { latitude: null, longitude: null, accuracyMeters: null }), reading(3)]);
  assert.ok(gap.every((item) => !item.flags.length));
});

test('the history puts tries at Begin and readings on the paper in one list, oldest first', () => {
  const registration = {
    locationEntries: [
      { at: at(0), result: 'outside', status: 'outOfRange', latitude: 30.4, longitude: 78.1, accuracyMeters: 20, distanceMeters: 9800 },
      { at: at(2), result: 'allowed', status: 'inRange', latitude: 30.3166, longitude: 78.0322, accuracyMeters: 15, distanceMeters: 11 }
    ],
    attempt: { locationTrail: [reading(2, { trigger: 'start' }), reading(5, { trigger: 'question' }), reading(3)] }
  };
  const history = locationHistory(registration);
  // The paper's own first reading is the try that let them in: not listed twice.
  assert.deepEqual(history.map((item) => [item.source, item.trigger]), [['begin', 'begin'], ['begin', 'begin'], ['paper', 'timer'], ['paper', 'question']]);
  assert.equal(history[0].at, '2026-10-05T04:00:00.000Z');
  // A paper from before tries were kept still shows its first reading.
  assert.equal(locationHistory({ attempt: registration.attempt })[0].trigger, 'start');
  assert.deepEqual(locationHistory({}), []);
});

test('a double tap on Begin is one try; the same try later is another', () => {
  const allowed = { result: 'allowed', status: 'inRange', latitude: 30.3166, longitude: 78.0322, accuracyMeters: 15, distanceMeters: 11 };
  const history = locationHistory({ locationEntries: [{ ...allowed, at: at(2) }, { ...allowed, at: at(2, 1) }, { ...allowed, at: at(9) }] });
  assert.deepEqual(history.map((item) => item.at), ['2026-10-05T04:02:00.000Z', '2026-10-05T04:09:00.000Z']);
});

test('each check is a line of the activity log, with a map where there is a position', () => {
  const lines = locationLogEntries({
    locationEntries: [
      { at: at(0), result: 'denied', status: null, latitude: null, longitude: null, accuracyMeters: null, distanceMeters: null },
      { at: at(1), result: 'outside', status: 'outOfRange', latitude: 30.4, longitude: 78.1, accuracyMeters: 20, distanceMeters: 9800 },
      // Half an hour on: time enough to come 9.8 km, so not a jump.
      { at: at(31), result: 'allowed', status: 'inRange', latitude: 30.3166, longitude: 78.0322, accuracyMeters: 15, distanceMeters: 11 }
    ],
    attempt: { locationTrail: [reading(34, { trigger: 'question', status: 'outOfRange', distanceMeters: 640 })] }
  });
  assert.deepEqual(lines.map((line) => line.label), [
    'Refused at Begin: no location', 'Refused at Begin: outside the venue', 'Location at Begin: at the venue', 'Location check: away from the venue'
  ]);
  assert.ok(lines.every((line) => line.kind === 'location'));
  assert.deepEqual(lines.map((line) => line.alert), [true, true, false, true]);
  assert.equal(lines[0].map, null);
  assert.match(lines[0].detail, /location permission refused/);
  assert.deepEqual(lines[1].map, { latitude: 30.4, longitude: 78.1 });
  assert.equal(lines[1].detail, '9.8 km from the venue · ±20 m');
  assert.match(lines[3].detail, /^changed question · 640 m from the venue/);
});
