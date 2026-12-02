const opt = (value: string, label: string) => ({ value, label });

const BUYING = { field: "intent", op: "in", value: ["buy", "invest"] };

/** Real estate qualification questions. Edit, reorder or replace them in the admin panel for any other business. */
export const QUESTION_SEED = [
  { key: "name", text: "First, what's your name?", fieldType: "text" },
  {
    key: "intent", text: "Are you looking to buy, rent, sell, or invest?", fieldType: "select",
    options: [opt("buy", "Buy"), opt("rent", "Rent"), opt("sell", "Sell"), opt("invest", "Invest")],
  },
  {
    key: "property_type", text: "What type of property is it: a house, apartment, condo, townhouse, land, or commercial?", fieldType: "select",
    options: [opt("house", "House"), opt("apartment", "Apartment"), opt("condo", "Condo"), opt("townhouse", "Townhouse"), opt("land", "Land"), opt("commercial", "Commercial"), opt("other", "Other")],
  },
  { key: "location", text: "Which areas or neighborhoods are you interested in?", fieldType: "text", askCondition: { field: "intent", op: "neq", value: "sell" } },
  { key: "property_address", text: "Where is the property you'd like to sell? The street or neighborhood is fine.", fieldType: "text", askCondition: { field: "intent", op: "eq", value: "sell" } },
  {
    key: "budget", text: "What's your budget? (under $250k, $250k–500k, $500k–1M, $1M–2M, or over $2M)", fieldType: "select", askCondition: BUYING,
    options: [opt("under_250k", "Under $250k"), opt("250k_500k", "$250k–500k"), opt("500k_1m", "$500k–1M"), opt("1m_2m", "$1M–2M"), opt("over_2m", "Over $2M")],
  },
  {
    key: "rent_budget", text: "What monthly rent are you aiming for? (under $1,500, $1,500–2,500, $2,500–4,000, or over $4,000)", fieldType: "select",
    askCondition: { field: "intent", op: "eq", value: "rent" },
    options: [opt("under_1500", "Under $1,500"), opt("1500_2500", "$1,500–2,500"), opt("2500_4000", "$2,500–4,000"), opt("over_4000", "Over $4,000")],
  },
  {
    key: "bedrooms", text: "How many bedrooms do you need?", fieldType: "number", options: { min: 0, max: 20 },
    askCondition: { all: [{ field: "intent", op: "neq", value: "sell" }, { field: "property_type", op: "in", value: ["house", "apartment", "condo", "townhouse", "other"] }] },
  },
  {
    key: "timeline", text: "When are you hoping to move (or sell)?", fieldType: "select",
    options: [opt("asap", "As soon as possible"), opt("1_3_months", "In 1–3 months"), opt("3_6_months", "In 3–6 months"), opt("6_12_months", "In 6–12 months"), opt("just_browsing", "Just browsing")],
  },
  {
    key: "financing", text: "How are you planning to pay: cash, already pre-approved for a mortgage, or still need a mortgage?", fieldType: "select", askCondition: BUYING,
    options: [opt("cash", "Cash"), opt("pre_approved", "Pre-approved mortgage"), opt("need_mortgage", "Need a mortgage"), opt("not_sure", "Not sure yet")],
  },
  {
    key: "sell_first", text: "Do you need to sell a property before you buy?", fieldType: "select", required: false,
    askCondition: { field: "intent", op: "eq", value: "buy" }, options: [opt("yes", "Yes"), opt("no", "No")],
  },
  { key: "other_agent", text: "Are you already working with another real estate agent?", fieldType: "select", options: [opt("yes", "Yes"), opt("no", "No")] },
  { key: "email", text: "What's the best email address for property details and your booking confirmation?", fieldType: "email" },
  // The last question: their own words, for the agent.
  { key: "notes", text: "Last one: is there anything else our agent should know? Must-haves, deal-breakers, questions?", fieldType: "text" },
].map((q, i) => ({ required: true, options: null as unknown, askCondition: null as unknown, ...q, order: (i + 1) * 10, active: true }));
