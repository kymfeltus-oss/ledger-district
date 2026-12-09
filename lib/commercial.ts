export const email = "info@ledgerdistrict.com";
export const phone = "945-418-7325";
export const telephone = "+19454187325";
export const consultationRate = 150;
export const consultationLength = 60;

export const divisionLinks = [
  { path: "/financial-services", title: "Financial Services", description: "Bookkeeping, QuickBooks cleanup and financial reporting." },
  { path: "/business-advisory", title: "Business Advisory", description: "Controller and CFO leadership, forecasts and cash flow." },
  { path: "/technology-solutions", title: "Technology Solutions", description: "Finance systems, automation and ERP implementation." },
] as const;

export interface Service {
  title: string;
  division: (typeof divisionLinks)[number]["title"];
  description: string;
  intro: string;
  outcomes: string[];
  engagement: string;
}

export const services = {
  "quickbooks-rescue": {
    title: "QuickBooks Rescue", division: "Financial Services",
    description: "Untangle inaccurate balances, inconsistent categorization and overdue reconciliations in QuickBooks.",
    intro: "When the books no longer match the business, start with the accounts, periods and reports causing the most uncertainty.",
    outcomes: ["Review the chart of accounts and recurring problem areas.", "Prioritize reconciliation, classification and opening balance issues.", "Agree a correction plan and a handoff for keeping the books current."],
    engagement: "Project quote based on entities, transaction volume and periods affected.",
  },
  "catch-up-bookkeeping": {
    title: "Catch-Up Bookkeeping", division: "Financial Services",
    description: "Bring overdue bookkeeping current with reconciled accounts and a clear list of unresolved items.",
    intro: "Get a usable picture of historical activity before closing the next month, preparing for tax season or sharing financials.",
    outcomes: ["Agree the backlog periods and source records.", "Categorize historical transactions and reconcile in-scope accounts.", "Deliver updated financial reports and identify open items."],
    engagement: "Quote based on the number of historical months and the state of the records.",
  },
  "monthly-bookkeeping": {
    title: "Monthly Bookkeeping", division: "Financial Services",
    description: "Keep your books current with monthly reconciliation, clear reports and a predictable close.",
    intro: "Set a consistent monthly routine for transaction review, reconciliations and financial reporting.",
    outcomes: ["Reconcile agreed bank and credit card accounts.", "Review transactions and flag questions before closing.", "Deliver a monthly reporting package and open-item list."],
    engagement: "Recurring monthly engagement. Scope and price reflect account volume and reporting needs.",
  },
  "year-end-cleanup": {
    title: "Year-End Financial Cleanup", division: "Financial Services",
    description: "Clean up financial records and prepare a year-end reporting package for review by your team or tax professional.",
    intro: "Resolve year-end gaps with a review of open balances, uncategorized activity and supporting schedules.",
    outcomes: ["Review in-scope balance sheet accounts and reconciliations.", "Assemble year-end reports and flag unresolved items.", "Prepare the handoff to your tax professional or internal team."],
    engagement: "Project quote after reviewing record readiness and the deadline.",
  },
  "fractional-controller": {
    title: "Fractional Controller", division: "Business Advisory",
    description: "Strengthen your close, reconciliations and management reporting with recurring fractional Controller oversight.",
    intro: "Give your finance team practical ownership of the close calendar, reporting quality and recurring financial controls.",
    outcomes: ["Create a close calendar and assign review responsibilities.", "Improve reconciliation and review routines.", "Set a management reporting cadence with clear open items."],
    engagement: "Recurring monthly engagement based on team structure, entities and close scope.",
  },
  "fractional-cfo": {
    title: "Fractional CFO", division: "Business Advisory",
    description: "Get executive financial guidance on cash flow, forecasting, profitability and decision-making.",
    intro: "Build a financial view that connects near-term cash needs to the operating decisions ahead.",
    outcomes: ["Set a practical cash flow and forecasting cadence.", "Review business drivers, budget variances and scenario assumptions.", "Prioritize the financial decisions and reporting leadership needs."],
    engagement: "Recurring monthly engagement based on objectives, meeting cadence and reporting.",
  },
  "financial-automation": {
    title: "Financial Automation", division: "Technology Solutions",
    description: "Reduce repetitive work in reconciliations, financial reporting and data preparation with controlled automation.",
    intro: "Identify the recurring finance work that can be standardized and automated, with review points for exceptions.",
    outcomes: ["Map the current workflow and identify manual bottlenecks.", "Define approved rules, controls and exception handling.", "Implement and validate the scoped changes with your team."],
    engagement: "Project quote based on systems, data sources and scope.",
  },
  "systems-integration": {
    title: "Systems Integration", division: "Technology Solutions",
    description: "Connect financial and operational systems with defined mappings, controlled feeds and validation.",
    intro: "Give teams a dependable path between finance systems, source data and reporting processes.",
    outcomes: ["Identify sources, destinations and ownership of each feed.", "Define mappings, reconciliation and exception handling.", "Test the agreed integration and document operations."],
    engagement: "Custom quote for integrations, acquisition data and enterprise requirements.",
  },
  "systems-implementation": {
    title: "Systems Implementation", division: "Technology Solutions",
    description: "Plan and deliver ERP and financial systems implementations with clear requirements, data readiness and testing.",
    intro: "Coordinate finance requirements, system decisions and cutover around the work people need to do after launch.",
    outcomes: ["Define financial workflows and acceptance criteria.", "Plan migration, mapping, testing and cutover.", "Support training, issue triage and handoff for the agreed scope."],
    engagement: "Custom quote for ERP and financial systems projects.",
  },
} satisfies Record<string, Service>;

export type ServiceId = keyof typeof services;
export const serviceIds = Object.keys(services) as ServiceId[];

export const expressOffers = {
  "quickbooks-health": {
    title: "QuickBooks Health Check",
    deliverable: "A written diagnostic covering reconciliation status, common classification issues and recommended next steps.",
    boundary: "Diagnostic for one QuickBooks company. Cleanup, corrections and implementation are quoted separately.",
  },
  "cash-flow": {
    title: "Cash Flow Diagnostic",
    deliverable: "A cash-flow review and a prioritized summary of timing gaps using an agreed business snapshot.",
    boundary: "One business and one agreed period. Recurring forecasting and financial implementation are separate.",
  },
  "financial-health": {
    title: "Business Financial Health Review",
    deliverable: "A review of current statements with key reporting and financial-control priorities.",
    boundary: "One entity and one agreed reporting period. Bookkeeping, corrections and tax preparation are separate.",
  },
  "systems-assessment": {
    title: "Financial Systems Assessment",
    deliverable: "A review of one financial workflow and a prioritized list of system and automation opportunities.",
    boundary: "Assessment only. Configuration, software purchases and integration delivery are quoted separately.",
  },
} as const;

export type ExpressId = keyof typeof expressOffers;
export const expressIds = Object.keys(expressOffers) as ExpressId[];

export const inquiryServices = [
  ...serviceIds.map((id) => services[id].title),
  ...expressIds.map((id) => expressOffers[id].title),
  "Excel & Reporting Rescue", "Professional Consultation", "Professional Partnerships",
  "QuickBooks Setup", "Financial Reporting", "Other",
] as const;

export const priorityServices: ServiceId[] = [
  "quickbooks-rescue", "catch-up-bookkeeping", "year-end-cleanup", "fractional-controller", "financial-automation",
];

export const matchOptions = [
  { id: "quickbooks", problem: "QuickBooks balances or reports look wrong", path: "/quickbooks-rescue", title: "QuickBooks Rescue", action: "Request Quote", href: "/contact" },
  { id: "behind", problem: "My books are months behind", path: "/catch-up-bookkeeping", title: "Catch-Up Bookkeeping", action: "Request Quote", href: "/contact" },
  { id: "close", problem: "I need to get ready for year-end", path: "/year-end-cleanup", title: "Year-End Financial Cleanup", action: "Request Quote", href: "/contact" },
  { id: "ongoing", problem: "I need recurring finance support", path: "/fractional-controller", title: "Fractional Controller", action: "Request Quote", href: "/contact" },
  { id: "repetitive", problem: "My reporting process is too manual", path: "/financial-automation", title: "Financial Automation", action: "Request Quote", href: "/contact" },
  { id: "diagnostic", problem: "I want a focused review with a defined scope", path: "/express-services", title: "Express Services", action: "View Express Services", href: "/express-services" },
  { id: "guidance", problem: "I want to talk through a financial decision", path: "/consultation", title: "Professional Consultation", action: "Book Now", href: "/consultation" },
] as const;

export function money(amount: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency", currency: "USD", maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
  }).format(amount);
}
