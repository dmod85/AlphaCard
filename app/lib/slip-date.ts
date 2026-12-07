// "Date sold" on the packing slip is shown in Eastern time. Without an explicit
// zone the date followed the machine running the code: Vercel is UTC, so a sale at
// 7:55 PM ET on Dec 6 printed as Dec 7 when the slip was made by the website.
export const SLIP_TIME_ZONE = 'America/Indianapolis';

export function formatSlipDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: SLIP_TIME_ZONE,
  });
}
