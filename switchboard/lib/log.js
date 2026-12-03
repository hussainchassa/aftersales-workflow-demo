/*
 * Logging that never holds a full phone number. Anything that looks like one (ten or
 * more digits, with or without +, spaces, dashes or brackets) keeps only its last four.
 */

export function maskPhones(text) {
  return String(text).replace(/[+(]?\d[\d\s().-]{8,}\d/g, (match) => {
    const digits = match.replace(/\D/g, '');
    return digits.length >= 10 ? `•••${digits.slice(-4)}` : match;
  });
}

const stamp = () => new Date().toISOString().slice(11, 19);

/** console.log with a time stamp, phone numbers masked. */
export function log(...parts) {
  console.log(`${stamp()} ${maskPhones(parts.join(' '))}`);
}

/** A logger that keeps lines in memory instead of printing them, for tests. */
export function memoryLog() {
  const lines = [];
  const fn = (...parts) => lines.push(maskPhones(parts.join(' ')));
  fn.lines = lines;
  return fn;
}
