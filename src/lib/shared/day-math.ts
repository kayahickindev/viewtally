// One copy of calendar-day arithmetic on "YYYY-MM-DD" strings. Compare and payouts count days in UTC, so a day is always 24 h
// here and the machine's time zone never matters.

const DAY_MS = 86_400_000;

/** `day` ("YYYY-MM-DD", a UTC day) moved by `n` whole days. */
export const addDays = (day: string, n: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
