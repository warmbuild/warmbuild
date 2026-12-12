// Every price, allowance and pricing sentence on the site comes from this file: the landing page's
// Pricing section, the FAQ entries that quote prices, the JSON-LD offers, /llms.txt and /llms-full.txt.
//
// PLACEHOLDER: these are proposed numbers and are not final. `PRICING_STATUS` is shown next to
// the plans until it is "final". Change a number here and every page that quotes it follows.

export type PricingStatus = "proposed" | "final";
export const PRICING_STATUS: PricingStatus = "proposed";

/** The numbers behind the plans' wording and the savings calculator. */
export const RATES = {
  /** Cache downloads the free tier includes each month, in GB. */
  freeDownloadGb: 200,
  /** Team plan: dollars per GB downloaded beyond the free allowance. */
  perGb: 0.05,
  /** GitHub's standard macOS runner, dollars a minute (the runner anchor's source). */
  runnerPerMinute: 0.062,
} as const;

export const PRICING = {
  /** Section headline. */
  headline: "Free for most teams. Half the usual rate after that.",
  /** One sentence under the headline. */
  summary:
    "Pay only for cache traffic beyond a generous free allowance. Every feature is on every plan.",
  /** Shown while accounts are in beta. */
  beta: "Free during beta. Beta accounts get 3 months free after billing starts, and these rates locked for 24 months.",
  /** The beta terms in one short line, under the plans. */
  betaShort: "Free during beta, then 3 months free with these rates locked for 24 months.",
  /** Access line: new accounts are approved automatically. */
  access: "No waitlist: sign in and the free tier is yours.",
  /** PLACEHOLDER: credit an invite link adds, e.g. "$100"; null while invite links grant access only. */
  inviteCredit: null as string | null,
  /** What a minute of build time costs, to anchor the value of the cache. */
  runnerAnchor: {
    text: `GitHub’s standard macOS runner costs $${RATES.runnerPerMinute} a minute, so every minute a warm build saves is money too.`,
    source: "https://docs.github.com/en/billing/reference/actions-runner-pricing",
  },
  /** Free and unlimited on every plan. */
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
  /** Big figure on the card. */
  readonly price: string;
  /** Small text next to the figure. */
  readonly unit: string;
  readonly summary: string;
  readonly points: ReadonlyArray<string>;
  /**
   * `opens` names the in-page form the button opens with script; `href` targets the same form
   * without it.
   */
  readonly cta: { readonly label: string; readonly href: string; readonly opens?: "team-request" };
  /** The one plan drawn with the accent. */
  readonly featured?: boolean;
  /** Machine-readable price for JSON-LD, in USD; omitted when the price is not a fixed number. */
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
    // No billing yet: the Team plan starts with a request (team-request.ts), not the free sign-up.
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

/** PLACEHOLDER: `href` until there is a sales address. */
export const ENTERPRISE = {
  name: "Enterprise",
  text: "Larger teams and custom terms: talk to us.",
  href: "https://github.com/warmbuild/action/issues/new",
} as const;

/** The only place a competitor's prices appear (one FAQ entry). Re-check the source before changing. */
export const COMPARISON = {
  question: "How does the price compare with Tuist?",
  answer:
    "Tuist includes 100 GB and charges $0.10 per GB and $0.01 per 1,000 requests ([tuist.dev/pricing](https://tuist.dev/pricing), checked November 2026). Warmbuild includes twice as much, at half the rate.",
} as const;
