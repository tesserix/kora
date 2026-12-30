import { expect, test } from '@jest/globals';
import { routeAsk, type AskRoute } from '../ask';

test.each<[string, AskRoute]>([
  ['What should I eat in Kyoto for dinner?', { specialist: 'food' }],
  ['How do I get to Fushimi Inari by train?', { specialist: 'routes' }],
  ['Is it a good rate to exchange 100 dollars?', { specialist: 'currency-exchange' }],
  ['Where can I buy souvenirs?', { specialist: 'shopping' }],
  ['Plan my second day', { specialist: 'trip-planner' }],
  ['What is there to do on a rainy afternoon?', { specialist: 'activities' }],
  ['How do you say thank you in Japanese?', { path: '/talk' }],
  ['I spent 3000 yen on lunch', { path: '/wallet' }],
  ['I need a pharmacy', { path: '/nearby' }],
  ['My wallet was stolen, I need the police', { path: '/sos' }],
])('%s', (question, route) => expect(routeAsk(question)).toEqual(route));
