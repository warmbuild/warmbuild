import { FAQ, plain } from "./faq.ts";
import { ENTERPRISE, PLANS, PRICING, PRICING_STATUS } from "../pricing/pricing.ts";
import { esc, inline } from "../render.ts";
import { savingsHtml } from "../pricing/savings.ts";
import { ldScript } from "../seo.ts";
import { SITE, SUPPORT_EMAIL } from "../setup.ts";
import { teamRequestHtml, teamRequestNoticesHtml } from "../pricing/team-request-form.ts";

const planButton = (p: (typeof PLANS)[number]) =>
  `<a class="btn" data-variant="${p.featured ? "primary" : "secondary"}" href="${p.cta.href}"` +
  (p.cta.opens ? ` data-team-open aria-haspopup="dialog"` : "") +
  `>${esc(p.cta.label)}</a>`;

const planCard = (p: (typeof PLANS)[number]) =>
  `<li class="plan"${p.featured ? " data-featured" : ""} id="plan-${p.id}">` +
  `<h3 class="plan-name">${esc(p.name)}</h3>` +
  `<p class="plan-price"><span class="plan-fig">${esc(p.price)}</span> <span class="plan-unit">${esc(p.unit)}</span></p>` +
  `<p class="plan-sum">${esc(p.summary)}</p>` +
  `<ul class="plan-points">${p.points.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>` +
  planButton(p) +
  `</li>`;

export const pricingHtml = () =>
  (PRICING_STATUS === "final"
    ? ""
    : `<p class="price-status"><span class="ex">Proposed</span>Rates are not final yet and may change before billing starts.</p>`) +
  teamRequestNoticesHtml() +
  `<ul class="plans" data-reveal>${PLANS.map(planCard).join("")}</ul>` +
  teamRequestHtml() +
  savingsHtml() +
  `<div class="price-foot">` +
  `<div class="price-incl"><p class="label">On every plan, unlimited</p><ul>${PRICING.included.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>` +
  `<div class="price-notes">` +
  `<p>${esc(PRICING.betaShort)} ${esc(PRICING.access.replace(/:.*$/, "."))}` +
  (PRICING.inviteCredit ? ` An invite link adds ${esc(PRICING.inviteCredit)} in credit.` : "") +
  `</p>` +
  `<p>${esc(ENTERPRISE.name)} or custom terms: ` +
  `<a href="${ENTERPRISE.href}" rel="noopener">talk to us</a>.</p>` +
  `</div></div>`;

export const faqHtml = () =>
  FAQ.map(
    (f) =>
      `<details class="faq-item" id="${f.id}"><summary><h3>${esc(f.q)}</h3></summary><p>${inline(f.a)}</p></details>`,
  ).join("");

export const jsonLd = (description: string) => {
  const app = {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Warmbuild",
    url: `${SITE}/`,
    description,
    applicationCategory: "DeveloperApplication",
    operatingSystem: "macOS",
    softwareRequirements: "Xcode 26 or 27; GitHub Actions or macOS",
    publisher: { "@id": `${SITE}/#organization` },
    offers: PLANS.filter((p) => p.ldPrice !== undefined).map((p) => ({
      "@type": "Offer",
      name: p.name,
      price: p.ldPrice,
      priceCurrency: "USD",
    })),
  };
  const faq = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: FAQ.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: plain(f.a) },
    })),
  };
  const organization = {
    "@context": "https://schema.org",
    "@type": "Organization",
    "@id": `${SITE}/#organization`,
    name: "Warmbuild",
    url: `${SITE}/`,
    email: SUPPORT_EMAIL,
    sameAs: ["https://github.com/warmbuild"],
  };
  return ldScript(organization) + ldScript(app) + ldScript(faq);
};
