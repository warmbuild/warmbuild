// The landing page's savings estimate: the arithmetic the page shows, and that bad input never
// turns into NaN.
import { describe, expect, it } from "vitest";
import { RATES } from "../ui/content/pricing.ts";
import {
  estimateSavings,
  GB_PER_BUILD,
  SPEEDUP,
  savingsFigures,
  savingsHtml,
  WORKDAYS_PER_MONTH,
} from "../ui/content/savings.ts";

describe("savings estimate", () => {
  it("saves the share of build minutes the measured speedup removes", () => {
    const savings = estimateSavings({ buildMinutes: 10, jobsPerDay: 10, perMinute: 0.1 });
    const builds = 10 * WORKDAYS_PER_MONTH;
    expect(savings.minutesSaved).toBeCloseTo(builds * 10 * (1 - 1 / SPEEDUP));
    expect(savings.runnerDollarsSaved).toBeCloseTo(savings.minutesSaved * 0.1);
  });

  it("charges only downloads beyond the free tier", () => {
    const small = estimateSavings({ buildMinutes: 10, jobsPerDay: 1, perMinute: 0.062 });
    expect(small.cacheDollars).toBe(0);
    const large = estimateSavings({ buildMinutes: 10, jobsPerDay: 100, perMinute: 0.062 });
    const billable = 100 * WORKDAYS_PER_MONTH * GB_PER_BUILD - RATES.freeDownloadGb;
    expect(large.cacheDollars).toBeCloseTo(billable * RATES.perGb);
    expect(large.netDollars).toBeCloseTo(large.runnerDollarsSaved - large.cacheDollars);
  });

  it("treats empty or negative input as zero", () => {
    const savings = estimateSavings({ buildMinutes: Number.NaN, jobsPerDay: -3, perMinute: 0 });
    expect(savings).toEqual({
      minutesBefore: 0,
      minutesAfter: 0,
      builds: 0,
      minutesPerBuild: 0,
      minutesSaved: 0,
      runnerDollarsSaved: 0,
      downloadGb: 0,
      cacheDollars: 0,
      netDollars: 0,
    });
  });

  it("uses the lower measured median and says so on the page", () => {
    expect(SPEEDUP).toBeGreaterThan(1);
    expect(savingsHtml()).toContain(`${SPEEDUP.toFixed(1)}× faster`);
    expect(savingsHtml()).not.toContain("NaN");
  });

  it("leads with one line: hours and net dollars a month", () => {
    const shown = savingsFigures(
      estimateSavings({ buildMinutes: 12, jobsPerDay: 40, perMinute: 0.062 }),
    );
    expect(shown.headline).toMatch(/^\d+ h and \$[\d,]+ a month saved$/);
    expect(savingsHtml()).toContain("How we calculate");
  });

  it("says so when the downloads cost more than the runner minutes saved", () => {
    const shown = savingsFigures(
      estimateSavings({ buildMinutes: 1, jobsPerDay: 500, perMinute: 0.001 }),
    );
    expect(shown.headline).toMatch(/a month saved, for \$[\d,]+ more a month$/);
  });
});
