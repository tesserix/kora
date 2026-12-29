'use strict';
async function start() {
  let config;
  try {
    const response = await fetch('/v1/auth/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Sign-in unavailable');
    config = await response.json();
    if (!config.browserClientId || !config.providers.google) throw new Error('Browser sign-in unavailable');
    document.getElementById('docs-sign-out').hidden = false;
    document.getElementById('sign-in-status').textContent = 'You are signed in to the documentation. Select Authorize to use the same approved Google account for API requests.';
  } catch {
    document.getElementById('sign-in-status').textContent =
      'Google sign-in is temporarily unavailable. You can still read the API specification. Refresh to retry.';
  }
  const ui = SwaggerUIBundle({
    url: '/openapi.json', dom_id: '#swagger-ui', deepLinking: true,
    persistAuthorization: false, queryConfigEnabled: false, validatorUrl: null,
    oauth2RedirectUrl: `${window.location.origin}/docs/oauth2-redirect.html`,
  });
  window.ui = ui;
  if (config?.browserClientId && config.providers?.google) {
    ui.initOAuth({
      clientId: config.browserClientId, appName: 'Kora development API',
      usePkceWithAuthorizationCodeGrant: true,
      scopes: ['openid', 'email', 'profile'],
      additionalQueryStringParams: { prompt: 'select_account', identity_provider: 'Google' },
    });
  }
}
start();
