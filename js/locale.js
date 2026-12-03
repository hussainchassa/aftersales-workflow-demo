/*
 * US formats, in one place: money, tax, numbers, dates, times and the store names.
 * Every screen and the scripted calls use these, and so will the voice agent, so what
 * is shown and what is said always match.
 *
 * Everything names en-US explicitly, so nothing depends on the demo laptop's own
 * language settings. Loaded before every other script.
 */
window.L = (function () {
  'use strict';

  const US = 'en-US';

  // Orange County, Florida: 6% state plus 0.5% county surtax. Florida taxes the whole
  // repair invoice, labor and parts together, when the shop supplies the parts.
  const TAX_RATE = 0.065;
  const TAX_LABEL = 'Tax';

  // A fictional dealer group around Orlando. Service shows the first store.
  const STORES = ['Orlando', 'Winter Park', 'Kissimmee'];

  /* ---------- money and numbers ---------- */

  /** 45300 → "45,300"; with places, 1240.5 → "1,240.50". */
  const number = (v, places) => Number(v || 0).toLocaleString(US, { minimumFractionDigits: places || 0, maximumFractionDigits: places || 0 });

  /** 1240.5 → "$1,241"; with cents, "$1,240.50". Negative amounts read "-$95". */
  function money(v, opts) {
    const cents = !!(opts && opts.cents);
    const abs = cents ? number(Math.abs(v), 2) : Math.round(Math.abs(v)).toLocaleString(US);
    return `${v < 0 ? '-' : ''}$${abs}`;
  }

  /** For tight spaces: 2130000 → "$2.13M", 59400 → "$59K", smaller amounts in full. */
  function moneyShort(v, places) {
    const p = places == null ? 2 : places;
    if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(p)}M`;
    if (Math.abs(v) >= 1e4) return `$${Math.round(v / 1e3)}K`;
    return money(v);
  }

  /** Estimates read better rounded: "about $5,900", not "about $5,909". */
  const approx = (v) => `$${(Math.round(v / 100) * 100).toLocaleString(US)}`;

  /** A price with Florida sales tax added. */
  const withTax = (v) => v * (1 + TAX_RATE);

  /* ---------- times ---------- */

  // Times arrive as decimal hours of the day, as the planner stores them: 9.5 is 9:30 AM.
  const split = (h) => {
    const mins = Math.round(h * 60);
    return { hour: Math.floor(mins / 60) % 24, min: mins % 60 };
  };

  /** 9.5 → "9:30 AM", 13 → "1:00 PM", 12 → "12:00 PM". For screens. */
  function time(h) {
    const { hour, min } = split(h);
    return `${hour % 12 || 12}:${String(min).padStart(2, '0')} ${hour < 12 ? 'AM' : 'PM'}`;
  }

  /**
   * How a time is said out loud on a call: 8 → "8 AM", 12 → "noon", 9.5 → "9:30 AM".
   * The call scripts use it for every time the agent speaks, and so will the live voice
   * agent. AM and PM stay on, so a time repeated back to confirm a booking can't be misheard.
   */
  function spokenTime(h) {
    const { hour, min } = split(h);
    if (hour === 12 && min === 0) return 'noon';
    if (min === 0) return `${hour % 12 || 12} ${hour < 12 ? 'AM' : 'PM'}`;
    return time(h);
  }

  /** The planner's hour grid, where space is tight: 7 → "7a", 12 → "12p", 13 → "1p". */
  function hourLabel(h) {
    const hour = Math.floor(h) % 24;
    return `${hour % 12 || 12}${hour < 12 ? 'a' : 'p'}`;
  }

  /* ---------- dates ---------- */

  // Takes an ISO date ("2026-11-06") or a Date, read in UTC like the rest of the app.
  const day = (x) => (x instanceof Date ? x : new Date(`${String(x).slice(0, 10)}T00:00:00Z`));
  const fmt = (x, opts) => day(x).toLocaleDateString(US, Object.assign({ timeZone: 'UTC' }, opts));

  const weekday = (x) => fmt(x, { weekday: 'long' }); // "Friday"
  const weekdayShort = (x) => fmt(x, { weekday: 'short' }); // "Fri"
  const dayShort = (x) => fmt(x, { weekday: 'short', month: 'short', day: 'numeric' }); // "Fri, Nov 6"
  const dateShort = (x) => fmt(x, { month: 'short', day: 'numeric' }); // "Nov 6"
  const dateMedium = (x) => fmt(x, { month: 'short', day: 'numeric', year: 'numeric' }); // "Nov 6, 2026"
  const dateLong = (x) => fmt(x, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }); // "Friday, November 6, 2026"
  const dayLong = (x) => fmt(x, { weekday: 'long', month: 'short', day: 'numeric' }); // "Friday, Nov 6"
  const monthName = (x) => fmt(x, { month: 'long' }); // "November"
  const monthYear = (x) => fmt(x, { month: 'short', year: 'numeric' }); // "Nov 2025"
  const month = (x, withYear) => fmt(x, withYear ? { month: 'short', year: '2-digit' } : { month: 'short' }); // "Nov" or "Nov 25"

  return {
    US, TAX_RATE, TAX_LABEL, STORES, HOME: STORES[0],
    number, money, moneyShort, approx, withTax,
    time, spokenTime, hourLabel,
    weekday, weekdayShort, dayShort, dateShort, dateMedium, dateLong, dayLong, monthName, monthYear, month,
  };
})();
