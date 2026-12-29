export function deployment(stage, env) {
  if (stage !== 'development') throw new Error('Only development is authorized');
  const phase = env.ROAMIE_DEPLOY_PHASE || 'foundation';
  if (!['foundation', 'database', 'application'].includes(phase)) throw new Error('Invalid deployment phase');
  const config = { account: '737498657979', region: 'ap-south-1', phase,
    platformPrefix: '/platform/development-next' };
  if (phase === 'foundation') return config;
  if (env.ROAMIE_SHARED_RDS_ID !== 'development-shared-postgres') {
    throw new Error('ROAMIE_SHARED_RDS_ID must identify the parallel shared development instance');
  }
  if (!/^737498657979\.dkr\.ecr\.ap-south-1\.amazonaws\.com\/roamie-development-api@sha256:[a-f0-9]{64}$/.test(env.ROAMIE_API_IMAGE || '')) {
    throw new Error('ROAMIE_API_IMAGE must be an immutable Kora development ECR digest');
  }
  const database = { ...config, sharedRds: env.ROAMIE_SHARED_RDS_ID, image: env.ROAMIE_API_IMAGE };
  if (phase === 'database') return database;
  const domain = env.ROAMIE_DEV_DOMAIN || '';
  if (domain !== 'dev-roamie-api.tesserix.app') {
    throw new Error('ROAMIE_DEV_DOMAIN must be dev-roamie-api.tesserix.app');
  }
  if (!/^Z[A-Z0-9]+$/.test(env.ROAMIE_DEV_ZONE_ID || '')) throw new Error('ROAMIE_DEV_ZONE_ID is required');
  const recipients = JSON.parse(env.DEV_RECIPIENTS || 'null');
  if (!Array.isArray(recipients) || recipients.length < 1 || recipients.length > 100
      || recipients.some(value => typeof value !== 'string' || !/^[^\s@]+@[^\s@]+$/.test(value))) {
    throw new Error('DEV_RECIPIENTS must contain team recipient addresses');
  }
  if (!env.RESEND_FROM || !/^[^\r\n]+@[^\s@]+/.test(env.RESEND_FROM)) throw new Error('RESEND_FROM is required');
  return { ...config, domain, sharedRds: env.ROAMIE_SHARED_RDS_ID, zoneId: env.ROAMIE_DEV_ZONE_ID, image: env.ROAMIE_API_IMAGE,
    resendFrom: env.RESEND_FROM };
}
