/**
 * Rounds to the paisa the way a person or a bank does: half a paisa goes up.
 * 1281.40 x 2.5% is 32.035, but the computer holds 32.03499999..., so the stray
 * digits are dropped before rounding.
 */
export const toPaisa = (value) => Math.round(Number((Number(value) * 100).toPrecision(15))) / 100;
