import { BadRequestException } from '@nestjs/common';

/** For clocks that are slightly ahead. */
export const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

/** The largest report accepted. */
export const MAX_REPORT_BYTES = 15 * 1024 * 1024;

/**
 * A report is accepted for the page it evaluated, and only if it was made in the current
 * quarter: anything older belongs to a quarter that is, or is about to be, closed.
 */
export function checkReport(
  metadata: { url: string; evaluatedAt: string },
  pageUrl: string,
  now = new Date(),
): void {
  if (!samePage(metadata.url, pageUrl)) {
    throw new BadRequestException('The report was made for another URL than the one of the page.');
  }

  const evaluatedAt = new Date(metadata.evaluatedAt);
  if (Number.isNaN(evaluatedAt.getTime())) {
    throw new BadRequestException('The report has an invalid evaluation date.');
  }
  if (evaluatedAt.getTime() > now.getTime() + CLOCK_TOLERANCE_MS) {
    throw new BadRequestException('The evaluation date of the report is in the future.');
  }
  if (quarterOf(evaluatedAt) !== quarterOf(now)) {
    throw new BadRequestException('The report was not made in the current quarter.');
  }
}

/** Year and quarter in the calendar of Lisbon, as the quarter closure counts them. */
function quarterOf(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Europe/Lisbon',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(date);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return `${value('year')}-Q${Math.ceil(value('month') / 3)}`;
}

/**
 * Same address, ignoring the fragment and a trailing slash. Page URLs may be stored
 * without a protocol; then the protocol is not compared.
 */
function samePage(reportUrl: string, pageUrl: string): boolean {
  const hasProtocol = /^[a-z][a-z0-9+.-]*:\/\//i;
  const normalize = (url: string) => {
    const parsed = new URL(hasProtocol.test(url) ? url : `http://${url}`);
    return {
      protocol: parsed.protocol,
      rest: `${parsed.host}${parsed.pathname.replace(/\/+$/, '')}${parsed.search}`,
    };
  };

  try {
    const report = normalize(reportUrl);
    const page = normalize(pageUrl);
    return (
      report.rest === page.rest && (!hasProtocol.test(pageUrl) || report.protocol === page.protocol)
    );
  } catch {
    return false;
  }
}
