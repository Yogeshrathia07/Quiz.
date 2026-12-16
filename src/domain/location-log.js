/**
 * Where a student was, for their teacher only: every try at Begin (the ones
 * refused too - from where they tried to get in) and every reading taken while
 * their paper was open, in one list, oldest first. Each becomes a line of the
 * student's activity log (domain/activity.js) with a map, and readings that
 * look made up are flagged.
 *
 * A try at Begin is kept on the registration (`locationEntries`, the newest
 * ENTRY_LOG_MAX); the readings on the paper (`attempt.locationTrail`, see
 * services/attempt-service.js locationReading). A location comes from the
 * student's own browser, so it can be faked; the flags only point at patterns
 * a real phone rarely makes - nothing is decided from them.
 */

/** Tries at Begin kept per student: enough to show someone trying from home, then again from the hall. */
export const ENTRY_LOG_MAX = 20;

/**
 * What a try at Begin came to. `allowed` and `excepted` (let in by the
 * teacher's location exception) began the paper; the rest were refused -
 * from too far away, on a location too vague to tell, or with no location at
 * all, for the reason the page found (client/src/lib/geo.js).
 */
export const ENTRY_RESULTS = ['allowed', 'excepted', 'outside', 'imprecise', 'denied', 'unanswered', 'inapp', 'unavailable', 'timeout', 'insecure', 'unsupported', 'unknown'];

const EARTH_RADIUS_METERS = 6_371_000;

/** Metres between two points on the Earth (haversine). */
export function distanceMeters(latitudeA, longitudeA, latitudeB, longitudeB) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const deltaLatitude = radians(latitudeB - latitudeA);
  const deltaLongitude = radians(longitudeB - longitudeA);
  const angle = Math.sin(deltaLatitude / 2) ** 2
    + Math.cos(radians(latitudeA)) * Math.cos(radians(latitudeB)) * Math.sin(deltaLongitude / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(angle), Math.sqrt(1 - angle));
}

/** A coordinate as kept: 6 decimal places (about 10 cm), or null when there is none or it is not a place on Earth. */
export const coordinate = (value, limit) => {
  const number = Number(value);
  return value !== null && value !== undefined && value !== '' && Number.isFinite(number) && Math.abs(number) <= limit
    ? Math.round(number * 1e6) / 1e6 : null;
};
const metres = (value) => (value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0 ? Math.round(Number(value)) : null);

/**
 * One try at Begin as kept on the registration: when, what it came to, where
 * the device said it was (if it said), how sure it was, and how far that is
 * from the venue. `status` is the check's own word on the reading
 * (inRange / outOfRange / inconclusive), when there was one.
 */
export function entryRecord({ at, result, raw = {}, distance = null, status = null }) {
  const latitude = coordinate(raw.latitude, 90);
  const longitude = coordinate(raw.longitude, 180);
  const known = latitude !== null && longitude !== null;
  return {
    at,
    result: ENTRY_RESULTS.includes(result) ? result : 'unknown',
    status: ['inRange', 'outOfRange', 'inconclusive'].includes(status) ? status : null,
    latitude: known ? latitude : null,
    longitude: known ? longitude : null,
    accuracyMeters: known ? metres(raw.accuracyMeters) : null,
    distanceMeters: known ? metres(distance) : null
  };
}

const atMs = (value) => new Date(value).getTime();
/** Two tries at Begin from one double tap: the same outcome from the same place, seconds apart. */
const SAME_TRY_MS = 10_000;
const sameTry = (a, b) => a.result === b.result && a.latitude === b.latitude && a.longitude === b.longitude
  && a.accuracyMeters === b.accuracyMeters && Math.abs(atMs(b.at) - atMs(a.at)) <= SAME_TRY_MS;
const known =(reading) => reading.latitude !== null && reading.latitude !== undefined && reading.longitude !== null && reading.longitude !== undefined;

/** A reading this exact (in metres) that never moves is how a faked location looks; a phone's own GPS wavers. */
const STILL_ACCURACY_METERS = 20;
/** Readings in a row, identical to the centimetre, before that is called out. */
const STILL_RUN = 5;
/** Faster than anyone moves between rooms, past what both readings' accuracy can explain. */
const FAST_METERS_PER_SECOND = 10;
const FAR_METERS = 200;

const distanceWords = (value) => (value >= 1000 ? `${Math.round(value / 100) / 10} km` : `${Math.round(value)} m`);
const timeWords = (seconds) => (seconds >= 120 ? `${Math.round(seconds / 60)} min` : `${Math.max(1, Math.round(seconds))} s`);

/**
 * Each reading with the patterns that point at a faked location, in words:
 *  - an accuracy of 0 m, which no phone reports (mock-location apps often do);
 *  - the same position and accuracy, to the centimetre, STILL_RUN readings in
 *    a row while claiming GPS precision (a phone's own GPS always wavers a
 *    little; a laptop's Wi-Fi guess may not, so only precise ones are flagged);
 *  - a jump from the last reading faster than anyone moves between rooms.
 * Readings without a position are passed over, not compared.
 */
export function flagReadings(readings) {
  let previous = null;
  let run = 0;
  return readings.map((reading) => {
    const flags = [];
    if (!known(reading)) return { ...reading, flags };
    if (reading.accuracyMeters === 0) flags.push({ id: 'zero-accuracy', text: 'accuracy given as 0 m - no phone reports that; a faked location may' });
    if (previous) {
      const seconds = (atMs(reading.at) - atMs(previous.at)) / 1000;
      const same = reading.latitude === previous.latitude && reading.longitude === previous.longitude && reading.accuracyMeters === previous.accuracyMeters;
      run = same ? run + 1 : 1;
      if (same && run >= STILL_RUN && reading.accuracyMeters !== null && reading.accuracyMeters <= STILL_ACCURACY_METERS) {
        flags.push({ id: 'still', text: `exactly the same position for ${run} readings - a phone's GPS wavers a little; a faked location often does not` });
      }
      const moved = distanceMeters(previous.latitude, previous.longitude, reading.latitude, reading.longitude)
        - (previous.accuracyMeters || 0) - (reading.accuracyMeters || 0);
      if (seconds > 0 && moved > FAR_METERS && moved / seconds > FAST_METERS_PER_SECOND) {
        flags.push({ id: 'jump', text: `moved ${distanceWords(moved)} in ${timeWords(seconds)} since the last reading - faster than anyone moves between rooms` });
      }
    } else {
      run = 1;
    }
    previous = reading;
    return { ...reading, flags };
  });
}

/**
 * Every place the student was seen, oldest first: each try at Begin
 * (`source: 'begin'`) and each reading on the paper (`source: 'paper'`),
 * flagged. The paper's own first reading is the try that let them in, so it
 * is not listed twice - papers from before tries were kept still show it. A
 * double tap on Begin sends two tries the same; they are one line.
 */
export function locationHistory(registration) {
  const entries = (registration?.locationEntries || [])
    .filter((entry, index, all) => !(index > 0 && sameTry(all[index - 1], entry)))
    .map((entry) => ({ ...entry, source: 'begin', trigger: 'begin' }));
  const began = entries.some((entry) => entry.result === 'allowed' || entry.result === 'excepted');
  const readings = (registration?.attempt?.locationTrail || [])
    .filter((reading) => !(began && reading.trigger === 'start'))
    .map((reading) => ({ ...reading, source: 'paper', result: null }));
  const all = [...entries, ...readings]
    .map((reading, order) => ({ reading, order }))
    .sort((a, b) => atMs(a.reading.at) - atMs(b.reading.at) || a.order - b.order)
    .map(({ reading }) => reading);
  return flagReadings(all).map((reading) => ({ ...reading, at: new Date(reading.at).toISOString() }));
}

const STATUS_WORDS = { inRange: 'at the venue', outOfRange: 'away from the venue', inconclusive: 'could not tell' };
const TAKEN = { start: 'at Begin', timer: 'regular check', question: 'changed question', manual: 'checked again', blocked: 'while shut out', submit: 'at Submit' };
/** Why a try at Begin had no location, as the page found it (client/src/lib/geo.js). */
export const NO_LOCATION_WORDS = {
  denied: 'location permission refused',
  unanswered: 'the location question was not answered',
  inapp: 'opened inside another app, which cannot share location',
  unavailable: 'the device could not find its location',
  timeout: 'finding the location took too long',
  insecure: 'the page was not on a secure connection',
  unsupported: 'the browser cannot share location',
  unknown: 'no location was given'
};

/** What a reading came to, as a heading: the teacher reads these down the log. */
export function readingHeading(reading) {
  if (reading.source === 'begin') {
    if (reading.result === 'allowed') return `Location at Begin: ${STATUS_WORDS[reading.status] || 'checked'}`;
    if (reading.result === 'excepted') return 'Began with a location exception';
    if (reading.result === 'outside') return 'Refused at Begin: outside the venue';
    if (reading.result === 'imprecise') return 'Refused at Begin: only an approximate location';
    return 'Refused at Begin: no location';
  }
  return known(reading) ? `Location check: ${STATUS_WORDS[reading.status] || 'could not tell'}` : 'Location check: no reading';
}

/** Whether a reading wants the teacher's eye: refused, away, missing or flagged. */
export const readingAlert = (reading) => (reading.flags || []).length > 0
  || (reading.source === 'begin' ? !['allowed', 'excepted'].includes(reading.result) || reading.status === 'outOfRange'
    : reading.status === 'outOfRange' || !known(reading));

/** The facts under the heading: when, how far, how sure, why there was none, and any flag. */
export function readingDetail(reading) {
  const facts = [];
  if (reading.source === 'paper' && TAKEN[reading.trigger]) facts.push(TAKEN[reading.trigger]);
  if (!known(reading) && reading.source === 'begin' && NO_LOCATION_WORDS[reading.result]) facts.push(NO_LOCATION_WORDS[reading.result]);
  if (reading.distanceMeters !== null && reading.distanceMeters !== undefined) facts.push(`${distanceWords(reading.distanceMeters)} from the venue`);
  if (reading.accuracyMeters !== null && reading.accuracyMeters !== undefined) facts.push(`±${distanceWords(reading.accuracyMeters)}`);
  for (const flag of reading.flags || []) facts.push(`Check: ${flag.text}`);
  return facts.join(' · ');
}

/** The student's location history as lines of their activity log: kind `location`, a map where there is a position. */
export function locationLogEntries(registration) {
  return locationHistory(registration).map((reading) => ({
    at: reading.at,
    kind: 'location',
    label: readingHeading(reading),
    detail: readingDetail(reading),
    alert: readingAlert(reading),
    map: known(reading) ? { latitude: reading.latitude, longitude: reading.longitude } : null
  }));
}

/** A link that opens a position on a map. */
export const mapLink = (latitude, longitude) => `https://www.google.com/maps?q=${latitude},${longitude}`;
