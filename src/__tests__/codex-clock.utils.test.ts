import { codexClock } from '../utils/codex-clock.utils';

describe('codexClock', () => {
  it.each([null, undefined])('keeps missing clocks unknown (%p)', (value) => {
    expect(codexClock(value)).toEqual({
      eventTime: null,
      eventTimeStatus: 'unknown',
    });
  });
  it.each([
    '2024-03-17T08:09:10Z',
    '2024-03-17T08:09:10+05:30',
    '2024-03-17T08:09:10-04:00',
    '2024-03-17T08:09:10.1200456789+00:00',
    '2024-02-29T23:59:59Z',
    '2000-02-29T00:00:00Z',
    '2024-12-31T23:59:59+23:59',
    '2024-01-01T00:00:00-00:00',
  ])('preserves the exact source offset and precision of %s', (value) => {
    expect(codexClock(value)).toEqual({
      eventTime: value,
      eventTimeStatus: 'dated',
    });
  });
  it.each([
    '2023-02-29T12:00:00Z',
    '1900-02-29T12:00:00Z',
    '2024-04-31T12:00:00Z',
    '2024-13-01T12:00:00Z',
    '2024-00-10T12:00:00Z',
    '2024-01-00T12:00:00Z',
    '2024-02-30T12:00:00Z',
    '2024-06-30T23:59:60Z',
    '2024-06-30T23:59:60.123Z',
    '2024-06-30T24:00:00Z',
    '2024-06-30T12:60:00Z',
    '2024-03-17T08:09:10',
    '2024-03-17 08:09:10Z',
    '2024-03-17t08:09:10Z',
    '2024-03-17T08:09:10z',
    '2024-03-17T08:09Z',
    '2024-03-17T08:09:10+24:00',
    '2024-03-17T08:09:10-24:00',
    '2024-03-17T08:09:10+00:60',
    '2024-03-17T08:09:10+0000',
    '2024-03-17T08:09:10+00',
    '',
    ' 2024-03-17T08:09:10Z',
    '2024-03-17T08:09:10.',
    { timestamp: '2024-03-17T08:09:10Z' },
    1710662950,
    {},
  ])('rejects malformed, naive or rollover clocks (%p)', (value) => {
    expect(codexClock(value)).toEqual({
      eventTime: null,
      eventTimeStatus: 'invalid',
    });
  });
});
