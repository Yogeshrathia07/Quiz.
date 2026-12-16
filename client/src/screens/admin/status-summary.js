/**
 * The one sign a student's row shows in its Status column (StudentRow). Every
 * sign has an id and a colour (tone); the rest wait in the card a hover or
 * tap on it opens.
 *
 * Something wrong comes first: red before orange, and of two the same colour,
 * the one to act on before the one to note (SIGN_ORDER). With nothing wrong,
 * where they are: their paper once let in (not started, writing, submitted),
 * else their request.
 */

/** How serious a colour is; any other colour is not a problem. */
const TONE_RANK = { danger: 2, warn: 1 };

/** Of two signs the same colour, the one earlier here shows. */
export const SIGN_ORDER = [
  'cancelled', 'locked', 'rejected', 'left', 'venue', 'location-problem', 'device-kind', 'window', 'late-approval',
  'away', 'pending', 'paused', 'exception', 'offline', 'late', 'device', 'guest'
];

const orderOf = (sign) => {
  const at = SIGN_ORDER.indexOf(sign.id);
  return at < 0 ? SIGN_ORDER.length : at;
};

/** Whether a sign is something wrong (red or orange). */
export const isProblem = (sign) => Boolean(TONE_RANK[sign?.tone]);

/**
 * `states`: where they stand, request first then paper ({ id, tone }), as
 * statesOf gives them. `signs`: everything else on the row.
 */
export function mainSign(states, signs) {
  const worst = [...states, ...signs].filter(isProblem)
    .sort((a, b) => TONE_RANK[b.tone] - TONE_RANK[a.tone] || orderOf(a) - orderOf(b))[0];
  return worst || states[states.length - 1] || null;
}
