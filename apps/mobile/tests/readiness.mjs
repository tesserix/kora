import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';

export const features = {
  'Login and privacy': ['auth', 'auth-resume', 'sign-in-ui', 'sign-out', 'logout-http', 'production-auth', 'dev-auth', 'profile-privacy', 'privacy-links', 'apple-revocation', 'deletion-gate', 'ai-consent', 'account-store', 'analytics', 'avatar'],
  'App and accessibility': ['api', 'api-origin', 'accessibility', 'app-tabs', 'icons', 'typography', 'feedback', 'search-picker'],
  'Talk and recording': ['conversation', 'conversation-pair', 'hands-free', 'live-speech', 'voice', 'record-button', 'speech-completion', 'speech-recorder'],
  'Translation and camera': ['text-translate', 'recent-translations', 'camera-translate', 'photo-review', 'show-them', 'photo', 'photo-crop'],
  'Offline and SOS': ['communication-cards', 'offline-language-picker', 'offline-languages', 'offline-playback', 'offline-routing', 'offline-speech', 'offline-translation', 'sos'],
  'Nearby and location': ['location', 'nearby', 'nearby-places', 'interest-list', 'destination-lookup', 'stop-place-lookup'],
  'Trip planning': ['planning-jobs', 'travel-loading', 'trip-date-picker', 'trip-lifecycle', 'trip-store', 'trip-ui', 'trips', 'trip-readiness', 'trip-readiness-ui', 'trip-edit', 'journey-sync'],
  'Trip manager and sharing': ['ask', 'trip-manager', 'trip-manager-exchange', 'trip-manager-ui', 'trip-exports', 'trip-media', 'trip-memory-card'],
  'Budget and statements': ['wallet', 'money', 'statement', 'statement-review'],
  'Group expenses': ['group-budget', 'group-budget-screen', 'group-budget-ui', 'group-currency'],
  'Journey and passport': ['journal', 'route-map', 'stamp-landmark'],
  'Reminders': ['balance-reminders', 'reminder-notifications', 'reminder-settings', 'reminder-target', 'trip-reminders', 'weather-reminders'],
};

export function checkReadiness(results) {
  const counts = new Map();
  for (const result of results) {
    const suite = basename(result.name).replace(/\.test\.tsx?$/, '');
    if (counts.has(suite)) throw new Error('Duplicate suite: ' + suite);
    const cases = result.assertionResults;
    if (result.status !== 'passed' || !cases.length || cases.some(c => c.status !== 'passed')) {
      throw new Error('Incomplete suite: ' + suite);
    }
    counts.set(suite, cases.length);
  }
  const rows = Object.entries(features).map(([feature, suites]) => {
    let passed = 0;
    for (const suite of suites) {
      if (!counts.has(suite)) throw new Error('Missing suite: ' + suite);
      passed += counts.get(suite);
      counts.delete(suite);
    }
    return { feature, suites: suites.length, passed };
  });
  if (counts.size) throw new Error('Assign new suites to a feature: ' + [...counts].join(', '));
  return rows;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const report = JSON.parse(readFileSync(process.argv[2], 'utf8'));
  if (!report.success || report.wasInterrupted) throw new Error('Jest did not finish successfully');
  console.table(checkReadiness(report.testResults));
}
