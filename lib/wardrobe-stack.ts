import * as cdk from 'aws-cdk-lib';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaAuthorizer, HttpLambdaResponseType } from 'aws-cdk-lib/aws-apigatewayv2-authorizers';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as dynamodb from 'aws-cdk-lib/aws-dynamodb';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { NodejsFunction, NodejsFunctionProps } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as ssm from 'aws-cdk-lib/aws-ssm';
import * as cr from 'aws-cdk-lib/custom-resources';
import { Construct } from 'constructs';
import * as path from 'path';
import {
  GENERIC_MODEL_CATALOG_VERSION,
  genericModelIds,
} from '../src/functions/ai-profiles/catalog';
import { tryOnSecretName } from '../src/functions/ai-profiles/hooks';
import { SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS } from '../src/functions/shopping-links/deadline';
import {
  DEFAULT_PREFERRED_STORE_DOMAINS,
  SHOPPING_PREFERRED_STORES_PARAM_ENV,
  preferredStoresStringValue,
  shoppingPreferredStoresParamName,
} from '../src/functions/shopping-links/preferred-stores';
import { ITEM_PROCESSING_MAX_RECEIVE_COUNT } from '../src/shared/types';
import {
  addConversionEventSecrets,
  CONVERSION_WEBHOOK_LAMBDA_TIMEOUT_SECONDS,
  grantConversionEventSecretRead,
} from './conversion-events';
import { addEntitlements } from './entitlements';
import { addOwnerNotify } from './owner-notify';
import { addStripeSecrets, grantStripeSecretRead } from './stripe';
import { addSupportInbox } from './support-inbox';
import { addSupportMail } from './support-mail';
import { resolveUploadAllowedOrigins } from './upload-cors';

export interface WardrobeStackProps extends cdk.StackProps {
  stage?: string;
}

/** WARDROBE-207: API Gateway route-level throttle for public GET /billing/plans. */
export const BILLING_PLANS_THROTTLE_RATE_LIMIT = 10;
export const BILLING_PLANS_THROTTLE_BURST_LIMIT = 20;

export class WardrobeStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: WardrobeStackProps) {
    super(scope, id, props);

    const stage =
      props?.stage ??
      (this.node.tryGetContext('stage') as string | undefined) ??
      process.env.STAGE ??
      'dev';
    const isDev = stage === 'dev';
    const removalPolicy = isDev ? cdk.RemovalPolicy.DESTROY : cdk.RemovalPolicy.RETAIN;

    cdk.Tags.of(this).add('Service', 'wardrobe-backend');
    cdk.Tags.of(this).add('Stage', stage);

    // Single-table PK/SK matches backend.md §16–17 access patterns:
    // USER#{uid}                 / PROFILE (stripeCustomerId, trackingConsent) | WARDROBE#{wardrobeId} | AIPROFILE#{id}
    //                            / EVENT#{eventId} | DEVICE#{deviceId} | WISH#{wishId}
    // STRIPE_EVENT#{eventId}     / PROCESSED (ttl)
    // STRIPE_CUSTOMER#{cus_id}   / UID
    // WARDROBE#{wardrobeId}      / ITEM#{itemId} | OUTFIT#{outfitId}
    //                            | OUTFIT#{outfitId}#WORN#{YYYY-MM-DD}
    // SHARE#{token}              / SHARE
    // RATE#SUPPORT_CONTACT#{sha256(ip)} / WINDOW#{unixWindowStart}
    // AIPROFILE#GENERIC_MODEL    / AIPROFILE#{id}
    // GSI1 (sparse): TYPE#GENERIC_MODEL / AIPROFILE#{id}
    //                SHARE#USER#{uid}   / SHARE#{token}
    const table = new dynamodb.Table(this, 'WardrobeTable', {
      tableName: `wardrobe-app-${stage}`,
      partitionKey: { name: 'PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'SK', type: dynamodb.AttributeType.STRING },
      billingMode: dynamodb.BillingMode.PAY_PER_REQUEST,
      encryption: dynamodb.TableEncryption.AWS_MANAGED,
      deletionProtection: !isDev,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: !isDev,
      },
      // WARDROBE-96 shopping-link cache rows set `ttl` (unix seconds).
      // Other entities omit the attribute and are never expired by Dynamo.
      timeToLiveAttribute: 'ttl',
      removalPolicy,
    });

    // WARDROBE-43: list GENERIC_MODEL profiles for the try-on picker.
    // PERSONAL rows omit GSI1 attributes (sparse). WARDROBE-45 seeds catalog + GSI1
    // at deploy via GenericModelSeedFn.
    table.addGlobalSecondaryIndex({
      indexName: 'GSI1',
      partitionKey: { name: 'GSI1PK', type: dynamodb.AttributeType.STRING },
      sortKey: { name: 'GSI1SK', type: dynamodb.AttributeType.STRING },
      projectionType: dynamodb.ProjectionType.ALL,
    });

    // WARDROBE-176: browsers PUT to this bucket via POST /uploads and
    // POST /ai-profiles/{id}/uploads presigned URLs. Origins are explicit
    // (never '*'); override with CDK context uploadAllowedOrigins or
    // UPLOAD_ALLOWED_ORIGINS. API Gateway CORS stays allowOrigins ['*'].
    const mediaBucket = new s3.Bucket(this, 'MediaBucket', {
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      objectOwnership: s3.ObjectOwnership.BUCKET_OWNER_ENFORCED,
      versioned: false,
      cors: [
        {
          allowedMethods: [s3.HttpMethods.PUT],
          allowedOrigins: resolveUploadAllowedOrigins(this),
          allowedHeaders: ['Content-Type'],
          exposedHeaders: ['ETag'],
          maxAge: 3000,
        },
      ],
      removalPolicy,
      autoDeleteObjects: isDev,
    });

    // WARDROBE-15 queue + WARDROBE-16 enqueue + WARDROBE-17 worker +
    // WARDROBE-18/26 Gemini bg-remove + WARDROBE-19/27 Gemini classify +
    // WARDROBE-20/29 Gemini colour. Visibility must stay greater than the worker
    // timeout so an in-flight Gemini / vision invoke is not redelivered. After
    // maxReceiveCount (ITEM_PROCESSING_MAX_RECEIVE_COUNT) SQS sends the
    // message to the DLQ (alarmed below). The worker marks FAILED on the
    // last receive or DLQ so Dynamo is never stuck on PROCESSING
    // (WARDROBE-59). No EventBridge.
    //
    // WARDROBE-61: AWS rejects EventSourceMappings when queue visibility
    // is less than the function timeout. Derive visibility from the worker
    // timeout so the main queues and the item-processing DLQ cannot drift.
    const processingLambdaTimeout = cdk.Duration.seconds(60);
    const processingVisibilityTimeout = cdk.Duration.seconds(
      processingLambdaTimeout.toSeconds() * 2,
    );

    const processingDlq = new sqs.Queue(this, 'ItemProcessingDlq', {
      queueName: `wardrobe-item-processing-dlq-${stage}`,
      visibilityTimeout: processingVisibilityTimeout,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy,
    });

    const processingQueue = new sqs.Queue(this, 'ItemProcessingQueue', {
      queueName: `wardrobe-item-processing-${stage}`,
      visibilityTimeout: processingVisibilityTimeout,
      retentionPeriod: cdk.Duration.days(4),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy,
      deadLetterQueue: {
        queue: processingDlq,
        maxReceiveCount: ITEM_PROCESSING_MAX_RECEIVE_COUNT,
      },
    });

    // WARDROBE-47 try-on queue. Same Phase-2 pattern (enqueue → worker →
    // DLQ after 3 receives). Dedicated so PROCESS_WARDROBE_ITEM poison
    // handling and item-processing alarms stay isolated.
    const tryOnDlq = new sqs.Queue(this, 'OutfitRenderDlq', {
      queueName: `wardrobe-outfit-render-dlq-${stage}`,
      // Not an EventSource today; keep the same visibility as OutfitRenderFn
      // so a later DLQ consumer cannot recreate the WARDROBE-61 deploy fail.
      visibilityTimeout: processingVisibilityTimeout,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy,
    });

    const tryOnQueue = new sqs.Queue(this, 'OutfitRenderQueue', {
      queueName: `wardrobe-outfit-render-${stage}`,
      visibilityTimeout: processingVisibilityTimeout,
      retentionPeriod: cdk.Duration.days(4),
      receiveMessageWaitTime: cdk.Duration.seconds(20),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
      removalPolicy,
      deadLetterQueue: {
        queue: tryOnDlq,
        maxReceiveCount: 3,
      },
    });

    const firebaseSecretName = `wardrobe/${stage}/firebase-project-id`;
    const firebaseProjectIdSecret = new secretsmanager.Secret(this, 'FirebaseProjectIdSecret', {
      secretName: firebaseSecretName,
      description:
        'Firebase project ID used to validate ID tokens. Replace the generated value with your Firebase project ID.',
      removalPolicy,
    });
    // Optional FCM HTTP v1 (WARDROBE-114). Inbox events work without this.
    // Replace the generated placeholder with a Firebase service-account JSON.
    // Never commit the real key.
    const firebaseFcmSecret = new secretsmanager.Secret(this, 'FirebaseFcmSecret', {
      secretName: `wardrobe/${stage}/firebase-fcm`,
      description:
        'Optional Firebase service-account JSON for FCM HTTP v1 job-done push. Store { "project_id", "client_email", "private_key" }. Leave the placeholder to disable push. Never commit the real key.',
      removalPolicy,
    });
    // Firebase Admin SDK (WARDROBE-154). MeFn deletes the Auth user on DELETE /me.
    // Replace the generated placeholder with a Firebase service-account JSON.
    // Never commit the real key.
    const firebaseAdminSecret = new secretsmanager.Secret(this, 'FirebaseAdminSecret', {
      secretName: `wardrobe/${stage}/firebase-admin`,
      description:
        'Firebase Admin SDK service-account JSON for server-side Auth user deletion (WARDROBE-154). Store the standard Google JSON { "type", "project_id", "private_key", "client_email", ... }. Never commit the real key.',
      removalPolicy,
    });
    const backgroundRemovalSecret = new secretsmanager.Secret(
      this,
      'BackgroundRemovalSecret',
      {
        secretName: `wardrobe/${stage}/gemini-background-removal`,
        description:
          'Gemini background-removal credentials. Replace the generated value with a Gemini API key, or JSON { "apiKey", "model", "endpoint" }. Never commit the real key.',
        removalPolicy,
      },
    );
    const geminiModel =
      (this.node.tryGetContext('geminiModel') as string | undefined) ??
      process.env.GEMINI_MODEL ??
      '';
    const geminiEndpoint =
      (this.node.tryGetContext('geminiEndpoint') as string | undefined) ??
      process.env.GEMINI_ENDPOINT ??
      '';
    const geminiColourModel =
      (this.node.tryGetContext('geminiColourModel') as string | undefined) ??
      process.env.GEMINI_COLOUR_MODEL ??
      '';
    const geminiColourEndpoint =
      (this.node.tryGetContext('geminiColourEndpoint') as string | undefined) ??
      process.env.GEMINI_COLOUR_ENDPOINT ??
      '';
    const colourDetectorStrategy =
      (
        (this.node.tryGetContext('colourDetectorStrategy') as string | undefined) ??
        process.env.COLOUR_DETECTOR_STRATEGY ??
        'gemini'
      ).trim() || 'gemini';
    // WARDROBE-62: Gemini bg-removal is opt-in. Default false so add-item is
    // not blocked when Gemini returns no image. Set true to turn it back on.
    const backgroundRemovalEnabled = resolveBackgroundRemovalEnabled(this);

    const geminiClassifierModel =
      (this.node.tryGetContext('geminiClassifierModel') as string | undefined) ??
      process.env.GEMINI_CLASSIFIER_MODEL ??
      '';
    const geminiClassifierEndpoint =
      (this.node.tryGetContext('geminiClassifierEndpoint') as
        | string
        | undefined) ??
      process.env.GEMINI_CLASSIFIER_ENDPOINT ??
      '';

    // Placeholder only — replace the generated value with a Gemini API
    // key (plain string or JSON { apiKey, model, endpoint }). Never commit AI keys.
    const aiClassifierSecret = new secretsmanager.Secret(this, 'AiClassifierSecret', {
      secretName: `wardrobe/${stage}/gemini-classifier`,
      description:
        'Gemini garment-classification credentials. Replace the generated value with a Gemini API key, or JSON { "apiKey", "model", "endpoint" }. Never commit the real key.',
      removalPolicy,
    });
    // Placeholder only — replace the generated value with a Gemini API
    // key (or JSON { apiKey, model, endpoint }). Never commit AI keys.
    const aiColourDetectorSecret = new secretsmanager.Secret(
      this,
      'AiColourDetectorSecret',
      {
        secretName: `wardrobe/${stage}/gemini-colour`,
        description:
          'Gemini colour-detection credentials. Replace the generated value with a Gemini API key, or JSON { "apiKey", "model", "endpoint" }. Never commit the real key.',
        removalPolicy,
      },
    );
    // OpenAI credentials for outfit recommendations (WARDROBE-28).
    // Replace the generated placeholder after deploy. Never commit AI keys.
    const recommenderStrategy = resolveRecommenderStrategy(this);
    const aiRecommenderSecret = new secretsmanager.Secret(this, 'AiRecommenderSecret', {
      secretName: `wardrobe/${stage}/ai-recommender`,
      description:
        'OpenAI outfit-recommender credentials. Store a raw API key, or JSON { "apiKey", "model?", "endpoint?" }. Used when RECOMMENDER_STRATEGY=openai. Never commit AI keys.',
      removalPolicy,
    });
    // WARDROBE-96 shopping-link keywords (OpenAI vision). Placeholder only.
    const openaiShoppingSecret = new secretsmanager.Secret(
      this,
      'OpenAiShoppingSecret',
      {
        secretName: `wardrobe/${stage}/openai-shopping`,
        description:
          'OpenAI shopping-keyword credentials. Store a raw API key, or JSON { "apiKey", "model?", "endpoint?" }. Never commit AI keys.',
        removalPolicy,
      },
    );
    // WARDROBE-96 Bright Data SERP. Placeholder only — JSON after deploy.
    const brightDataSecret = new secretsmanager.Secret(this, 'BrightDataSecret', {
      secretName: `wardrobe/${stage}/bright-data`,
      description:
        'Bright Data SERP credentials. Store JSON { "apiToken", "zone", "endpoint?", "customer?", "country?", "language?" }. zone must be a SERP API zone (e.g. serp_api1), not Web Unlocker. Never commit the real token.',
      removalPolicy,
    });
    // Placeholder only — replace after deploy. Never commit the Gemini key.
    const tryOnSecret = new secretsmanager.Secret(this, 'GeminiTryOnSecret', {
      secretName: tryOnSecretName(stage),
      description:
        'Gemini virtual try-on / outfit-render credentials. Replace the generated value with a Gemini API key, or JSON { "apiKey", "model", "endpoint" }. Never commit the real key.',
      removalPolicy,
    });
    const geminiTryOnModel =
      (this.node.tryGetContext('geminiTryOnModel') as string | undefined) ??
      process.env.GEMINI_TRY_ON_MODEL ??
      '';
    const geminiTryOnEndpoint =
      (this.node.tryGetContext('geminiTryOnEndpoint') as string | undefined) ??
      process.env.GEMINI_TRY_ON_ENDPOINT ??
      '';
    const commonLambdaProps: Partial<NodejsFunctionProps> = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      bundling: {
        minify: true,
        sourceMap: true,
        target: 'node22',
      },
      environment: {
        STAGE: stage,
        TABLE_NAME: table.tableName,
        MEDIA_BUCKET_NAME: mediaBucket.bucketName,
        POWERTOOLS_SERVICE_NAME: 'wardrobe-backend',
      },
    };

    const authorizerFn = this.lambda('AuthorizerFn', 'authorizer', {
      ...commonLambdaProps,
      environment: {
        ...commonLambdaProps.environment,
        FIREBASE_PROJECT_ID_SECRET_ARN: firebaseProjectIdSecret.secretArn,
      },
    });
    firebaseProjectIdSecret.grantRead(authorizerFn);

    const healthFn = this.lambda('HealthFn', 'health', commonLambdaProps);
    const meFn = this.lambda('MeFn', 'me', {
      ...commonLambdaProps,
      // Wipe can list/delete many Dynamo rows and S3 objects under users/{uid}/.
      // firebase-admin is copied into the bundle (esbuild cannot tree-shake it).
      timeout: cdk.Duration.seconds(29),
      memorySize: 512,
      bundling: {
        ...commonLambdaProps.bundling,
        nodeModules: ['firebase-admin'],
      },
      environment: {
        ...commonLambdaProps.environment,
        FIREBASE_ADMIN_SECRET_ARN: firebaseAdminSecret.secretArn,
      },
    });
    // WARDROBE-189 / WARDROBE-191 / WARDROBE-198 / WARDROBE-207: Stripe
    // customer + Checkout + Billing Portal + public GET /billing/plans.
    // Active-mode secret is granted via grantStripeSecretRead only
    // (below). Return URLs use cdk.json context billingWebOrigin. If
    // unset, BillingFn omits the env var and the runtime uses the
    // TEMPORARY WARDROBE-198 fallback. Request Origin is used only
    // when it exactly matches supportContactAllowedOrigins (https,
    // scheme+host+port). Optional portal configuration lets operators
    // allow Basic ↔ Premium switches in the Stripe Customer Portal.
    const billingWebOrigin = readOptionalContextOrEnv(
      this,
      'billingWebOrigin',
      process.env.BILLING_WEB_ORIGIN,
    );
    const supportContactAllowedOrigins = readOptionalContextOrEnv(
      this,
      'supportContactAllowedOrigins',
      process.env.SUPPORT_CONTACT_ALLOWED_ORIGINS,
    );
    const stripePortalConfigurationId = readOptionalContextOrEnv(
      this,
      'stripePortalConfigurationId',
      process.env.STRIPE_PORTAL_CONFIGURATION_ID,
    );
    const billingFn = this.lambda('BillingFn', 'billing', {
      ...commonLambdaProps,
      timeout: cdk.Duration.seconds(15),
      environment: {
        ...commonLambdaProps.environment,
        ...(billingWebOrigin
          ? { BILLING_WEB_ORIGIN: billingWebOrigin.replace(/\/+$/, '') }
          : {}),
        ...(supportContactAllowedOrigins
          ? { SUPPORT_CONTACT_ALLOWED_ORIGINS: supportContactAllowedOrigins }
          : {}),
        ...(stripePortalConfigurationId
          ? { STRIPE_PORTAL_CONFIGURATION_ID: stripePortalConfigurationId }
          : {}),
      },
    });
    // WARDROBE-190: public Stripe webhook. No Firebase authorizer.
    // Signature is verified against the raw body (base64-decoded when
    // API Gateway sets isBase64Encoded). Active-mode secret is granted
    // via grantStripeSecretRead only (below).
    const stripeWebhookFn = this.lambda('StripeWebhookFn', 'stripe-webhook', {
      ...commonLambdaProps,
      timeout: cdk.Duration.seconds(CONVERSION_WEBHOOK_LAMBDA_TIMEOUT_SECONDS),
      environment: {
        ...commonLambdaProps.environment,
        ...(billingWebOrigin
          ? { BILLING_WEB_ORIGIN: billingWebOrigin.replace(/\/+$/, '') }
          : {}),
      },
    });
    // WARDROBE-114 job-done inbox + FCM device registration. Workers write
    // events; this Lambda only lists / acks / registers tokens.
    const eventsFn = this.lambda('EventsFn', 'events', commonLambdaProps);
    const wardrobesFn = this.lambda('WardrobesFn', 'wardrobes', commonLambdaProps);
    const itemsFn = this.lambda('ItemsFn', 'items', {
      ...commonLambdaProps,
      environment: {
        ...commonLambdaProps.environment,
        PROCESSING_QUEUE_URL: processingQueue.queueUrl,
        TRY_ON_QUEUE_URL: tryOnQueue.queueUrl,
        // Same flag as ProcessingFn so PATCH imageKey can skip the queue
        // when background removal is off (WARDROBE-153).
        BACKGROUND_REMOVAL_ENABLED: backgroundRemovalEnabled ? 'true' : 'false',
      },
    });
    const outfitsFn = this.lambda('OutfitsFn', 'outfits', {
      ...commonLambdaProps,
      environment: {
        ...commonLambdaProps.environment,
        TRY_ON_QUEUE_URL: tryOnQueue.queueUrl,
      },
    });
    const recommendationsFn = this.lambda('RecommendationsFn', 'recommendations', {
      ...commonLambdaProps,
      // OpenAI chat + rule-based fallback needs headroom beyond the 10s default.
      timeout: cdk.Duration.seconds(15),
      environment: {
        ...commonLambdaProps.environment,
        RECOMMENDER_STRATEGY: recommenderStrategy,
        AI_RECOMMENDER_SECRET_ARN: aiRecommenderSecret.secretArn,
      },
    });
    // WARDROBE-310 preferred-store list. Plain SSM String (not a secret).
    new ssm.StringParameter(this, 'ShoppingPreferredStoresParam', {
      parameterName: shoppingPreferredStoresParamName(stage),
      description:
        'Preferred shopping store domains for Shop the look ranking (WARDROBE-310). Comma-separated registrable domains. Not a secret.',
      stringValue: preferredStoresStringValue(DEFAULT_PREFERRED_STORE_DOMAINS),
      tier: ssm.ParameterTier.STANDARD,
    });

    // WARDROBE-96 related shopping links. Must stay above the 26s request
    // deadline so stacked Lens + OpenAI + SERP cannot kill the Lambda.
    const shoppingLinksFn = this.lambda('ShoppingLinksFn', 'shopping-links', {
      ...commonLambdaProps,
      timeout: cdk.Duration.seconds(SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS),
      memorySize: 512,
      environment: {
        ...commonLambdaProps.environment,
        OPENAI_SHOPPING_SECRET_ARN: openaiShoppingSecret.secretArn,
        BRIGHT_DATA_SECRET_ARN: brightDataSecret.secretArn,
        SHOPPING_LINKS_CACHE_TTL_SECONDS: '86400',
        [SHOPPING_PREFERRED_STORES_PARAM_ENV]:
          shoppingPreferredStoresParamName(stage),
      },
    });
    const uploadsFn = this.lambda('UploadsFn', 'uploads', commonLambdaProps);
    // WARDROBE-244 per-user wish list. Acquire reuses the clothing-item
    // create path (item cap + Premium enqueue), so this Lambda needs the
    // processing queue URL. Wishes are not entitlement-gated.
    const wishlistFn = this.lambda('WishlistFn', 'wishlist', {
      ...commonLambdaProps,
      environment: {
        ...commonLambdaProps.environment,
        PROCESSING_QUEUE_URL: processingQueue.queueUrl,
        TRY_ON_QUEUE_URL: tryOnQueue.queueUrl,
      },
    });
    // WARDROBE-43 CRUD + WARDROBE-44 PERSONAL reference-image presign/attach
    // + WARDROBE-73 short-lived GET URLs on list/get
    // + WARDROBE-80 / WARDROBE-82 optional body/context fields (PATCH PERSONAL).
    // Try-on secret is granted to OutfitRenderFn only — not this Lambda.
    // PROCESS_AI_PROFILE is not enqueued here.
    const aiProfilesFn = this.lambda('AiProfilesFn', 'ai-profiles', commonLambdaProps);
    // WARDROBE-126 share tokens + public preview. Create/revoke are owner-auth;
    // GET /public/shares/{token} is wired without the Firebase authorizer.
    const sharesFn = this.lambda('SharesFn', 'shares', commonLambdaProps);

    // WARDROBE-45: deploy-time seed of READY GENERIC_MODEL catalog rows.
    // Delete is a no-op so retained tables keep the picker IDs. Re-run the
    // CLI (`npm run seed:generic-models`) after changing images only.
    const genericModelSeedLogGroup = new logs.LogGroup(this, 'GenericModelSeedFnLogs', {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
    const genericModelSeedFn = new NodejsFunction(this, 'GenericModelSeedFn', {
      ...commonLambdaProps,
      timeout: cdk.Duration.seconds(30),
      entry: path.join(__dirname, '../src/functions/ai-profiles/seed-handler.ts'),
      handler: 'handler',
      logGroup: genericModelSeedLogGroup,
    });
    table.grantReadWriteData(genericModelSeedFn);

    const genericModelSeedProvider = new cr.Provider(this, 'GenericModelSeedProvider', {
      onEventHandler: genericModelSeedFn,
      logRetention: logs.RetentionDays.ONE_WEEK,
    });

    new cdk.CustomResource(this, 'GenericModelCatalogSeed', {
      serviceToken: genericModelSeedProvider.serviceToken,
      properties: {
        CatalogVersion: GENERIC_MODEL_CATALOG_VERSION,
        TableName: table.tableName,
      },
    });

    const processingFn = this.lambda('ProcessingFn', 'processing', {
      ...commonLambdaProps,
      timeout: processingLambdaTimeout,
      memorySize: 512,
      environment: {
        ...commonLambdaProps.environment,
        PROCESSING_QUEUE_URL: processingQueue.queueUrl,
        PROCESSING_DLQ_ARN: processingDlq.queueArn,
        BACKGROUND_REMOVAL_SECRET_ARN: backgroundRemovalSecret.secretArn,
        BACKGROUND_REMOVAL_ENABLED: backgroundRemovalEnabled ? 'true' : 'false',
        AI_CLASSIFIER_SECRET_ARN: aiClassifierSecret.secretArn,
        AI_COLOUR_DETECTOR_SECRET_ARN: aiColourDetectorSecret.secretArn,
        COLOUR_DETECTOR_STRATEGY: colourDetectorStrategy,
        ...(geminiModel ? { GEMINI_MODEL: geminiModel } : {}),
        ...(geminiEndpoint ? { GEMINI_ENDPOINT: geminiEndpoint } : {}),
        ...(geminiClassifierModel
          ? { GEMINI_CLASSIFIER_MODEL: geminiClassifierModel }
          : {}),
        ...(geminiClassifierEndpoint
          ? { GEMINI_CLASSIFIER_ENDPOINT: geminiClassifierEndpoint }
          : {}),
        ...(geminiColourModel ? { GEMINI_COLOUR_MODEL: geminiColourModel } : {}),
        ...(geminiColourEndpoint
          ? { GEMINI_COLOUR_ENDPOINT: geminiColourEndpoint }
          : {}),
        FIREBASE_FCM_SECRET_ARN: firebaseFcmSecret.secretArn,
      },
    });
    aiClassifierSecret.grantRead(processingFn);
    aiColourDetectorSecret.grantRead(processingFn);

    const outfitRenderFn = this.lambda('OutfitRenderFn', 'outfit-render', {
      ...commonLambdaProps,
      timeout: processingLambdaTimeout,
      memorySize: 512,
      environment: {
        ...commonLambdaProps.environment,
        TRY_ON_QUEUE_URL: tryOnQueue.queueUrl,
        GEMINI_TRY_ON_SECRET_ARN: tryOnSecret.secretArn,
        ...(geminiTryOnModel ? { GEMINI_TRY_ON_MODEL: geminiTryOnModel } : {}),
        ...(geminiTryOnEndpoint
          ? { GEMINI_TRY_ON_ENDPOINT: geminiTryOnEndpoint }
          : {}),
        FIREBASE_FCM_SECRET_ARN: firebaseFcmSecret.secretArn,
      },
    });

    table.grantReadWriteData(meFn);
    firebaseAdminSecret.grantRead(meFn);
    table.grantReadWriteData(billingFn);
    table.grantReadWriteData(stripeWebhookFn);
    table.grantReadWriteData(eventsFn);
    table.grantReadWriteData(wardrobesFn);
    table.grantReadWriteData(itemsFn);
    table.grantReadWriteData(outfitsFn);
    table.grantReadWriteData(aiProfilesFn);
    table.grantReadWriteData(sharesFn);
    table.grantReadWriteData(wishlistFn);
    // Recommendations are derived and never persisted — read wardrobe + items only.
    table.grantReadData(recommendationsFn);
    aiRecommenderSecret.grantRead(recommendationsFn);
    // Shopping links read wardrobe/items/wishes and write a 24h cache row.
    table.grant(shoppingLinksFn, 'dynamodb:GetItem', 'dynamodb:Query', 'dynamodb:PutItem');
    openaiShoppingSecret.grantRead(shoppingLinksFn);
    brightDataSecret.grantRead(shoppingLinksFn);
    shoppingLinksFn.addToRolePolicy(
      new iam.PolicyStatement({
        sid: 'ShoppingPreferredStoresRead',
        actions: ['ssm:GetParameter'],
        resources: [
          this.formatArn({
            service: 'ssm',
            resource: 'parameter',
            resourceName: shoppingPreferredStoresParamName(stage).replace(
              /^\//,
              '',
            ),
          }),
        ],
      }),
    );
    mediaBucket.grantRead(shoppingLinksFn);
    // Worker reads the item, updates processingStatus / AI metadata, and
    // writes an idempotent job-done event (WARDROBE-114). Query + Delete
    // cover FCM device lookup and stale-token cleanup.
    table.grant(
      processingFn,
      'dynamodb:GetItem',
      'dynamodb:UpdateItem',
      'dynamodb:PutItem',
      'dynamodb:Query',
      'dynamodb:DeleteItem',
    );
    firebaseFcmSecret.grantRead(processingFn);
    mediaBucket.grantPut(uploadsFn);
    // Wish-list presign PUT/GET, CopyObject on acquire, DeleteObject on
    // DELETE /wishlist/{wishId} and after a successful acquire.
    mediaBucket.grantPut(wishlistFn);
    mediaBucket.grantRead(wishlistFn);
    mediaBucket.grantDelete(wishlistFn);
    processingQueue.grantSendMessages(wishlistFn);
    tryOnQueue.grantSendMessages(wishlistFn);
    // PERSONAL Virtual Profile reference-image presign PUT (WARDROBE-44),
    // short-lived GET for frontImageUrl / referenceImageUrls (WARDROBE-73),
    // and best-effort DeleteObject for set-main replace / delete-one /
    // DELETE profile prefix cleanup (WARDROBE-157).
    mediaBucket.grantPut(aiProfilesFn);
    mediaBucket.grantRead(aiProfilesFn);
    mediaBucket.grantDelete(aiProfilesFn);
    // Account wipe lists and deletes objects under users/{uid}/ only.
    mediaBucket.grantRead(meFn);
    mediaBucket.grantDelete(meFn);
    // Read original images and write processed.png. No delete — keep originals.
    mediaBucket.grantRead(processingFn);
    mediaBucket.grantPut(processingFn);
    backgroundRemovalSecret.grantRead(processingFn);
    // Presigned GET for ClothingItem.originalImageUrl / processedImageUrl
    // (WARDROBE-54). Same helper and TTL as outfit render.imageUrl.
    // DeleteObject for DELETE .../items/{itemId}/renders (WARDROBE-149),
    // best-effort cleanup of the previous original / processed photo after
    // PATCH imageKey (WARDROBE-153), HeadObject + DeleteObject for
    // PUT .../items/{itemId}/images (WARDROBE-306), and photo cleanup on
    // DELETE item. grantRead covers GetObject/HeadObject.
    mediaBucket.grantRead(itemsFn);
    mediaBucket.grantDelete(itemsFn);
    processingQueue.grantSendMessages(itemsFn);
    processingQueue.grantConsumeMessages(processingFn);
    // Try-on: outfits enqueue RENDER_OUTFIT; items enqueue RENDER_ITEM
    // (WARDROBE-150); wishlist enqueue RENDER_WISH (WARDROBE-253).
    // Worker consumes all three + reads Gemini secret.
    tryOnQueue.grantSendMessages(itemsFn);
    tryOnQueue.grantSendMessages(outfitsFn);
    tryOnQueue.grantConsumeMessages(outfitRenderFn);
    tryOnSecret.grantRead(outfitRenderFn);
    // Worker reloads outfit, items, and READY profiles (PERSONAL + GSI1 GENERIC_MODEL).
    // Put/Query/Delete are the WARDROBE-114 job-done event + FCM token path.
    table.grantReadData(outfitRenderFn);
    table.grant(
      outfitRenderFn,
      'dynamodb:UpdateItem',
      'dynamodb:PutItem',
      'dynamodb:Query',
      'dynamodb:DeleteItem',
    );
    firebaseFcmSecret.grantRead(outfitRenderFn);
    mediaBucket.grantRead(outfitRenderFn);
    mediaBucket.grantPut(outfitRenderFn);
    // Presigned GET for render.imageUrl on GET outfit / GET render.
    // DeleteObject for DELETE .../renders (WARDROBE-149) — one try-on photo.
    mediaBucket.grantRead(outfitsFn);
    mediaBucket.grantDelete(outfitsFn);
    // Public share preview imageUrl (WARDROBE-126). Same short-lived GetObject
    // helper as item / render URLs. Bucket stays private — no public ACL.
    mediaBucket.grantRead(sharesFn);

    processingFn.addEventSource(
      new SqsEventSource(processingQueue, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );
    // WARDROBE-59: timeouts / crashes can land on the DLQ without a
    // last-receive FAILED write. Same worker marks Dynamo FAILED and acks.
    processingFn.addEventSource(
      new SqsEventSource(processingDlq, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );
    outfitRenderFn.addEventSource(
      new SqsEventSource(tryOnQueue, {
        batchSize: 1,
        reportBatchItemFailures: true,
      }),
    );

    new cloudwatch.Alarm(this, 'ProcessingDlqAlarm', {
      alarmName: `wardrobe-item-processing-dlq-${stage}`,
      alarmDescription: 'Processing dead-letter queue contains messages',
      metric: processingDlq.metricApproximateNumberOfMessagesVisible({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cloudwatch.Alarm(this, 'ProcessingQueueDepthAlarm', {
      alarmName: `wardrobe-item-processing-depth-${stage}`,
      alarmDescription: 'Processing queue approximate depth is high',
      metric: processingQueue.metricApproximateNumberOfMessagesVisible({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 25,
      evaluationPeriods: 5,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cloudwatch.Alarm(this, 'ProcessingQueueOldestMessageAlarm', {
      alarmName: `wardrobe-item-processing-oldest-${stage}`,
      alarmDescription: 'Oldest message in the processing queue exceeds age threshold',
      metric: processingQueue.metricApproximateAgeOfOldestMessage({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 300,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cloudwatch.Alarm(this, 'OutfitRenderDlqAlarm', {
      alarmName: `wardrobe-outfit-render-dlq-${stage}`,
      alarmDescription: 'Outfit render dead-letter queue contains messages',
      metric: tryOnDlq.metricApproximateNumberOfMessagesVisible({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 1,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cloudwatch.Alarm(this, 'OutfitRenderQueueDepthAlarm', {
      alarmName: `wardrobe-outfit-render-depth-${stage}`,
      alarmDescription: 'Outfit render queue approximate depth is high',
      metric: tryOnQueue.metricApproximateNumberOfMessagesVisible({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 25,
      evaluationPeriods: 5,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    new cloudwatch.Alarm(this, 'OutfitRenderQueueOldestMessageAlarm', {
      alarmName: `wardrobe-outfit-render-oldest-${stage}`,
      alarmDescription: 'Oldest message in the outfit render queue exceeds age threshold',
      metric: tryOnQueue.metricApproximateAgeOfOldestMessage({
        period: cdk.Duration.minutes(1),
      }),
      threshold: 300,
      evaluationPeriods: 1,
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    const firebaseAuthorizer = new HttpLambdaAuthorizer(
      'FirebaseAuthorizer',
      authorizerFn,
      {
        authorizerName: `firebase-${stage}`,
        responseTypes: [HttpLambdaResponseType.SIMPLE],
        identitySource: ['$request.header.Authorization'],
        resultsCacheTtl: cdk.Duration.minutes(5),
      },
    );

    const apiAccessLogs = new logs.LogGroup(this, 'ApiAccessLogs', {
      logGroupName: `/wardrobe/${stage}/http-api`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy,
    });
    apiAccessLogs.grantWrite(new iam.ServicePrincipal('apigateway.amazonaws.com'));

    const httpApi = new apigwv2.HttpApi(this, 'WardrobeApi', {
      apiName: `wardrobe-api-${stage}`,
      description: 'Digital Wardrobe HTTP API',
      // Keep API-level allowOrigins ['*'] so GET /public/shares/{token} and
      // mobile clients keep working. API Gateway overrides Lambda CORS
      // headers when corsPreflight is set. WARDROBE-143 origin allowlist is
      // enforced in the Support Lambda on the anonymous contact path only.
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [
          apigwv2.CorsHttpMethod.GET,
          apigwv2.CorsHttpMethod.POST,
          apigwv2.CorsHttpMethod.PUT,
          apigwv2.CorsHttpMethod.PATCH,
          apigwv2.CorsHttpMethod.DELETE,
          apigwv2.CorsHttpMethod.OPTIONS,
        ],
        allowHeaders: ['Authorization', 'Content-Type'],
        exposeHeaders: ['Retry-After'],
        maxAge: cdk.Duration.days(1),
      },
    });

    const cfnDefaultStage = httpApi.defaultStage?.node.defaultChild as
      | apigwv2.CfnStage
      | undefined;
    if (cfnDefaultStage) {
      cfnDefaultStage.accessLogSettings = {
        destinationArn: apiAccessLogs.logGroupArn,
        format: JSON.stringify({
          requestId: '$context.requestId',
          ip: '$context.identity.sourceIp',
          requestTime: '$context.requestTime',
          httpMethod: '$context.httpMethod',
          routeKey: '$context.routeKey',
          status: '$context.status',
          protocol: '$context.protocol',
          responseLength: '$context.responseLength',
        }),
      };
    }

    const healthIntegration = new HttpLambdaIntegration('HealthIntegration', healthFn);
    const meIntegration = new HttpLambdaIntegration('MeIntegration', meFn);
    const billingIntegration = new HttpLambdaIntegration(
      'BillingIntegration',
      billingFn,
    );
    const stripeWebhookIntegration = new HttpLambdaIntegration(
      'StripeWebhookIntegration',
      stripeWebhookFn,
    );
    const eventsIntegration = new HttpLambdaIntegration('EventsIntegration', eventsFn);
    const wardrobesIntegration = new HttpLambdaIntegration('WardrobesIntegration', wardrobesFn);
    const itemsIntegration = new HttpLambdaIntegration('ItemsIntegration', itemsFn);
    const outfitsIntegration = new HttpLambdaIntegration('OutfitsIntegration', outfitsFn);
    const recommendationsIntegration = new HttpLambdaIntegration(
      'RecommendationsIntegration',
      recommendationsFn,
    );
    const shoppingLinksIntegration = new HttpLambdaIntegration(
      'ShoppingLinksIntegration',
      shoppingLinksFn,
    );
    const uploadsIntegration = new HttpLambdaIntegration('UploadsIntegration', uploadsFn);
    const wishlistIntegration = new HttpLambdaIntegration(
      'WishlistIntegration',
      wishlistFn,
    );
    const aiProfilesIntegration = new HttpLambdaIntegration(
      'AiProfilesIntegration',
      aiProfilesFn,
    );
    const sharesIntegration = new HttpLambdaIntegration(
      'SharesIntegration',
      sharesFn,
    );

    httpApi.addRoutes({
      path: '/health',
      methods: [apigwv2.HttpMethod.GET],
      integration: healthIntegration,
    });

    httpApi.addRoutes({
      path: '/me/content',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: meIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/me',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: meIntegration,
      authorizer: firebaseAuthorizer,
    });

    // Public Pricing catalog — no Firebase authorizer (WARDROBE-207).
    // Route-level throttle is bound on the default stage below so the
    // stage update DependsOn this CfnRoute (WARDROBE-214).
    const billingPlansRoutes = httpApi.addRoutes({
      path: '/billing/plans',
      methods: [apigwv2.HttpMethod.GET],
      integration: billingIntegration,
    });

    httpApi.addRoutes({
      path: '/billing/checkout-session',
      methods: [apigwv2.HttpMethod.POST],
      integration: billingIntegration,
      authorizer: firebaseAuthorizer,
    });

    // Public Stripe webhook — no Firebase authorizer (WARDROBE-190).
    // HTTP API Lambda proxy (payload 2.0) forwards the raw body; the
    // handler base64-decodes when isBase64Encoded before HMAC verify.
    httpApi.addRoutes({
      path: '/billing/stripe-webhook',
      methods: [apigwv2.HttpMethod.POST],
      integration: stripeWebhookIntegration,
    });

    httpApi.addRoutes({
      path: '/billing/portal-session',
      methods: [apigwv2.HttpMethod.POST],
      integration: billingIntegration,
      authorizer: firebaseAuthorizer,
    });

    if (cfnDefaultStage) {
      applyHttpApiStageRouteSettings(cfnDefaultStage, [
        {
          routes: billingPlansRoutes,
          throttlingRateLimit: BILLING_PLANS_THROTTLE_RATE_LIMIT,
          throttlingBurstLimit: BILLING_PLANS_THROTTLE_BURST_LIMIT,
        },
      ]);
    }

    httpApi.addRoutes({
      path: '/me/events',
      methods: [apigwv2.HttpMethod.GET],
      integration: eventsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/me/events/ack',
      methods: [apigwv2.HttpMethod.POST],
      integration: eventsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/me/events/{eventId}/ack',
      methods: [apigwv2.HttpMethod.POST],
      integration: eventsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/me/devices',
      methods: [apigwv2.HttpMethod.PUT],
      integration: eventsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/me/devices/{deviceId}',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: eventsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: wardrobesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: wardrobesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/reprocess',
      methods: [apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/images',
      methods: [apigwv2.HttpMethod.PUT],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/renders',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/render',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/move',
      methods: [apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/copy',
      methods: [apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    // WARDROBE-173: web `/app/items/:id` has no wardrobeId. Same ClothingItem
    // DTO as the nested GET — Flutter fields are unchanged.
    httpApi.addRoutes({
      path: '/items/{itemId}',
      methods: [apigwv2.HttpMethod.GET],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    // WARDROBE-253: unified Virtual Try On generate. Exactly one of
    // itemId or wishId. Nested item POST /render is unchanged.
    httpApi.addRoutes({
      path: '/try-on',
      methods: [apigwv2.HttpMethod.POST],
      integration: itemsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/share',
      methods: [apigwv2.HttpMethod.POST],
      integration: sharesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    // WARDROBE-173: web `/app/outfits` lists across the caller's wardrobes.
    // Same `{ outfits }` wrapper and Outfit DTO as the nested list.
    httpApi.addRoutes({
      path: '/outfits',
      methods: [apigwv2.HttpMethod.GET],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}/render',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}/renders',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/worn-on',
      methods: [apigwv2.HttpMethod.GET],
      integration: outfitsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/outfits/{outfitId}/share',
      methods: [apigwv2.HttpMethod.POST],
      integration: sharesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/shares/{token}',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: sharesIntegration,
      authorizer: firebaseAuthorizer,
    });

    // Public preview — no Firebase authorizer (WARDROBE-126). Token is the
    // capability. Same pattern as GET /health.
    httpApi.addRoutes({
      path: '/public/shares/{token}',
      methods: [apigwv2.HttpMethod.GET],
      integration: sharesIntegration,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/recommendations',
      methods: [apigwv2.HttpMethod.GET],
      integration: recommendationsIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wardrobes/{wardrobeId}/items/{itemId}/shopping-links',
      methods: [apigwv2.HttpMethod.GET],
      integration: shoppingLinksIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/shopping-links',
      methods: [apigwv2.HttpMethod.GET],
      integration: shoppingLinksIntegration,
      authorizer: firebaseAuthorizer,
    });

    // WARDROBE-302 wish-scoped shopping links. Same ShoppingLinksFn
    // (OpenAI + Bright Data + 24h cache) as the item route.
    httpApi.addRoutes({
      path: '/wishlist/{wishId}/shopping-links',
      methods: [apigwv2.HttpMethod.GET],
      integration: shoppingLinksIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/uploads',
      methods: [apigwv2.HttpMethod.POST],
      integration: uploadsIntegration,
      authorizer: firebaseAuthorizer,
    });

    // WARDROBE-244 wish list. Available on every tier (Firebase auth only).
    httpApi.addRoutes({
      path: '/wishlist/uploads',
      methods: [apigwv2.HttpMethod.POST],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist/{wishId}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist/{wishId}/acquire',
      methods: [apigwv2.HttpMethod.POST],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist/{wishId}/images',
      methods: [apigwv2.HttpMethod.PUT],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist/{wishId}/renders',
      methods: [apigwv2.HttpMethod.DELETE],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/wishlist/{wishId}/render',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: wishlistIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles',
      methods: [apigwv2.HttpMethod.GET, apigwv2.HttpMethod.POST],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles/models',
      methods: [apigwv2.HttpMethod.GET],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles/{aiProfileId}',
      methods: [
        apigwv2.HttpMethod.GET,
        apigwv2.HttpMethod.PATCH,
        apigwv2.HttpMethod.DELETE,
      ],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles/{aiProfileId}/uploads',
      methods: [apigwv2.HttpMethod.POST],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles/{aiProfileId}/reference-images',
      methods: [apigwv2.HttpMethod.POST, apigwv2.HttpMethod.DELETE],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    httpApi.addRoutes({
      path: '/ai-profiles/{aiProfileId}/reference-images/main',
      methods: [apigwv2.HttpMethod.PATCH],
      integration: aiProfilesIntegration,
      authorizer: firebaseAuthorizer,
    });

    // Isolated WARDROBE-38 module — see lib/support-mail.ts.
    const supportMail = addSupportMail(this, {
      stage,
      httpApi,
      authorizer: firebaseAuthorizer,
      table,
      firebaseProjectIdSecret,
      commonLambdaProps,
      removalPolicy,
    });

    // Isolated WARDROBE-281 module — public feedback + screenshot upload.
    addSupportInbox(this, {
      stage,
      isDev,
      httpApi,
      authorizer: firebaseAuthorizer,
      mediaBucket,
      firebaseProjectIdSecret,
      resendSecret: supportMail.resendSecret,
      supportMailSecret: supportMail.supportMailSecret,
      commonLambdaProps,
      removalPolicy,
    });

    // Isolated WARDROBE-91 module — Superwall webhook → Dynamo entitlements.
    // MeFn also reads this secret on DELETE /me (WARDROBE-103 cancel).
    const entitlements = addEntitlements(this, {
      stage,
      httpApi,
      table,
      commonLambdaProps,
      removalPolicy,
    });
    entitlements.superwallSecret.grantRead(meFn);
    meFn.addEnvironment(
      'SUPERWALL_SECRET_ARN',
      entitlements.superwallSecret.secretArn,
    );

    // Isolated WARDROBE-187 Stripe secrets. Mode is CDK context stripeMode /
    // STRIPE_MODE (default test). Preview and dev cannot select live.
    // grantStripeSecretRead grants the **active** mode secret only.
    // MeFn (account delete / WARDROBE-192 cancel), BillingFn
    // (checkout 189 + portal 191 + public plans 207), StripeWebhookFn
    // (WARDROBE-190).
    const stripe = addStripeSecrets(this, { stage, removalPolicy });
    grantStripeSecretRead(meFn, stripe.activeSecret, {
      mode: stripe.mode,
      lookupKeys: stripe.lookupKeys,
    });
    grantStripeSecretRead(billingFn, stripe.activeSecret, {
      mode: stripe.mode,
      lookupKeys: stripe.lookupKeys,
    });
    grantStripeSecretRead(stripeWebhookFn, stripe.activeSecret, {
      mode: stripe.mode,
      lookupKeys: stripe.lookupKeys,
    });

    // WARDROBE-249: Meta CAPI + TikTok Events API. Placeholders until
    // operators replace the JSON. Granted only to the Stripe and Superwall
    // webhook Lambdas so conversion sends cannot fail checkout / GET /me.
    const conversion = addConversionEventSecrets(this, { stage, removalPolicy });
    grantConversionEventSecretRead(stripeWebhookFn, conversion);
    grantConversionEventSecretRead(entitlements.webhookFn, conversion);

    // WARDROBE-273: owner subscription emails, sent inline from the Stripe
    // and Superwall webhooks via the existing WARDROBE-38 Resend setup.
    addOwnerNotify(this, {
      stage,
      stripeWebhookFn,
      entitlementsWebhookFn: entitlements.webhookFn,
      resendSecret: supportMail.resendSecret,
      supportMailSecret: supportMail.supportMailSecret,
    });

    new cdk.CfnOutput(this, 'StripeWebhookUrl', {
      value: `${httpApi.apiEndpoint}/billing/stripe-webhook`,
      description:
        'Public Stripe webhook URL (no Firebase auth; Stripe-Signature verified against the raw body)',
    });

    new cdk.CfnOutput(this, 'ApiUrl', {
      value: httpApi.apiEndpoint,
      description: 'HTTP API base URL',
    });

    new cdk.CfnOutput(this, 'TableName', {
      value: table.tableName,
      description: 'DynamoDB table name',
    });

    new cdk.CfnOutput(this, 'MediaBucketName', {
      value: mediaBucket.bucketName,
      description: 'S3 media bucket name',
    });

    new cdk.CfnOutput(this, 'ProcessingQueueUrl', {
      value: processingQueue.queueUrl,
      description: 'Item processing queue URL',
    });

    new cdk.CfnOutput(this, 'OutfitRenderQueueUrl', {
      value: tryOnQueue.queueUrl,
      description: 'Outfit try-on / render queue URL',
    });

    new cdk.CfnOutput(this, 'GeminiTryOnSecretName', {
      value: tryOnSecret.secretName,
      description:
        'Secrets Manager secret for Gemini try-on credentials (API key, optional model/endpoint)',
    });

    new cdk.CfnOutput(this, 'FirebaseProjectIdSecretName', {
      value: firebaseProjectIdSecret.secretName,
      description: 'Secrets Manager secret that must contain the Firebase project ID',
    });

    new cdk.CfnOutput(this, 'FirebaseFcmSecretName', {
      value: firebaseFcmSecret.secretName,
      description:
        'Optional Secrets Manager secret for Firebase FCM service-account JSON (WARDROBE-114). Inbox works if left as the generated placeholder.',
    });

    new cdk.CfnOutput(this, 'FirebaseAdminSecretName', {
      value: firebaseAdminSecret.secretName,
      description:
        'Secrets Manager secret for Firebase Admin SDK service-account JSON (WARDROBE-154). DELETE /me reads this at runtime to delete the Auth user. Replace the generated placeholder after deploy.',
    });

    new cdk.CfnOutput(this, 'BackgroundRemovalSecretName', {
      value: backgroundRemovalSecret.secretName,
      description:
        'Secrets Manager secret for Gemini background-removal credentials (API key, optional model/endpoint)',
    });

    new cdk.CfnOutput(this, 'AiClassifierSecretName', {
      value: aiClassifierSecret.secretName,
      description:
        'Secrets Manager secret for Gemini garment-classification credentials (API key, optional model/endpoint)',
    });

    new cdk.CfnOutput(this, 'AiColourDetectorSecretName', {
      value: aiColourDetectorSecret.secretName,
      description:
        'Secrets Manager secret for Gemini colour-detection credentials (API key, optional model/endpoint)',
    });

    new cdk.CfnOutput(this, 'AiRecommenderSecretName', {
      value: aiRecommenderSecret.secretName,
      description:
        'Secrets Manager secret for OpenAI outfit-recommender credentials (placeholder until replaced)',
    });

    new cdk.CfnOutput(this, 'OpenAiShoppingSecretName', {
      value: openaiShoppingSecret.secretName,
      description:
        'Secrets Manager secret for OpenAI shopping-keyword credentials (placeholder until replaced)',
    });

    new cdk.CfnOutput(this, 'BrightDataSecretName', {
      value: brightDataSecret.secretName,
      description:
        'Secrets Manager secret for Bright Data SERP credentials (placeholder until replaced)',
    });

    new cdk.CfnOutput(this, 'ShoppingPreferredStoresParamName', {
      value: shoppingPreferredStoresParamName(stage),
      description:
        'SSM parameter for Shop the look preferred-store domains (WARDROBE-310). Not a secret.',
    });

    new cdk.CfnOutput(this, 'GenericModelCatalogIds', {
      value: genericModelIds().join(','),
      description:
        'Stable GENERIC_MODEL aiProfileIds seeded for GET /ai-profiles/models (WARDROBE-45)',
    });
  }

  private lambda(
    id: string,
    folder: string,
    props: Partial<NodejsFunctionProps>,
  ): NodejsFunction {
    const logGroup = new logs.LogGroup(this, `${id}Logs`, {
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    return new NodejsFunction(this, id, {
      ...props,
      entry: path.join(__dirname, `../src/functions/${folder}/handler.ts`),
      handler: 'handler',
      logGroup,
    });
  }
}

/**
 * Bind HTTP API stage RouteSettings to real CfnRoute resources.
 *
 * API Gateway V2 looks up each RouteSettings key on Stage create/update and
 * fails with "Unable to find Route by key … (404 NotFound)" when the route
 * is missing or the key does not match RouteKey exactly (e.g. `GET /billing/plans`).
 * The `$default` stage is created with the API, so a same-changeset route +
 * throttle update races unless the stage DependsOn each CfnRoute (WARDROBE-214).
 *
 * Keys are taken from each CfnRoute.routeKey (never hardcoded separately).
 * Inner throttle fields are PascalCase via addPropertyOverride so CloudFormation
 * does not drop camelCase L1 map values.
 */
function applyHttpApiStageRouteSettings(
  stage: apigwv2.CfnStage,
  entries: Array<{
    routes: apigwv2.HttpRoute[];
    throttlingRateLimit: number;
    throttlingBurstLimit: number;
  }>,
): void {
  const routeSettings: Record<
    string,
    { ThrottlingRateLimit: number; ThrottlingBurstLimit: number }
  > = {};

  for (const entry of entries) {
    if (entry.routes.length === 0) {
      throw new Error('RouteSettings entry has no HttpRoute resources');
    }
    for (const httpRoute of entry.routes) {
      const cfnRoute = httpRoute.node.defaultChild as apigwv2.CfnRoute | undefined;
      if (!cfnRoute || cfnRoute.cfnResourceType !== 'AWS::ApiGatewayV2::Route') {
        throw new Error(
          `Expected CfnRoute under ${httpRoute.node.path}, got ${cfnRoute?.cfnResourceType ?? 'undefined'}`,
        );
      }
      const routeKey = cfnRoute.routeKey;
      if (typeof routeKey !== 'string' || routeKey.length === 0) {
        throw new Error(
          `CfnRoute ${cfnRoute.node.path} is missing a concrete RouteKey`,
        );
      }
      stage.addDependency(cfnRoute);
      routeSettings[routeKey] = {
        ThrottlingRateLimit: entry.throttlingRateLimit,
        ThrottlingBurstLimit: entry.throttlingBurstLimit,
      };
    }
  }

  stage.addPropertyOverride('RouteSettings', routeSettings);
}

/**
 * WARDROBE-62: ProcessingFn BACKGROUND_REMOVAL_ENABLED.
 * Default off. Enable with CDK context `backgroundRemovalEnabled=true` or
 * env `BACKGROUND_REMOVAL_ENABLED=true` at synth/deploy.
 */
function resolveBackgroundRemovalEnabled(node: Construct): boolean {
  const fromContext = node.node.tryGetContext('backgroundRemovalEnabled');
  if (fromContext !== undefined && fromContext !== null && fromContext !== '') {
    return parseEnabledFlag(fromContext);
  }
  if (
    process.env.BACKGROUND_REMOVAL_ENABLED !== undefined &&
    process.env.BACKGROUND_REMOVAL_ENABLED !== ''
  ) {
    return parseEnabledFlag(process.env.BACKGROUND_REMOVAL_ENABLED);
  }
  return false;
}

function parseEnabledFlag(value: unknown): boolean {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return value === 1;
  }
  if (typeof value === 'string') {
    const raw = value.trim().toLowerCase();
    return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
  }
  return false;
}

function readOptionalContextOrEnv(
  scope: Construct,
  contextKey: string,
  envValue: string | undefined,
): string | undefined {
  const fromContext = scope.node.tryGetContext(contextKey);
  if (typeof fromContext === 'string' && fromContext.trim()) {
    return fromContext.trim();
  }
  if (typeof envValue === 'string' && envValue.trim()) {
    return envValue.trim();
  }
  return undefined;
}

function resolveRecommenderStrategy(node: Construct): string {
  const fromContext = node.node.tryGetContext('recommenderStrategy');
  const raw =
    (typeof fromContext === 'string' && fromContext.trim()
      ? fromContext
      : undefined) ??
    process.env.RECOMMENDER_STRATEGY?.trim() ??
    'openai';
  const normalized = raw.toLowerCase();
  if (normalized === 'http' || normalized === 'rules' || normalized === 'rule-based') {
    return normalized === 'rule-based' ? 'rules' : normalized;
  }
  return 'openai';
}
