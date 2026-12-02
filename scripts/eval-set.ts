export type EvalCase = {
  text: string;
  answers?: Record<string, unknown>;
  /** Keys a reasonable model may also extract without being wrong. */
  allow?: string[];
};

/** Real estate enquiries as people actually write them. Values are what the default question bank stores. */
export const EVAL_SET: EvalCase[] = [
  { text: "Hi, I'm Priya", answers: { name: "Priya" } },
  { text: "my name is Daniel O'Connor", answers: { name: "Daniel O'Connor" } },
  { text: "We're looking to buy our first home", answers: { intent: "buy" }, allow: ["property_type"] },
  { text: "Need a place to rent from next month", answers: { intent: "rent", timeline: "1_3_months" } },
  { text: "Thinking about selling my condo", answers: { intent: "sell", property_type: "condo" } },
  { text: "Looking for an investment property, maybe a rental", answers: { intent: "invest" } },
  { text: "A detached house ideally", answers: { property_type: "house" } },
  { text: "2-bed flat", answers: { bedrooms: 2, property_type: "apartment" } },
  { text: "townhouse or condo, not fussy", allow: ["property_type"] },
  { text: "Just a plot of land to build on", answers: { property_type: "land" } },
  { text: "Retail unit for my shop", answers: { property_type: "commercial" }, allow: ["intent"] },
  { text: "Somewhere in Riverside or Oak Park", answers: { location: "Riverside or Oak Park" } },
  { text: "around 450k", answers: { budget: "250k_500k" } },
  { text: "Budget's about 1.2 million", answers: { budget: "1m_2m" } },
  { text: "up to $800,000", answers: { budget: "500k_1m" } },
  { text: "can't go over 200k", answers: { budget: "under_250k" } },
  { text: "Money's not really an issue, 3m plus", answers: { budget: "over_2m" } },
  { text: "I can do about $2,000 a month", answers: { rent_budget: "1500_2500" } },
  { text: "Rent under 1400 please", answers: { rent_budget: "under_1500" } },
  { text: "3 bedrooms minimum", answers: { bedrooms: 3 } },
  { text: "a studio is fine", answers: { bedrooms: 0 }, allow: ["property_type"] },
  { text: "ASAP, our lease ends in two weeks", answers: { timeline: "asap" } },
  { text: "Within the next 3 months", answers: { timeline: "1_3_months" } },
  { text: "probably in the spring, 4 or 5 months away", answers: { timeline: "3_6_months" } },
  { text: "Next year sometime", answers: { timeline: "6_12_months" } },
  { text: "Honestly just browsing for now", answers: { timeline: "just_browsing" } },
  { text: "Paying cash", answers: { financing: "cash" } },
  { text: "We've been pre-approved with Chase", answers: { financing: "pre_approved" } },
  { text: "We'd need a mortgage", answers: { financing: "need_mortgage" } },
  { text: "Not sure how we'll finance it yet", answers: { financing: "not_sure" } },
  { text: "Yes we'd have to sell our current place first", answers: { sell_first: "yes" } },
  { text: "No, already working with someone at Redfin", answers: { other_agent: "yes" } },
  { text: "Nope, no agent", answers: { other_agent: "no" } },
  { text: "you can reach me at priya.s@gmail.com", answers: { email: "priya.s@gmail.com" } },
  { text: "I'd rather not give my email", answers: { email: "declined" } },
  { text: "Must have parking and allow dogs", answers: { notes: "Must have parking and allow dogs" } },
  { text: "Hi I'm Tom, want to buy a 4 bed house in Hillcrest, budget 900k, pre-approved", answers: { name: "Tom", intent: "buy", bedrooms: 4, property_type: "house", location: "Hillcrest", budget: "500k_1m", financing: "pre_approved" } },
  { text: "Selling our 3 bed townhouse on Maple Street, want to list within a month", answers: { intent: "sell", property_type: "townhouse", property_address: "Maple Street", timeline: "asap" }, allow: ["bedrooms"] },
  { text: "Looking to rent a 1 bedroom apartment downtown around 1800/month, moving in 6 weeks", answers: { intent: "rent", bedrooms: 1, property_type: "apartment", location: "downtown", rent_budget: "1500_2500", timeline: "1_3_months" } },
  { text: "hello", allow: [] },
  { text: "thanks!", allow: [] },
  { text: "What are your fees?", allow: [] },
  { text: "Do you have any houses with a pool?", allow: ["property_type"] },
  { text: "My sister is also looking to rent, she has a budget of 3k", allow: [] },
];
