/// <reference path="./.sst/platform/config.d.ts" />

const PLATFORM_GATEWAY_READER = "arn:aws:iam::916521377677:role/roamie-development-gateway-reader";
export default $config({
  async app(input) {
    const { deployment } = await import("./config.mjs");
    const config = deployment(input.stage, process.env);
    return {
      name: "roamie",
      home: "aws",
      removal: "retain",
      protect: true,
      providers: {
        aws: {
          version: "7.20.0",
          region: "ap-south-1",
          allowedAccountIds: [config.account],
          ...(process.env.AWS_ACCESS_KEY_ID ? {} : { profile: "tesserix-development" }),
        },
      },
    };
  },
  async run() {
    const { deployment } = await import("./config.mjs");
    const config = deployment($app.stage, process.env);
    const repository = new aws.ecr.Repository("ApiRepository", {
      name: "roamie-development-api",
      imageTagMutability: "IMMUTABLE",
      imageScanningConfiguration: { scanOnPush: true },
      encryptionConfigurations: [{ encryptionType: "AES256" }],
      forceDelete: false,
    });
    if (config.phase === "foundation") return { repository: repository.repositoryUrl };

    const parameterArn = (name: string) =>
      `arn:aws:ssm:ap-south-1:${config.account}:parameter/roamie/development/${name}`;
    const metadata = async (path: string) => (await aws.ssm.getParameter({
      name: `${config.platformPrefix}/${path}`, withDecryption: false,
    })).value;
    const vpcId = await metadata("network/vpc-id");
    const vpc = await aws.ec2.getVpc({ id: vpcId });
    if (vpc.cidrBlock !== "10.40.0.0/16" || vpc.tags.Name !== "development-shared") {
      throw new Error("Kora must use the new foundation shared development VPC");
    }
    const privateSubnets = (await metadata("network/private-subnet-ids")).split(",");
    const publicSubnets = (await metadata("network/public-subnet-ids")).split(",");
    if (privateSubnets.length < 2 || publicSubnets.length < 2) {
      throw new Error("Foundation must provide two private and two public subnets");
    }
    if (await metadata("postgres/instance-id") !== config.sharedRds) {
      throw new Error("Foundation must publish the parallel shared RDS contract");
    }
    const sharedDb = await aws.rds.getInstance({ dbInstanceIdentifier: config.sharedRds });
    const expectedResource = await metadata("postgres/resource-id");
    if (expectedResource !== "db-3JVMXNZ43HN2PRVLUOVJWQSAQU" || sharedDb.resourceId !== expectedResource
      || !sharedDb.storageEncrypted || sharedDb.publiclyAccessible || sharedDb.engine !== "postgres"
      || sharedDb.port !== 5432 || sharedDb.tags.stack !== "parallel-development" || sharedDb.tags.product !== "shared") {
      throw new Error("Shared RDS must be private PostgreSQL on port 5432");
    }
    const databaseGroups = await Promise.all(sharedDb.vpcSecurityGroups.map(id => aws.ec2.getSecurityGroup({ id })));
    if (databaseGroups.length !== 1 || databaseGroups.some(group => group.vpcId !== vpcId)
      || sharedDb.vpcSecurityGroups[0] !== await metadata("postgres/security-group-id")) {
      throw new Error("Shared RDS must use the foundation development VPC");
    }
    const budget: unknown = JSON.parse(await metadata("postgres/connection-budget"));
    if (!budget || typeof budget !== "object" || !("roamie" in budget)
      || typeof budget.roamie !== "number" || !Number.isInteger(budget.roamie) || budget.roamie < 8) {
      throw new Error("Foundation must approve Kora's eight-connection runtime budget");
    }
    const appGroupId = await metadata("postgres/clients/roamie/security-group-id");
    const appGroup = await aws.ec2.getSecurityGroup({ id: appGroupId });
    if (appGroup.vpcId !== vpcId || appGroup.name !== "development-shared-roamie") {
      throw new Error("Foundation must approve the Kora runtime group before deployment");
    }
    const appSg = aws.ec2.SecurityGroup.get("Application", appGroupId);
    const approvedDatabaseHost = aws.ec2.SecurityGroup.get("SharedDatabaseNetwork", sharedDb.vpcSecurityGroups[0]).ingress.apply(rules => {
      if (!rules.some(rule => rule.protocol === "tcp" && rule.fromPort === 5432
        && rule.toPort === 5432 && rule.securityGroups?.includes(appGroupId))) {
        throw new Error("Foundation must approve the Kora database ingress before deployment");
      }
      return sharedDb.address;
    });
    const identity = Object.fromEntries(await Promise.all([
      "user-pool-id", "hosted-origin", "clients/ios", "clients/android", "clients/browser", "google-enabled", "apple-enabled",
    ].map(async path => [path, (await aws.ssm.getParameter({
      name: `/roamie/development/auth/cognito/${path}`, withDecryption: false,
    })).value])));
    if (identity["user-pool-id"] !== "ap-south-1_1IHGnbfVY" || identity["google-enabled"] !== "true") {
      throw new Error("The dedicated Kora Cognito Google provider must be ready before runtime cutover");
    }
    const baseEnvironment = {
      ROAMIE_STAGE: "development",
      AWS_REGION: "ap-south-1",
      AUTH_ENABLED: "true",
      AI_ENABLED: "false",
      RUN_WORKERS: "false",
      PORT: "8080",
      PGHOST: approvedDatabaseHost,
      PGPORT: "5432",
      PGPOOL_MAX_CONNECTIONS: "2",
      PGDATABASE: "roamie_development",
      PGUSER: "roamie_app",
      PGSSLROOTCERT: "/app/rds-ca.pem",
      AUTH_PROVIDER: "cognito",
      COGNITO_USER_POOL_ID: identity["user-pool-id"],
      COGNITO_HOSTED_ORIGIN: identity["hosted-origin"],
      COGNITO_IOS_CLIENT_ID: identity["clients/ios"],
      COGNITO_ANDROID_CLIENT_ID: identity["clients/android"],
      COGNITO_DOCS_CLIENT_ID: identity["clients/browser"],
      COGNITO_GOOGLE_ENABLED: identity["google-enabled"],
      COGNITO_APPLE_ENABLED: identity["apple-enabled"],
      RUST_LOG: "info",
    };
    const ssmKey = aws.kms.getAliasOutput({ name: "alias/aws/ssm" });
    const namespace = new aws.servicediscovery.PrivateDnsNamespace("Internal", {
      name: "roamie-development.internal", vpc: vpcId,
    });
    const cluster = new sst.aws.Cluster("Cluster", { vpc: {
      id: vpcId, securityGroups: [appSg.id], containerSubnets: privateSubnets,
      loadBalancerSubnets: publicSubnets,
      cloudmapNamespaceId: namespace.id, cloudmapNamespaceName: namespace.name,
    } });
    const administratorSecret = await metadata("postgres/admin-secret-arn");
    if (!administratorSecret.startsWith(`arn:aws:secretsmanager:ap-south-1:${config.account}:secret:`)
      || !sharedDb.masterUserSecrets.some(secret => secret.secretArn === administratorSecret)) {
      throw new Error("Shared RDS administrator secret must be in the development account");
    }
    const initialize = new sst.aws.Task("InitializeDatabase", {
      cluster, image: config.image, architecture: "x86_64", cpu: "0.25 vCPU", memory: "0.5 GB",
      command: ["init-db"],
      logging: { retention: "2 weeks" },
      environment: { ...baseEnvironment, SHARED_DB_ADMIN_SECRET_ARN: administratorSecret },
      permissions: [
        { actions: ["secretsmanager:GetSecretValue"], resources: [administratorSecret] },
        { actions: ["ssm:GetParameter", "ssm:PutParameter"], resources: [
          parameterArn("db/migration-password"), parameterArn("db/runtime-password"),
          parameterArn("db/console-password"),
        ] },
        { actions: ["kms:Decrypt", "kms:Encrypt", "kms:GenerateDataKey"], resources: [ssmKey.targetKeyArn] },
      ],
    });
    const migration = new sst.aws.Task("Migrate", {
      cluster, image: config.image, architecture: "x86_64", cpu: "0.25 vCPU", memory: "0.5 GB",
      command: ["migrate"],
      logging: { retention: "2 weeks" },
      environment: { ...baseEnvironment, PGUSER: "roamie_migration" },
      ssm: { PGPASSWORD: parameterArn("db/migration-password") },
    });
    const databaseOutputs = {
      repository: repository.repositoryUrl,
      sharedDatabase: sharedDb.id, database: "roamie_development",
      cluster: cluster.nodes.cluster.arn, subnets: privateSubnets, securityGroup: appSg.id,
      initializeTask: initialize.taskDefinition, migrationTask: migration.taskDefinition,
    };
    if (config.phase === "database") return databaseOutputs;
    const zone = await aws.route53.getZone({ zoneId: config.zoneId });
    if (zone.privateZone || zone.name.replace(/\.$/, "") !== config.domain) {
      throw new Error("The hosted zone must be the confirmed public development domain");
    }
    const environment = { ...baseEnvironment,
      RESEND_FROM: config.resendFrom,
    };
    const sharedResendArn = (await aws.ssm.getParameter({
      name: "/platform/development/messaging/resend-api-key-arn", withDecryption: false,
    })).value;
    if (!/^arn:aws:secretsmanager:ap-south-1:737498657979:secret:\/shared\/development\/resend\/api-key-[A-Za-z0-9]{6}$/.test(sharedResendArn)) {
      throw new Error("Resend must use the approved shared development secret");
    }
    const secrets = {
      PGPASSWORD: "db/runtime-password",
      PLACES_API_KEY: "places/api-key",
      RESEND_API_KEY: sharedResendArn,
      EMAIL_RECIPIENT_ALLOWLIST: "mail/recipient-allowlist",
      SWAGGER_ALLOWED_EMAILS: "auth/swagger/allowed-emails",
      SWAGGER_SESSION_KEY: "auth/swagger/session-key",
    };
    const secretArns = Object.fromEntries(Object.entries(secrets).map(([key, value]) => [key, value.startsWith("arn:") ? value : parameterArn(value)]));
    const { AWS_REGION: _region, ...lambdaEnvironment } = environment;
    const role = new aws.iam.Role("ApiRole", {
      // Fixed name: the Platform gateway reader trusts exactly this role.
      name: "roamie-development-api",
      assumeRolePolicy: aws.iam.assumeRolePolicyForPrincipal({ Service: "lambda.amazonaws.com" }),
    });
    const vpcPolicy = new aws.iam.RolePolicyAttachment("ApiVpcAccess", {
      role: role.name,
      policyArn: "arn:aws:iam::aws:policy/service-role/AWSLambdaVPCAccessExecutionRole",
    });
    const parameterPolicy = new aws.iam.RolePolicy("ApiParameters", {
      role: role.name,
      policy: $jsonStringify({ Version: "2012-10-17", Statement: [
        { Effect: "Allow", Action: ["ssm:GetParameter"], Resource: Object.values(secretArns).filter(arn => arn.startsWith("arn:aws:ssm:")) },
        { Effect: "Allow", Action: ["secretsmanager:GetSecretValue"], Resource: [sharedResendArn] },
        { Effect: "Allow", Action: ["sts:AssumeRole"], Resource: [PLATFORM_GATEWAY_READER] },
        { Effect: "Allow", Action: ["kms:Decrypt"], Resource: ssmKey.targetKeyArn,
          Condition: { StringEquals: { "kms:ViaService": "ssm.ap-south-1.amazonaws.com" } } },
      ] }),
    });
    const logGroup = new aws.cloudwatch.LogGroup("ApiLogs", {
      name: "/aws/lambda/roamie-development-api",
      retentionInDays: 14,
    });
    const api = new aws.lambda.Function("Api", {
      name: "roamie-development-api",
      packageType: "Image",
      imageUri: config.image,
      architectures: ["x86_64"],
      role: role.arn,
      memorySize: 256,
      timeout: 95,
      reservedConcurrentExecutions: 2,
      ephemeralStorage: { size: 512 },
      vpcConfig: { subnetIds: privateSubnets, securityGroupIds: [appSg.id] },
      environment: { variables: {
        ...lambdaEnvironment,
        // Only the API uses the Platform gateway; Media and jobs keep AI off.
        AI_ENABLED: "true",
        AI_GATEWAY_ORIGIN: "https://agentgateway.tesserix.app",
        SSM_PARAMETERS: JSON.stringify(Object.fromEntries(Object.entries(secrets).map(([key, value]) => [key, value.startsWith("arn:") ? value : `/roamie/development/${value}`]))),
      } },
      loggingConfig: { logFormat: "JSON", logGroup: logGroup.name },
    }, { dependsOn: [logGroup, vpcPolicy, parameterPolicy] });
    const url = new aws.lambda.FunctionUrl("ApiUrl", {
      functionName: api.name,
      authorizationType: "NONE",
    });
    new aws.lambda.Permission("PublicApiUrl", {
      action: "lambda:InvokeFunctionUrl", function: api.name, principal: "*", functionUrlAuthType: "NONE",
    });
    new aws.lambda.Permission("PublicApiInvoke", {
      action: "lambda:InvokeFunction", function: api.name, principal: "*", invokedViaFunctionUrl: true,
    });
    const mediaIngress = new aws.ec2.SecurityGroup("MediaIngress", {
      vpcId, description: "Kora media load balancer ingress",
    });
    const media = new sst.aws.Service("Media", {
      cluster, image: config.image, architecture: "x86_64", cpu: "0.5 vCPU", memory: "1 GB",
      environment, ssm: secretArns,
      scaling: { min: 1, max: 1 },
      wait: true,
      logging: { retention: "2 weeks" },
      transform: {
        loadBalancer: { idleTimeout: 100 },
        service: args => {
          args.networkConfiguration = {
            assignPublicIp: false, subnets: privateSubnets,
            securityGroups: [appSg.id, mediaIngress.id],
          };
        },
      },
      loadBalancer: {
        domain: { name: `media.${config.domain}`, dns: sst.aws.dns({ zone: config.zoneId }) },
        rules: [{ listen: "443/https", forward: "8080/http" }],
        health: { "8080/http": { path: "/healthz" } },
      },
    });
    new aws.ec2.SecurityGroupRule("MediaFromLoadBalancer", {
      type: "ingress", securityGroupId: mediaIngress.id,
      sourceSecurityGroupId: media.nodes.loadBalancer.securityGroups.apply(groups => {
        if (groups.length !== 1) throw new Error("Media must have exactly one load balancer security group");
        return groups[0];
      }),
      protocol: "tcp", fromPort: 8080, toPort: 8080,
    });
    new sst.aws.Service("ReminderWorker", {
      cluster, image: config.image, architecture: "x86_64", cpu: "0.25 vCPU", memory: "0.5 GB",
      environment: { ...environment, RUN_WORKERS: "true" },
      ssm: { PGPASSWORD: secretArns.PGPASSWORD, RESEND_API_KEY: secretArns.RESEND_API_KEY,
        EMAIL_RECIPIENT_ALLOWLIST: secretArns.EMAIL_RECIPIENT_ALLOWLIST,
        SWAGGER_ALLOWED_EMAILS: secretArns.SWAGGER_ALLOWED_EMAILS,
        SWAGGER_SESSION_KEY: secretArns.SWAGGER_SESSION_KEY },
      scaling: { min: 1, max: 1 },
      wait: true,
      logging: { retention: "2 weeks" },
    });
    const noCache = await aws.cloudfront.getCachePolicy({ name: "Managed-CachingDisabled" });
    if (!noCache.id) throw new Error("CloudFront caching-disabled policy is required");
    const cachePolicy = noCache.id;
    const routes: Record<string, { url: $util.Input<string>; cachePolicy: string }> = {
      "/*": { url: url.functionUrl, cachePolicy },
    };
    for (const route of ["memories/*", "talk/*", "signs/*", "receipts/*", "statements/*"]) {
      routes[`/v1/${route}`] = { url: media.url, cachePolicy };
    }
    const router = new sst.aws.Router("ApiEdge", {
      domain: { name: config.domain, dns: sst.aws.dns({ zone: config.zoneId }) },
      routes,
      transform: { cdn: args => {
        args.origins = $util.output(args.origins).apply(origins => origins.map(origin => ({
          ...origin,
          customOriginConfig: origin.customOriginConfig
            ? { ...origin.customOriginConfig, originReadTimeout: 95 }
            : undefined,
        })));
        args.customErrorResponses = [403, 404, 500, 502, 503, 504].map(errorCode => ({
          errorCode, errorCachingMinTtl: 0,
        }));
      } },
    });
    for (const [name, metricName] of [["ApiErrors", "Errors"], ["ApiThrottles", "Throttles"]]) {
      new aws.cloudwatch.MetricAlarm(name, {
        namespace: "AWS/Lambda", metricName, dimensions: { FunctionName: api.name },
        comparisonOperator: "GreaterThanOrEqualToThreshold", threshold: 1,
        evaluationPeriods: 1, period: 300, statistic: "Sum", treatMissingData: "notBreaching",
      });
    }
    return { ...databaseOutputs, api: router.url };
  },
});
