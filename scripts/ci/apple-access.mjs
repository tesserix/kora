import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const bundleId = 'app.tesserix.kora';

export async function verifyAppleAccess(appId, lookup) {
  if (!/^[1-9][0-9]+$/.test(appId ?? '')) throw new Error('Expected a numeric ROAMIE_ASC_APP_ID.');
  let app;
  try {
    app = await lookup();
  } catch {
    throw new Error('Cannot verify the EAS and Apple connection. Check the Expo session and Kora submission key.');
  }
  if (!app) {
    throw new Error('Apple cannot find app.tesserix.kora for this team. Check Apps, Removed Apps and the submission key before building.');
  }
  if (app.id !== appId || app.attributes?.bundleId !== bundleId) {
    throw new Error('The Apple record does not match ROAMIE_ASC_APP_ID and app.tesserix.kora.');
  }
}

// Use the pinned CLI's submission credential resolver. Never serialize the key
// or call the submission setup helper, which can create tester groups.
async function lookupKora() {
  const cli = createRequire(realpathSync(execFileSync('which', ['eas'], { encoding: 'utf8' }).trim()));
  if (cli('../package.json').version !== '28.5.0') throw new Error('Unexpected EAS version');
  const Session = cli('../build/user/SessionManager').default;
  const { resolveAscApiKeyForAppCredentialsAsync } = cli('../build/credentials/ios/actions/AscApiKeyUtils');
  const { authenticateAsync, getRequestContext } = cli('../build/credentials/ios/appstore/authenticate');
  const { AuthenticationMode, AppleTeamType } = cli('../build/credentials/ios/appstore/authenticateTypes');
  const { App } = cli('@expo/apple-utils');
  const { expo } = JSON.parse(readFileSync(new URL('../../apps/mobile/app.json', import.meta.url)));
  if (expo.owner !== 'tesserix-org' || expo.slug !== 'roamie' || expo.ios.bundleIdentifier !== bundleId) {
    throw new Error('Unexpected project');
  }
  const session = new Session({ setActor() {} });
  const { actor, authenticationInfo } = await session.ensureLoggedInAsync({ nonInteractive: true });
  const account = actor.accounts.find(item => item.name === expo.owner);
  if (!account) throw new Error('Missing Expo account');
  const key = await resolveAscApiKeyForAppCredentialsAsync({
    graphqlClient: session.getGraphqlClient(authenticationInfo),
    app: { account, projectName: expo.slug, bundleIdentifier: bundleId },
  });
  if (!key?.teamId || !key.ascApiKey) throw new Error('Missing Apple team or key');
  const auth = await authenticateAsync({
    ...key, mode: AuthenticationMode.API_KEY, teamType: AppleTeamType.COMPANY_OR_ORGANIZATION,
  });
  return App.findAsync(getRequestContext(auth), { bundleId });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyAppleAccess(process.env.ROAMIE_ASC_APP_ID, lookupKora);
    console.log('Apple confirmed the configured Kora app and bundle.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
