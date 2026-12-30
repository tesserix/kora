import { apiRequest } from './trip-api';
import type { Specialist } from './trip-manager';
import type { Trip } from './trips';

export type ChatMessage = { role: 'traveller' | 'kora'; text: string };

// The server takes at most 12 messages; older turns drop off.
export function askKora(messages: ChatMessage[], trip?: Trip, signal?: AbortSignal): Promise<string> {
  const context = trip ? {
    destination: trip.destination, start: trip.startDate, end: trip.endDate,
    stops: trip.days.flatMap(day => day.stops.map(stop => stop.title)).filter(Boolean).slice(0, 40).map(title => title.slice(0, 160)),
  } : undefined;
  return apiRequest<{ reply: string }>('/v1/ask', { messages: messages.slice(-12), trip: context }, r => r.json(), 30000, signal).then(r => r.reply);
}

export type AskRoute = { path: '/sos' | '/talk' | '/wallet' | '/nearby' } | { specialist: Specialist };

// shortcut: keyword routing, not a model; upgrade to server-side intent detection if misroutes show up in analytics.
const RULES: [RegExp, AskRoute][] = [
  [/\b(emergency|police|ambulance|hospital|sos|help me|stolen|lost my passport)\b/, { path: '/sos' }],
  [/\b(translate|say|how do (you|i) say|what does .* mean|in (japanese|french|spanish|italian|german|thai|korean|chinese))\b/, { path: '/talk' }],
  [/\b(spent|spend|expense|add (a )?cost|receipt|split|owe|budget)\b/, { path: '/wallet' }],
  [/\b(pharmacy|atm|cash machine|toilet|nearby|near me|close by)\b/, { path: '/nearby' }],
  [/\b(exchange|currency|convert|rate|yen|euro|dollar|rupee|baht)\b/, { specialist: 'currency-exchange' }],
  [/\b(get to|get from|route|train|bus|metro|subway|taxi|walk to|how far|directions)\b/, { specialist: 'routes' }],
  [/\b(eat|food|dinner|lunch|breakfast|restaurant|cafe|coffee|vegan|vegetarian|halal|drink|bar)\b/, { specialist: 'food' }],
  [/\b(buy|shop|shopping|souvenir|market|mall|gift)\b/, { specialist: 'shopping' }],
  [/\b(plan|itinerary|schedule|day trip|days in)\b/, { specialist: 'trip-planner' }],
  [/\b(memory|memories|photo spot|postcard|album)\b/, { specialist: 'memories' }],
];

export function routeAsk(question: string): AskRoute {
  const text = question.toLowerCase();
  return RULES.find(([pattern]) => pattern.test(text))?.[1] ?? { specialist: 'activities' };
}
