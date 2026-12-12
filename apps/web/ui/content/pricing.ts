// PLACEHOLDER: these are proposed numbers and are not final. `PRICING_STATUS` is shown next to
// the plans until it is "final". Change a number here and every page that quotes it follows.

export type PricingStatus = "proposed" | "final";
export const PRICING_STATUS: PricingStatus = "proposed";

export const RATES = {
  freeDownloadGb: 200,
  perGb: 0.05,
  runnerPerMinute: 0.062,
} as const;

export const PRICING = {
  headline: "Free for most teams. Half the usual rate after that.",
  summary:
    "Pay only for cache traffic beyond a generous free allowance. Every feature is on every plan.",
  beta: "Free during beta. Beta accounts get 3 months free after billing starts, and these rates locked for 24 months.",
  betaShort: "Free during beta, then 3 months free with these rates locked for 24 months.",
  access: "No waitlist: sign in and the free tier is yours.",
  inviteCredit: null as string | null,
  runnerAnchor: {
    text: `GitHub’s standard macOS runner costs $${RATES.runnerPerMinute} a minute, so every minute a warm build saves is money too.`,
    source: "https://docs.github.com/en/billing/reference/actions-runner-pricing",
  },
  included: [
    "Test selection",
    "Test-result caching",
    "CI reports",
    "Crash symbolication",
    "MCP server",
    "Unlimited seats, repositories and Macs",
  ],
} as const;

export interface Plan {
  readonly id: string;
  readonly name: string;
  readonly price: string;
  readonly unit: string;
  readonly summary: string;
  readonly points: ReadonlyArray<string>;
  readonly cta: { readonly label: string; readonly href: string; readonly opens?: "team-request" };
  readonly featured?: boolean;
  readonly ldPrice?: string;
}

export const PLANS: ReadonlyArray<Plan> = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    unit: "a month",
    summary: "Every feature, no card.",
    points: [
      `${RATES.freeDownloadGb} GB of cache downloads a month`,
      "2M cache requests a month",
      "50 GB of storage (14-day window)",
      "Uploads free",
    ],
    cta: { label: "Get started", href: "/app/" },
    ldPrice: "0",
  },
  {
    id: "team",
    name: "Team",
    price: `$${RATES.perGb}`,
    unit: "per GB downloaded",
    summary: "Pay as you go beyond the free allowance.",
    points: [
      "$0.005 per 1,000 requests beyond the allowance",
      "Extra storage $0.05 per GB-month",
      "Uploads free",
      "Set a monthly budget: the cache stops there and Xcode compiles as usual. No failed builds.",
    ],
    cta: { label: "Request Team plan", href: "#team-request", opens: "team-request" },
    featured: true,
  },
  {
    id: "oss",
    name: "Open source",
    price: "$0",
    unit: "public repositories",
    summary: "Free for public repositories.",
    points: ["No download or request limits", "Storage up to 50 GB"],
    cta: { label: "Get started", href: "/app/" },
    ldPrice: "0",
  },
];

export const ENTERPRISE = {
  name: "Enterprise",
  text: "Larger teams and custom terms: talk to us.",
  href: "https://github.com/warmbuild/action/issues/new",
} as const;

// Re-check the competitor's published prices before changing these.
export const COMPARISON = {
  question: "How does the price compare with Tuist?",
  answer:
    "Tuist includes 100 GB and charges $0.10 per GB and $0.01 per 1,000 requests ([tuist.dev/pricing](https://tuist.dev/pricing), checked November 2026). Warmbuild includes twice as much, at half the rate.",
} as const;
