import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatDataDate, formatValue, formatValueByType } from './format.utils';

// Dates of the data carry no time zone: a browser far from UTC must still show
// them as written. Node applies a TZ change to the dates made after it.
const originalTimeZone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = 'Pacific/Tahiti';
});
afterAll(() => {
  process.env.TZ = originalTimeZone;
});

describe('formatDataDate', () => {
  it('should show a date-time as written when the browser is far from UTC', () => {
    const dateTime = new Date(Date.UTC(2013, 10, 20, 18, 0));

    expect(formatDataDate(dateTime, 'fr-FR')).toBe('20/11/2013 18:00');
    expect(formatValue(dateTime, { locale: 'fr-FR' })).toBe('20/11/2013 18:00');
    expect(formatValueByType(dateTime, 'date', { locale: 'fr-FR' })).toBe(
      '20/11/2013 18:00'
    );
  });

  it('should show a date without a time on its own day when the browser is behind UTC', () => {
    const date = new Date(Date.UTC(1994, 6, 18));

    expect(formatDataDate(date, 'fr-FR')).toBe('18/07/1994');
  });
});
