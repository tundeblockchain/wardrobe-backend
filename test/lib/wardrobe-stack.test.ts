import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { GENERIC_MODEL_CATALOG_VERSION } from '../../src/functions/ai-profiles/catalog';
import { DEFAULT_UPLOAD_ALLOWED_ORIGINS } from '../../lib/upload-cors';
import {
  BILLING_PLANS_THROTTLE_BURST_LIMIT,
  BILLING_PLANS_THROTTLE_RATE_LIMIT,
  WardrobeStack,
} from '../../lib/wardrobe-stack';
import {
  SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS,
  SHOPPING_LINKS_REQUEST_DEADLINE_MS,
} from '../../src/functions/shopping-links/deadline';

jest.setTimeout(180_000);

function synthTemplate(
  stage = 'dev',
  context: Record<string, string> = {},
): Template {
  const previousStrategy = process.env.RECOMMENDER_STRATEGY;
  const previousBgRemoval = process.env.BACKGROUND_REMOVAL_ENABLED;
  delete process.env.RECOMMENDER_STRATEGY;
  delete process.env.BACKGROUND_REMOVAL_ENABLED;
  try {
    const app = new cdk.App({ context });
    const stack = new WardrobeStack(app, `WardrobeStack-${stage}`, { stage });
    return Template.fromStack(stack);
  } finally {
    if (previousStrategy === undefined) {
      delete process.env.RECOMMENDER_STRATEGY;
    } else {
      process.env.RECOMMENDER_STRATEGY = previousStrategy;
    }
    if (previousBgRemoval === undefined) {
      delete process.env.BACKGROUND_REMOVAL_ENABLED;
    } else {
      process.env.BACKGROUND_REMOVAL_ENABLED = previousBgRemoval;
    }
  }
}

describe('WardrobeStack Node 22 Lambda runtimes (WARDROBE-238)', () => {
  test('application Lambdas stay on nodejs22.x', () => {
    const template = synthTemplate('dev');
    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties?: {
        Runtime?: string;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;

    const applicationFns = functions.filter(
      (fn) =>
        fn.Properties?.Environment?.Variables?.POWERTOOLS_SERVICE_NAME ===
        'wardrobe-backend',
    );

    expect(applicationFns.length).toBeGreaterThan(0);
    for (const fn of applicationFns) {
      expect(fn.Properties?.Runtime).toBe('nodejs22.x');
    }

    for (const fn of functions) {
      expect(fn.Properties?.Runtime).not.toBe('nodejs20.x');
    }
  });
});

describe('WardrobeStack foundation (WARDROBE-4)', () => {
  const template = synthTemplate('dev');

  test('DynamoDB single table uses PK/SK and stage-aware name', () => {
    template.hasResourceProperties('AWS::DynamoDB::Table', {
      TableName: 'wardrobe-app-dev',
      BillingMode: 'PAY_PER_REQUEST',
      AttributeDefinitions: Match.arrayWith([
        { AttributeName: 'PK', AttributeType: 'S' },
        { AttributeName: 'SK', AttributeType: 'S' },
        { AttributeName: 'GSI1PK', AttributeType: 'S' },
        { AttributeName: 'GSI1SK', AttributeType: 'S' },
      ]),
      KeySchema: [
        { AttributeName: 'PK', KeyType: 'HASH' },
        { AttributeName: 'SK', KeyType: 'RANGE' },
      ],
      SSESpecification: { SSEEnabled: true },
      TimeToLiveSpecification: {
        AttributeName: 'ttl',
        Enabled: true,
      },
      GlobalSecondaryIndexes: Match.arrayWith([
        Match.objectLike({
          IndexName: 'GSI1',
          KeySchema: [
            { AttributeName: 'GSI1PK', KeyType: 'HASH' },
            { AttributeName: 'GSI1SK', KeyType: 'RANGE' },
          ],
          Projection: { ProjectionType: 'ALL' },
        }),
      ]),
    });
  });

  test('S3 media bucket blocks public access, encrypts, and enforces SSL', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [
          {
            ServerSideEncryptionByDefault: {
              SSEAlgorithm: 'AES256',
            },
          },
        ],
      },
      OwnershipControls: {
        Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }],
      },
    });

    template.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: 'Deny',
            Action: 's3:*',
            Condition: {
              Bool: { 'aws:SecureTransport': 'false' },
            },
          }),
        ]),
      },
    });
  });

  test('HTTP API Gateway exists with stage-aware name', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      ProtocolType: 'HTTP',
      Name: 'wardrobe-api-dev',
    });
  });

  test('HTTP API CORS exposes Retry-After on 429 RATE_LIMITED', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: ['*'],
        ExposeHeaders: ['Retry-After'],
      }),
    });
  });

  test('CloudWatch log groups exist for Lambdas and the HTTP API', () => {
    const logGroups = template.findResources('AWS::Logs::LogGroup');
    expect(Object.keys(logGroups).length).toBeGreaterThanOrEqual(7);

    template.hasResourceProperties('AWS::Logs::LogGroup', {
      LogGroupName: '/wardrobe/dev/http-api',
      RetentionInDays: 7,
    });

    template.hasResourceProperties('AWS::Logs::LogGroup', {
      RetentionInDays: 7,
    });
  });

  test('stack outputs ApiUrl, TableName, and MediaBucketName', () => {
    template.hasOutput('ApiUrl', {
      Description: 'HTTP API base URL',
    });
    template.hasOutput('TableName', {
      Description: 'DynamoDB table name',
    });
    template.hasOutput('MediaBucketName', {
      Description: 'S3 media bucket name',
    });
  });

  test('SQS processing queue and DLQ meet WARDROBE-15 hardening', () => {
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-dev',
      VisibilityTimeout: 120,
      MessageRetentionPeriod: 345600,
      ReceiveMessageWaitTimeSeconds: 20,
      SqsManagedSseEnabled: true,
      RedrivePolicy: {
        maxReceiveCount: 3,
        deadLetterTargetArn: {
          'Fn::GetAtt': [
            Match.stringLikeRegexp('ItemProcessingDlq'),
            'Arn',
          ],
        },
      },
    });

    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-dlq-dev',
      VisibilityTimeout: 120,
      MessageRetentionPeriod: 1209600,
      SqsManagedSseEnabled: true,
      RedrivePolicy: Match.absent(),
    });

    const queuePolicies = Object.values(
      template.findResources('AWS::SQS::QueuePolicy'),
    ) as Array<{
      Properties: { PolicyDocument: { Statement: Array<{ Effect?: string }> } };
    }>;
    expect(queuePolicies.length).toBeGreaterThanOrEqual(2);
    for (const policy of queuePolicies) {
      expect(policy.Properties.PolicyDocument.Statement).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Effect: 'Deny',
            Action: 'sqs:*',
            Condition: {
              Bool: { 'aws:SecureTransport': 'false' },
            },
          }),
        ]),
      );
    }
  });

  test('CloudWatch alarms cover DLQ depth, queue depth, and oldest message age', () => {
    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-dlq-dev',
      AlarmDescription: 'Processing dead-letter queue contains messages',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Namespace: 'AWS/SQS',
      Threshold: 1,
      EvaluationPeriods: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
    });

    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-depth-dev',
      AlarmDescription: 'Processing queue approximate depth is high',
      MetricName: 'ApproximateNumberOfMessagesVisible',
      Namespace: 'AWS/SQS',
      Threshold: 25,
      EvaluationPeriods: 5,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
    });

    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-oldest-dev',
      AlarmDescription: 'Oldest message in the processing queue exceeds age threshold',
      MetricName: 'ApproximateAgeOfOldestMessage',
      Namespace: 'AWS/SQS',
      Threshold: 300,
      EvaluationPeriods: 1,
      ComparisonOperator: 'GreaterThanOrEqualToThreshold',
      TreatMissingData: 'notBreaching',
    });
  });

  test('SQS is not exposed on the HTTP API to Flutter', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{ Properties: { RouteKey: string } }>;
    expect(routes.length).toBeGreaterThan(0);
    for (const route of routes) {
      expect(route.Properties.RouteKey).not.toMatch(/sqs|queue|processing/i);
    }

    const integrations = Object.values(
      template.findResources('AWS::ApiGatewayV2::Integration'),
    ) as Array<{
      Properties: { IntegrationUri?: string; IntegrationType?: string };
    }>;
    expect(integrations.length).toBeGreaterThan(0);
    for (const integration of integrations) {
      expect(JSON.stringify(integration)).not.toMatch(/sqs/i);
    }

    template.hasOutput('ProcessingQueueUrl', {
      Description: 'Item processing queue URL',
    });
    const outputs = template.toJSON().Outputs as Record<
      string,
      { Export?: unknown }
    >;
    expect(outputs.ProcessingQueueUrl?.Export).toBeUndefined();
  });

  test('SQS IAM stays least privilege: items send, worker consume, APIs do not', () => {
    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
            Resource?: unknown;
          }>;
        };
        Roles?: unknown[];
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];

    const sqsActions = (policy: PolicyResource): string[] =>
      policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
        const actions = statement.Action;
        const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
        return list.filter((action) => action.startsWith('sqs:'));
      });

    const sqsActionsFor = (fnId: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes(fnId))
        .flatMap(sqsActions);

    const itemsSqs = sqsActionsFor('ItemsFn');
    const processingSqs = sqsActionsFor('ProcessingFn');

    expect(itemsSqs).toEqual(expect.arrayContaining(['sqs:SendMessage']));
    expect(itemsSqs).not.toContain('sqs:ReceiveMessage');
    expect(itemsSqs).not.toContain('sqs:DeleteMessage');
    expect(itemsSqs).not.toContain('sqs:*');

    const wishlistSqs = sqsActionsFor('WishlistFn');
    expect(wishlistSqs).toEqual(expect.arrayContaining(['sqs:SendMessage']));
    expect(wishlistSqs).not.toContain('sqs:ReceiveMessage');
    expect(wishlistSqs).not.toContain('sqs:*');

    expect(processingSqs).toEqual(
      expect.arrayContaining([
        'sqs:ReceiveMessage',
        'sqs:DeleteMessage',
        'sqs:ChangeMessageVisibility',
        'sqs:GetQueueAttributes',
        'sqs:GetQueueUrl',
      ]),
    );
    expect(processingSqs).not.toContain('sqs:SendMessage');
    expect(processingSqs).not.toContain('sqs:*');

    const outfitsSqs = sqsActionsFor('OutfitsFn');
    expect(outfitsSqs).toEqual(expect.arrayContaining(['sqs:SendMessage']));
    expect(outfitsSqs).not.toContain('sqs:ReceiveMessage');
    expect(outfitsSqs).not.toContain('sqs:*');

    const outfitRenderSqs = sqsActionsFor('OutfitRenderFn');
    expect(outfitRenderSqs).toEqual(
      expect.arrayContaining([
        'sqs:ReceiveMessage',
        'sqs:DeleteMessage',
        'sqs:ChangeMessageVisibility',
      ]),
    );
    expect(outfitRenderSqs).not.toContain('sqs:SendMessage');
    expect(outfitRenderSqs).not.toContain('sqs:*');

    for (const fnId of [
      'HealthFn',
      'MeFn',
      'BillingFn',
      'EventsFn',
      'WardrobesFn',
      'RecommendationsFn',
      'ShoppingLinksFn',
      'UploadsFn',
      'AuthorizerFn',
      'AiProfilesFn',
      'GenericModelSeedFn',
      'SharesFn',
      'StripeWebhookFn',
      'EntitlementsWebhookFn',
    ]) {
      expect(sqsActionsFor(fnId)).toEqual([]);
    }

    const eventSources = template.findResources('AWS::Lambda::EventSourceMapping');
    expect(Object.keys(eventSources).length).toBe(3);
  });

  test('ProcessingFn consumes the item-processing DLQ so exhausted jobs become FAILED', () => {
    const mappings = Object.values(
      template.findResources('AWS::Lambda::EventSourceMapping'),
    ) as Array<{
      Properties: { EventSourceArn: unknown };
    }>;
    const dlqMapped = mappings.some((mapping) =>
      JSON.stringify(mapping.Properties.EventSourceArn).includes('ItemProcessingDlq'),
    );
    expect(dlqMapped).toBe(true);
  });

  test('ProcessingFn timeout stays below SQS visibility (retries / DLQ)', () => {
    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        MemorySize?: number;
      };
    }>;

    const processing = functions.find(
      (fn) => fn.Properties.Timeout === 60 && fn.Properties.MemorySize === 512,
    );
    expect(processing).toBeDefined();

    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-dev',
      VisibilityTimeout: 120,
      RedrivePolicy: {
        maxReceiveCount: 3,
        deadLetterTargetArn: {
          'Fn::GetAtt': [
            Match.stringLikeRegexp('ItemProcessingDlq'),
            'Arn',
          ],
        },
      },
    });

    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-dlq-dev',
      VisibilityTimeout: 120,
    });

    expect(processing?.Properties.Timeout).toBeLessThan(120);
  });

  test('every SQS EventSourceMapping has queue visibility >= function timeout', () => {
    const queues = template.findResources('AWS::SQS::Queue') as Record<
      string,
      { Properties?: { QueueName?: string; VisibilityTimeout?: number } }
    >;
    const functions = template.findResources('AWS::Lambda::Function') as Record<
      string,
      { Properties?: { Timeout?: number } }
    >;
    const mappings = Object.values(
      template.findResources('AWS::Lambda::EventSourceMapping'),
    ) as Array<{
      Properties: { EventSourceArn?: unknown; FunctionName?: unknown };
    }>;

    expect(mappings.length).toBeGreaterThan(0);

    const logicalId = (value: unknown): string | undefined => {
      if (!value || typeof value !== 'object') {
        return undefined;
      }
      if ('Ref' in value && typeof (value as { Ref: unknown }).Ref === 'string') {
        return (value as { Ref: string }).Ref;
      }
      const getAtt = (value as { 'Fn::GetAtt'?: unknown })['Fn::GetAtt'];
      if (Array.isArray(getAtt) && typeof getAtt[0] === 'string') {
        return getAtt[0];
      }
      return undefined;
    };

    for (const mapping of mappings) {
      const queueId = logicalId(mapping.Properties.EventSourceArn);
      const functionId = logicalId(mapping.Properties.FunctionName);
      expect(queueId).toBeDefined();
      expect(functionId).toBeDefined();

      const queue = queues[queueId!];
      const fn = functions[functionId!];
      expect(queue).toBeDefined();
      expect(fn).toBeDefined();

      const visibility = queue.Properties?.VisibilityTimeout ?? 30;
      const timeout = fn.Properties?.Timeout ?? 3;
      expect(visibility).toBeGreaterThanOrEqual(timeout);
    }
  });

  test('ProcessingFn IAM is least privilege for Get/Update and S3 read+write', () => {
    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];

    const actionsFor = (fnId: string, prefix: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes(fnId))
        .flatMap((policy) =>
          policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
            const actions = statement.Action;
            const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
            return list.filter((action) => action.startsWith(prefix));
          }),
        );

    const dynamo = actionsFor('ProcessingFn', 'dynamodb:');
    expect(dynamo).toEqual(
      expect.arrayContaining([
        'dynamodb:GetItem',
        'dynamodb:UpdateItem',
        'dynamodb:PutItem',
        'dynamodb:Query',
        'dynamodb:DeleteItem',
      ]),
    );
    expect(dynamo).not.toContain('dynamodb:Scan');
    expect(dynamo).not.toContain('dynamodb:*');

    const s3 = actionsFor('ProcessingFn', 's3:');
    expect(s3.some((action) => action.startsWith('s3:Get'))).toBe(true);
    expect(s3.some((action) => action === 's3:PutObject' || action === 's3:PutObject*')).toBe(
      true,
    );
    expect(s3).not.toContain('s3:DeleteObject');
    expect(s3).not.toContain('s3:*');

    const secrets = actionsFor('ProcessingFn', 'secretsmanager:');
    expect(secrets).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue']),
    );
    expect(secrets).not.toContain('secretsmanager:*');
  });

  test('ItemsFn can presign GetObject for clothing-item image URLs (WARDROBE-54)', () => {
    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];

    const s3 = policies
      .filter((policy) => JSON.stringify(policy).includes('ItemsFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
          const actions = statement.Action;
          const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
          return list.filter((action) => action.startsWith('s3:'));
        }),
      );

    expect(s3.some((action) => action.startsWith('s3:Get'))).toBe(true);
    expect(
      s3.some(
        (action) => action === 's3:DeleteObject' || action === 's3:DeleteObject*',
      ),
    ).toBe(true);
    expect(s3).not.toContain('s3:PutObject');
    expect(s3).not.toContain('s3:CopyObject');
    expect(s3).not.toContain('s3:*');
  });

  test('deploys an idempotent GENERIC_MODEL catalog seed (WARDROBE-45)', () => {
    template.hasOutput('GenericModelCatalogIds', {
      Description: Match.stringLikeRegexp('GENERIC_MODEL'),
    });

    const customResources = Object.values(
      template.findResources('AWS::CloudFormation::CustomResource'),
    ) as Array<{
      Properties: { CatalogVersion?: string; TableName?: unknown };
    }>;
    const seed = customResources.find(
      (resource) =>
        resource.Properties.CatalogVersion === GENERIC_MODEL_CATALOG_VERSION,
    );
    expect(seed).toBeDefined();
    expect(seed?.Properties.TableName).toBeDefined();

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
          }>;
        };
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];

    const dynamo = policies
      .filter((policy) => JSON.stringify(policy).includes('GenericModelSeedFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
          const actions = statement.Action;
          return Array.isArray(actions) ? actions : actions ? [actions] : [];
        }),
      )
      .filter((action) => action.startsWith('dynamodb:'));

    expect(dynamo).toEqual(
      expect.arrayContaining(['dynamodb:PutItem', 'dynamodb:GetItem']),
    );
    expect(dynamo).not.toContain('dynamodb:*');

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).toContain('profile_generic_01');
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
  });

  test('AiProfilesFn can PutObject and GetObject for reference-image URLs', () => {
    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
          }>;
        };
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];

    const s3 = policies
      .filter((policy) => JSON.stringify(policy).includes('AiProfilesFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
          const actions = statement.Action;
          return Array.isArray(actions) ? actions : actions ? [actions] : [];
        }),
      )
      .filter((action) => action.startsWith('s3:'));

    expect(
      s3.some((action) => action === 's3:PutObject' || action === 's3:PutObject*'),
    ).toBe(true);
    expect(
      s3.some(
        (action) => action === 's3:GetObject' || action === 's3:GetObject*',
      ),
    ).toBe(true);
    expect(
      s3.some(
        (action) => action === 's3:DeleteObject' || action === 's3:DeleteObject*',
      ),
    ).toBe(true);
    expect(s3).not.toContain('s3:*');
  });

  test('stack does not introduce EventBridge', () => {
    expect(template.findResources('AWS::Events::Rule')).toEqual({});
    expect(template.findResources('AWS::Events::EventBus')).toEqual({});
    expect(JSON.stringify(template.toJSON())).not.toMatch(/AWS::Events::/);
  });

  test('stage suffix is applied to queue and alarm names', () => {
    const staging = synthTemplate('staging');
    staging.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-staging',
    });
    staging.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-item-processing-dlq-staging',
    });
    staging.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-dlq-staging',
    });
    staging.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-depth-staging',
    });
    staging.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-item-processing-oldest-staging',
    });
  });

  test('Firebase project ID is a Secrets Manager placeholder (no real credentials)', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/firebase-project-id',
    });
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/firebase-admin',
    });
    template.hasOutput('FirebaseAdminSecretName', {
      Description:
        'Secrets Manager secret for Firebase Admin SDK service-account JSON (WARDROBE-154). DELETE /me reads this at runtime to delete the Auth user. Replace the generated placeholder after deploy.',
    });

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
    expect(synthesized).not.toMatch(/BEGIN (RSA )?PRIVATE KEY/);
    expect(synthesized).not.toMatch(/firebase-adminsdk/);
  });

  test('Gemini background-removal credentials are a Secrets Manager placeholder (no real credentials)', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/gemini-background-removal',
    });
    expect(
      Object.keys(template.findResources('AWS::SecretsManager::Secret')).length,
    ).toBeGreaterThanOrEqual(5);

    template.hasOutput('BackgroundRemovalSecretName', {
      Description:
        'Secrets Manager secret for Gemini background-removal credentials (API key, optional model/endpoint)',
    });

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const processing = functions.find((fn) => fn.Properties.Timeout === 60);
    expect(processing?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        BACKGROUND_REMOVAL_SECRET_ARN: expect.anything(),
        BACKGROUND_REMOVAL_ENABLED: 'false',
      }),
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'BACKGROUND_REMOVAL_API_KEY',
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'BACKGROUND_REMOVAL_ENDPOINT',
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'GEMINI_API_KEY',
    );

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toContain('background-removal-api-key');
    expect(synthesized).not.toMatch(/sk_live_/);
    expect(synthesized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
    expect(synthesized).not.toMatch(/remove\.bg\/[A-Za-z0-9]{10,}/);
  });

  test('ProcessingFn BACKGROUND_REMOVAL_ENABLED defaults off and can be enabled via CDK context', () => {
    const processingEnv = (tmpl: Template) => {
      const functions = Object.values(
        tmpl.findResources('AWS::Lambda::Function'),
      ) as Array<{
        Properties: {
          Timeout?: number;
          MemorySize?: number;
          Environment?: { Variables?: Record<string, unknown> };
        };
      }>;
      const processing = functions.find(
        (fn) => fn.Properties.Timeout === 60 && fn.Properties.MemorySize === 512,
      );
      return processing?.Properties.Environment?.Variables;
    };

    expect(processingEnv(template)?.BACKGROUND_REMOVAL_ENABLED).toBe('false');

    const enabled = synthTemplate('enabled-bg', {
      backgroundRemovalEnabled: 'true',
    });
    expect(processingEnv(enabled)?.BACKGROUND_REMOVAL_ENABLED).toBe('true');

    const itemsEnv = (tmpl: Template) => {
      const functions = Object.values(
        tmpl.findResources('AWS::Lambda::Function'),
      ) as Array<{
        Properties: {
          Environment?: { Variables?: Record<string, unknown> };
        };
      }>;
      return functions.find(
        (fn) =>
          fn.Properties.Environment?.Variables?.PROCESSING_QUEUE_URL &&
          fn.Properties.Environment?.Variables?.TRY_ON_QUEUE_URL &&
          fn.Properties.Environment?.Variables?.BACKGROUND_REMOVAL_ENABLED &&
          !fn.Properties.Environment?.Variables?.BACKGROUND_REMOVAL_SECRET_ARN,
      )?.Properties.Environment?.Variables;
    };
    expect(itemsEnv(template)?.BACKGROUND_REMOVAL_ENABLED).toBe('false');
    expect(itemsEnv(enabled)?.BACKGROUND_REMOVAL_ENABLED).toBe('true');
  });

  test('AI classifier credentials are a Secrets Manager placeholder granted to ProcessingFn', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/gemini-classifier',
    });

    template.hasOutput('AiClassifierSecretName', {
      Description:
        'Secrets Manager secret for Gemini garment-classification credentials (API key, optional model/endpoint)',
    });

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        MemorySize?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const processing = functions.find(
      (fn) => fn.Properties.Timeout === 60 && fn.Properties.MemorySize === 512,
    );
    expect(processing?.Properties.Environment?.Variables?.AI_CLASSIFIER_SECRET_ARN).toBeDefined();
    expect(processing?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        BACKGROUND_REMOVAL_SECRET_ARN: expect.anything(),
        BACKGROUND_REMOVAL_ENABLED: 'false',
        AI_CLASSIFIER_SECRET_ARN: expect.anything(),
        AI_COLOUR_DETECTOR_SECRET_ARN: expect.anything(),
      }),
    );

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const secretActions = policies
      .filter((policy) => JSON.stringify(policy).includes('ProcessingFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
          const actions = statement.Action;
          const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
          return list.filter((action) => action.startsWith('secretsmanager:'));
        }),
      );
    expect(secretActions).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue']),
    );

    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'GEMINI_CLASSIFIER_MODEL',
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'GEMINI_API_KEY',
    );

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toContain('wardrobe/dev/ai-classifier');
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(synthesized).not.toMatch(/OPENAI_API_KEY\s*[:=]/);
    expect(synthesized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
  });

  test('AI colour detector credentials are a Secrets Manager placeholder granted to ProcessingFn', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/gemini-colour',
    });

    template.hasOutput('AiColourDetectorSecretName', {
      Description:
        'Secrets Manager secret for Gemini colour-detection credentials (API key, optional model/endpoint)',
    });

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        MemorySize?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const processing = functions.find(
      (fn) => fn.Properties.Timeout === 60 && fn.Properties.MemorySize === 512,
    );
    expect(
      processing?.Properties.Environment?.Variables?.AI_COLOUR_DETECTOR_SECRET_ARN,
    ).toBeDefined();
    expect(processing?.Properties.Environment?.Variables?.COLOUR_DETECTOR_STRATEGY).toBe(
      'gemini',
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'AI_COLOUR_DETECTOR_API_KEY',
    );
    expect(processing?.Properties.Environment?.Variables).not.toHaveProperty(
      'GEMINI_API_KEY',
    );

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toContain('ai-colour-detector');
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(synthesized).not.toMatch(/OPENAI_API_KEY\s*[:=]/);
    expect(synthesized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
  });

  test('recommendations route is owner-auth and uses a dedicated read-only Lambda', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;
    const recommendations = routes.find(
      (route) => route.Properties.RouteKey === 'GET /wardrobes/{wardrobeId}/recommendations',
    );
    expect(recommendations?.Properties.AuthorizationType).toBe('CUSTOM');

    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/ai-recommender',
      Description: Match.stringLikeRegexp('OpenAI'),
    });
    template.hasOutput('AiRecommenderSecretName', {
      Description:
        'Secrets Manager secret for OpenAI outfit-recommender credentials (placeholder until replaced)',
    });

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const actionsFor = (prefix: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes('RecommendationsFn'))
        .flatMap((policy) =>
          policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
            const actions = statement.Action;
            const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
            return list.filter((action) => action.startsWith(prefix));
          }),
        );

    const dynamo = actionsFor('dynamodb:');
    expect(dynamo).toEqual(
      expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query']),
    );
    expect(dynamo).not.toContain('dynamodb:PutItem');
    expect(dynamo).not.toContain('dynamodb:UpdateItem');
    expect(dynamo).not.toContain('dynamodb:DeleteItem');
    expect(dynamo).not.toContain('dynamodb:*');

    const secrets = actionsFor('secretsmanager:');
    expect(secrets).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue']),
    );
    expect(secrets).not.toContain('secretsmanager:*');

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const recommendationsFn = functions.find(
      (fn) => fn.Properties.Environment?.Variables?.AI_RECOMMENDER_SECRET_ARN,
    );
    expect(recommendationsFn).toBeDefined();
    expect(recommendationsFn?.Properties.Timeout).toBe(15);
    expect(recommendationsFn?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        RECOMMENDER_STRATEGY: 'openai',
        AI_RECOMMENDER_SECRET_ARN: expect.anything(),
      }),
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OUTFIT_SUGGESTION_CAP',
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OUTFIT_SUGGESTION_CAP_BASIC',
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'AI_RECOMMENDER_API_KEY',
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OPENAI_API_KEY',
    );

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(synthesized).not.toMatch(/OPENAI_API_KEY\s*[:=]/);
  });

  test('item move/copy routes are owner-auth on ItemsFn (WARDROBE-118)', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;
    for (const routeKey of [
      'POST /wardrobes/{wardrobeId}/items/{itemId}/move',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/copy',
    ]) {
      const route = routes.find((candidate) => candidate.Properties.RouteKey === routeKey);
      expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
    }
  });

  test('shopping-links routes are owner-auth and use dedicated secrets (WARDROBE-96 / WARDROBE-302)', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: {
        RouteKey: string;
        AuthorizationType?: string;
        Target?: string;
      };
    }>;
    const itemRoute = routes.find(
      (route) =>
        route.Properties.RouteKey ===
        'GET /wardrobes/{wardrobeId}/items/{itemId}/shopping-links',
    );
    const homeRoute = routes.find(
      (route) => route.Properties.RouteKey === 'GET /shopping-links',
    );
    const wishRoute = routes.find(
      (route) =>
        route.Properties.RouteKey === 'GET /wishlist/{wishId}/shopping-links',
    );
    expect(itemRoute?.Properties.AuthorizationType).toBe('CUSTOM');
    expect(homeRoute?.Properties.AuthorizationType).toBe('CUSTOM');
    expect(wishRoute?.Properties.AuthorizationType).toBe('CUSTOM');
    expect(wishRoute?.Properties.Target).toEqual(itemRoute?.Properties.Target);

    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/openai-shopping',
      Description: Match.stringLikeRegexp('OpenAI shopping'),
    });
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/bright-data',
      Description: Match.stringLikeRegexp('Bright Data'),
    });
    template.hasOutput('OpenAiShoppingSecretName', {
      Description: Match.stringLikeRegexp('OpenAI shopping-keyword'),
    });
    template.hasOutput('BrightDataSecretName', {
      Description: Match.stringLikeRegexp('Bright Data SERP'),
    });

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const actionsFor = (prefix: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes('ShoppingLinksFn'))
        .flatMap((policy) =>
          policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
            const actions = statement.Action;
            const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
            return list.filter((action) => action.startsWith(prefix));
          }),
        );

    const dynamo = actionsFor('dynamodb:');
    expect(dynamo).toEqual(
      expect.arrayContaining([
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:PutItem',
      ]),
    );
    expect(dynamo).not.toContain('dynamodb:DeleteItem');
    expect(dynamo).not.toContain('dynamodb:*');

    const secrets = actionsFor('secretsmanager:');
    expect(secrets).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue']),
    );
    expect(secrets).not.toContain('secretsmanager:*');

    const s3 = actionsFor('s3:');
    expect(s3).toEqual(expect.arrayContaining(['s3:GetObject*']));
    expect(s3).not.toContain('s3:PutObject');
    expect(s3).not.toContain('s3:DeleteObject');

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        MemorySize?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const shoppingFn = functions.find(
      (fn) => fn.Properties.Environment?.Variables?.OPENAI_SHOPPING_SECRET_ARN,
    );
    expect(shoppingFn).toBeDefined();
    expect(shoppingFn?.Properties.Timeout).toBe(
      SHOPPING_LINKS_LAMBDA_TIMEOUT_SECONDS,
    );
    expect((shoppingFn?.Properties.Timeout ?? 0) * 1000).toBeGreaterThan(
      SHOPPING_LINKS_REQUEST_DEADLINE_MS,
    );
    expect(shoppingFn?.Properties.MemorySize).toBe(512);
    expect(shoppingFn?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        OPENAI_SHOPPING_SECRET_ARN: expect.anything(),
        BRIGHT_DATA_SECRET_ARN: expect.anything(),
        SHOPPING_LINKS_CACHE_TTL_SECONDS: '86400',
        SHOPPING_PREFERRED_STORES_PARAM: '/wardrobe/dev/shopping-preferred-stores',
      }),
    );
    expect(shoppingFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OPENAI_API_KEY',
    );
    expect(shoppingFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'BRIGHT_DATA_API_TOKEN',
    );

    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/wardrobe/dev/shopping-preferred-stores',
      Type: 'String',
      Value: Match.stringLikeRegexp('prettylittlething.com'),
    });
    template.hasOutput('ShoppingPreferredStoresParamName', {
      Value: '/wardrobe/dev/shopping-preferred-stores',
      Description: Match.stringLikeRegexp('preferred-store'),
    });

    const ssm = actionsFor('ssm:');
    expect(ssm).toEqual(['ssm:GetParameter']);
    const ssmStatements = policies
      .filter((policy) => JSON.stringify(policy).includes('ShoppingLinksFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.filter((statement) => {
          const actions = statement.Action;
          const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
          return list.includes('ssm:GetParameter');
        }),
      );
    expect(ssmStatements).toHaveLength(1);
    expect(JSON.stringify(ssmStatements[0])).toContain(
      'parameter/wardrobe/dev/shopping-preferred-stores',
    );
    expect(JSON.stringify(ssmStatements[0])).not.toContain('/*');

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(synthesized).not.toContain('your-bright-data-api-token');
  });

  test('recommender strategy can be overridden to rules via CDK context', () => {
    const rules = synthTemplate('dev-rules', { recommenderStrategy: 'rules' });
    const functions = Object.values(
      rules.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: { Environment?: { Variables?: Record<string, unknown> } };
    }>;
    const recommendationsFn = functions.find(
      (fn) => fn.Properties.Environment?.Variables?.AI_RECOMMENDER_SECRET_ARN,
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        RECOMMENDER_STRATEGY: 'rules',
      }),
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OUTFIT_SUGGESTION_CAP',
    );
  });

  test('recommendations Lambda ignores leftover outfit-suggestion cap context', () => {
    const custom = synthTemplate('dev-cap', {
      outfitSuggestionCap: '8',
      outfitSuggestionCapBasic: '2',
    });
    const functions = Object.values(
      custom.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: { Environment?: { Variables?: Record<string, unknown> } };
    }>;
    const recommendationsFn = functions.find(
      (fn) => fn.Properties.Environment?.Variables?.AI_RECOMMENDER_SECRET_ARN,
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OUTFIT_SUGGESTION_CAP',
    );
    expect(recommendationsFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'OUTFIT_SUGGESTION_CAP_BASIC',
    );
  });

  test('recommendations Lambda ignores leftover OUTFIT_SUGGESTION_CAP env', () => {
    const previousCap = process.env.OUTFIT_SUGGESTION_CAP;
    const previousCapBasic = process.env.OUTFIT_SUGGESTION_CAP_BASIC;
    process.env.OUTFIT_SUGGESTION_CAP = '8';
    process.env.OUTFIT_SUGGESTION_CAP_BASIC = '2';
    try {
      const leftover = synthTemplate('dev-cap-env');
      const functions = Object.values(
        leftover.findResources('AWS::Lambda::Function'),
      ) as Array<{
        Properties: { Environment?: { Variables?: Record<string, unknown> } };
      }>;
      const recommendationsFn = functions.find(
        (fn) => fn.Properties.Environment?.Variables?.AI_RECOMMENDER_SECRET_ARN,
      );
      expect(
        recommendationsFn?.Properties.Environment?.Variables,
      ).not.toHaveProperty('OUTFIT_SUGGESTION_CAP');
      expect(
        recommendationsFn?.Properties.Environment?.Variables,
      ).not.toHaveProperty('OUTFIT_SUGGESTION_CAP_BASIC');
    } finally {
      if (previousCap === undefined) {
        delete process.env.OUTFIT_SUGGESTION_CAP;
      } else {
        process.env.OUTFIT_SUGGESTION_CAP = previousCap;
      }
      if (previousCapBasic === undefined) {
        delete process.env.OUTFIT_SUGGESTION_CAP_BASIC;
      } else {
        process.env.OUTFIT_SUGGESTION_CAP_BASIC = previousCapBasic;
      }
    }
  });

  test('media bucket CORS is PUT-only for configured origins and is not a public website', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      WebsiteConfiguration: Match.absent(),
      CorsConfiguration: {
        CorsRules: Match.arrayWith([
          Match.objectLike({
            AllowedMethods: ['PUT'],
            AllowedOrigins: [...DEFAULT_UPLOAD_ALLOWED_ORIGINS],
            AllowedHeaders: ['Content-Type'],
            ExposedHeaders: ['ETag'],
            MaxAge: 3000,
          }),
        ]),
      },
    });

    const buckets = Object.values(
      template.findResources('AWS::S3::Bucket'),
    ) as Array<{ Properties?: { AccessControl?: string } }>;
    for (const bucket of buckets) {
      expect(bucket.Properties?.AccessControl).toBeUndefined();
    }
  });

  test('upload buckets allow only the configured browser origins over PUT (WARDROBE-176)', () => {
    const uploadCors = {
      AllowedMethods: ['PUT'],
      AllowedOrigins: [...DEFAULT_UPLOAD_ALLOWED_ORIGINS],
      AllowedHeaders: ['Content-Type'],
      ExposedHeaders: ['ETag'],
      MaxAge: 3000,
    };

    const buckets = Object.values(
      template.findResources('AWS::S3::Bucket'),
    ) as Array<{
      Properties?: {
        CorsConfiguration?: { CorsRules?: Array<Record<string, unknown>> };
      };
    }>;
    const uploadBuckets = buckets.filter((bucket) =>
      bucket.Properties?.CorsConfiguration?.CorsRules?.some(
        (rule) =>
          Array.isArray(rule.AllowedMethods) &&
          (rule.AllowedMethods as string[]).includes('PUT'),
      ),
    );

    expect(uploadBuckets).toHaveLength(1);
    const corsRules =
      uploadBuckets[0]?.Properties?.CorsConfiguration?.CorsRules ?? [];
    expect(corsRules).toEqual(
      expect.arrayContaining([uploadCors]),
    );

    const putRules = corsRules.filter(
      (rule) =>
        Array.isArray(rule.AllowedMethods) &&
        (rule.AllowedMethods as string[]).includes('PUT'),
    );
    expect(putRules).toHaveLength(1);
    expect(putRules[0]?.AllowedMethods).toEqual(['PUT']);
    expect(putRules[0]?.AllowedOrigins).toEqual([
      ...DEFAULT_UPLOAD_ALLOWED_ORIGINS,
    ]);
    expect(putRules[0]?.AllowedOrigins).not.toContain('*');
    for (const rule of corsRules) {
      expect(rule.AllowedOrigins).not.toContain('*');
    }

    template.hasResourceProperties('AWS::ApiGatewayV2::Api', {
      CorsConfiguration: Match.objectLike({
        AllowOrigins: ['*'],
      }),
    });
  });

  test('upload CORS origins come from CDK context uploadAllowedOrigins', () => {
    const custom = synthTemplate('dev-upload-origins', {
      uploadAllowedOrigins:
        'https://custom.example,https://deploy-preview-*--custom.netlify.app',
    });

    const buckets = Object.values(
      custom.findResources('AWS::S3::Bucket'),
    ) as Array<{
      Properties?: {
        CorsConfiguration?: { CorsRules?: Array<Record<string, unknown>> };
      };
    }>;
    expect(buckets).toHaveLength(1);
    const corsRules =
      buckets[0]?.Properties?.CorsConfiguration?.CorsRules ?? [];
    const putRule = corsRules.find(
      (rule) =>
        Array.isArray(rule.AllowedMethods) &&
        (rule.AllowedMethods as string[]).includes('PUT'),
    );
    expect(putRule).toEqual({
      AllowedMethods: ['PUT'],
      AllowedOrigins: [
        'https://custom.example',
        'https://deploy-preview-*--custom.netlify.app',
      ],
      AllowedHeaders: ['Content-Type'],
      ExposedHeaders: ['ETag'],
      MaxAge: 3000,
    });
    expect(putRule?.AllowedOrigins).not.toContain('*');
  });

  test('upload CORS rejects a wildcard-all origin', () => {
    expect(() =>
      synthTemplate('dev-upload-star', { uploadAllowedOrigins: '*' }),
    ).toThrow(/uploadAllowedOrigins must not include "\*"/);
  });

  test('MeFn is owner-auth and can delete Dynamo rows plus S3 under users/{uid}/', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;
    for (const routeKey of ['GET /me', 'PATCH /me', 'DELETE /me', 'DELETE /me/content']) {
      const route = routes.find((candidate) => candidate.Properties.RouteKey === routeKey);
      expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
    }

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
            Effect?: string;
          }>;
        };
      };
    };
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const actionsFor = (prefix: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes('MeFn'))
        .flatMap((policy) =>
          policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
            const actions = statement.Action;
            const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
            return list.filter((action) => action.startsWith(prefix));
          }),
        );

    const dynamo = actionsFor('dynamodb:');
    expect(dynamo).toEqual(
      expect.arrayContaining([
        'dynamodb:GetItem',
        'dynamodb:Query',
        'dynamodb:DeleteItem',
        'dynamodb:BatchWriteItem',
      ]),
    );
    expect(dynamo).not.toContain('dynamodb:*');

    const s3 = actionsFor('s3:');
    expect(s3.some((action) => action.startsWith('s3:Get') || action === 's3:ListBucket')).toBe(
      true,
    );
    expect(s3.some((action) => action === 's3:DeleteObject' || action === 's3:DeleteObject*')).toBe(
      true,
    );
    expect(s3).not.toContain('s3:*');

    const functions = Object.values(
      template.findResources('AWS::Lambda::Function'),
    ) as Array<{
      Properties: {
        Timeout?: number;
        MemorySize?: number;
        Environment?: { Variables?: Record<string, unknown> };
      };
    }>;
    const meFn = functions.find(
      (fn) =>
        fn.Properties.Timeout === 29 &&
        fn.Properties.Environment?.Variables?.SUPERWALL_SECRET_ARN,
    );
    expect(meFn).toBeDefined();
    expect(meFn?.Properties.Environment?.Variables).toEqual(
      expect.objectContaining({
        TABLE_NAME: expect.anything(),
        MEDIA_BUCKET_NAME: expect.anything(),
        SUPERWALL_SECRET_ARN: expect.anything(),
        FIREBASE_ADMIN_SECRET_ARN: expect.anything(),
      }),
    );
    expect(meFn?.Properties.MemorySize).toBe(512);
    expect(meFn?.Properties.Environment?.Variables).not.toHaveProperty(
      'SUPERWALL_WEBHOOK_SECRET',
    );

    expect(actionsFor('secretsmanager:')).toEqual(
      expect.arrayContaining(['secretsmanager:GetSecretValue']),
    );
  });

  test('WARDROBE-47 try-on secret, queue, DLQ, and worker follow the Phase-2 pattern', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/gemini-try-on',
    });
    template.hasOutput('GeminiTryOnSecretName', {
      Description:
        'Secrets Manager secret for Gemini try-on credentials (API key, optional model/endpoint)',
    });
    template.hasOutput('OutfitRenderQueueUrl', {
      Description: 'Outfit try-on / render queue URL',
    });

    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-outfit-render-dev',
      VisibilityTimeout: 120,
      MessageRetentionPeriod: 345600,
      ReceiveMessageWaitTimeSeconds: 20,
      SqsManagedSseEnabled: true,
      RedrivePolicy: {
        maxReceiveCount: 3,
        deadLetterTargetArn: {
          'Fn::GetAtt': [Match.stringLikeRegexp('OutfitRenderDlq'), 'Arn'],
        },
      },
    });
    template.hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'wardrobe-outfit-render-dlq-dev',
      VisibilityTimeout: 120,
      MessageRetentionPeriod: 1209600,
      SqsManagedSseEnabled: true,
      RedrivePolicy: Match.absent(),
    });

    template.hasResourceProperties('AWS::CloudWatch::Alarm', {
      AlarmName: 'wardrobe-outfit-render-dlq-dev',
      Threshold: 1,
    });

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).toContain('GEMINI_TRY_ON_SECRET_ARN');
    expect(synthesized).not.toMatch(/sk-[A-Za-z0-9]{20,}/);
    expect(synthesized).not.toMatch(/AIza[0-9A-Za-z_-]{35}/);
  });

  test('item delete-render route is owner-auth on ItemsFn (WARDROBE-149)', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;

    const route = routes.find(
      (candidate) =>
        candidate.Properties.RouteKey ===
        'DELETE /wardrobes/{wardrobeId}/items/{itemId}/renders',
    );
    expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
  });

  test('delete-render route is owner-auth on OutfitsFn (WARDROBE-149)', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;

    const route = routes.find(
      (candidate) =>
        candidate.Properties.RouteKey ===
        'DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders',
    );
    expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
  });

  test('OutfitsFn can delete Virtual Try On render objects (WARDROBE-149)', () => {
    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
          }>;
        };
      };
    };

    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const s3 = policies
      .filter((policy) => JSON.stringify(policy).includes('OutfitsFn'))
      .flatMap((policy) =>
        policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
          const actions = statement.Action;
          const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
          return list.filter((action) => action.startsWith('s3:'));
        }),
      );

    expect(s3.some((action) => action.startsWith('s3:Get'))).toBe(true);
    expect(
      s3.some(
        (action) => action === 's3:DeleteObject' || action === 's3:DeleteObject*',
      ),
    ).toBe(true);
    expect(s3).not.toContain('s3:*');
  });

  test('worn-on routes are owner-auth on OutfitsFn (WARDROBE-120)', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;

    for (const routeKey of [
      'GET /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on',
      'POST /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on',
      'DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}',
      'GET /wardrobes/{wardrobeId}/worn-on',
    ]) {
      const route = routes.find((candidate) => candidate.Properties.RouteKey === routeKey);
      expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
    }
  });

  test('protected routes use the Firebase Lambda authorizer; /health stays public', () => {
    template.hasResourceProperties('AWS::ApiGatewayV2::Authorizer', {
      Name: 'firebase-dev',
      AuthorizerType: 'REQUEST',
      IdentitySource: ['$request.header.Authorization'],
    });

    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;

    const health = routes.find((route) => route.Properties.RouteKey === 'GET /health');
    expect(health?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');

    const publicShare = routes.find(
      (route) => route.Properties.RouteKey === 'GET /public/shares/{token}',
    );
    expect(publicShare).toBeDefined();
    expect(publicShare?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');

    const stripeWebhook = routes.find(
      (route) => route.Properties.RouteKey === 'POST /billing/stripe-webhook',
    );
    expect(stripeWebhook).toBeDefined();
    expect(stripeWebhook?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');

    const billingPlans = routes.find(
      (route) => route.Properties.RouteKey === 'GET /billing/plans',
    );
    expect(billingPlans).toBeDefined();
    expect(billingPlans?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');

    const supportUpload = routes.find(
      (route) => route.Properties.RouteKey === 'POST /support/upload-url',
    );
    expect(supportUpload).toBeDefined();
    expect(supportUpload?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');
    expect(supportUpload?.Properties).not.toHaveProperty('AuthorizerId');

    const supportFeedback = routes.find(
      (route) => route.Properties.RouteKey === 'POST /support/feedback',
    );
    expect(supportFeedback).toBeDefined();
    expect(supportFeedback?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');
    expect(supportFeedback?.Properties).not.toHaveProperty('AuthorizerId');
    template.hasResourceProperties('AWS::ApiGatewayV2::Stage', {
      RouteSettings: {
        'GET /billing/plans': {
          ThrottlingRateLimit: BILLING_PLANS_THROTTLE_RATE_LIMIT,
          ThrottlingBurstLimit: BILLING_PLANS_THROTTLE_BURST_LIMIT,
        },
      },
    });

    for (const routeKey of [
      'GET /wardrobes',
      'POST /wardrobes',
      'GET /wardrobes/{wardrobeId}',
      'PATCH /wardrobes/{wardrobeId}',
      'DELETE /wardrobes/{wardrobeId}',
      'POST /uploads',
      'POST /wishlist/uploads',
      'GET /wishlist',
      'POST /wishlist',
      'GET /wishlist/{wishId}',
      'PATCH /wishlist/{wishId}',
      'PUT /wishlist/{wishId}/images',
      'DELETE /wishlist/{wishId}',
      'GET /wishlist/{wishId}/shopping-links',
      'POST /wishlist/{wishId}/acquire',
      'GET /wishlist/{wishId}/render',
      'POST /wishlist/{wishId}/render',
      'DELETE /wishlist/{wishId}/renders',
      'POST /try-on',
      'GET /wardrobes/{wardrobeId}/items',
      'POST /wardrobes/{wardrobeId}/items',
      'GET /wardrobes/{wardrobeId}/items/{itemId}',
      'PATCH /wardrobes/{wardrobeId}/items/{itemId}',
      'PUT /wardrobes/{wardrobeId}/items/{itemId}/images',
      'DELETE /wardrobes/{wardrobeId}/items/{itemId}',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/reprocess',
      'GET /wardrobes/{wardrobeId}/items/{itemId}/render',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/render',
      'DELETE /wardrobes/{wardrobeId}/items/{itemId}/renders',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/move',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/copy',
      'POST /wardrobes/{wardrobeId}/items/{itemId}/share',
      'GET /items/{itemId}',
      'GET /wardrobes/{wardrobeId}/outfits',
      'GET /outfits',
      'POST /wardrobes/{wardrobeId}/outfits',
      'GET /wardrobes/{wardrobeId}/outfits/{outfitId}',
      'PATCH /wardrobes/{wardrobeId}/outfits/{outfitId}',
      'DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}',
      'GET /wardrobes/{wardrobeId}/outfits/{outfitId}/render',
      'POST /wardrobes/{wardrobeId}/outfits/{outfitId}/render',
      'DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/renders',
      'GET /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on',
      'POST /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on',
      'DELETE /wardrobes/{wardrobeId}/outfits/{outfitId}/worn-on/{date}',
      'GET /wardrobes/{wardrobeId}/worn-on',
      'POST /wardrobes/{wardrobeId}/outfits/{outfitId}/share',
      'DELETE /shares/{token}',
      'GET /wardrobes/{wardrobeId}/recommendations',
      'GET /me',
      'PATCH /me',
      'DELETE /me',
      'DELETE /me/content',
      'POST /billing/checkout-session',
      'POST /billing/portal-session',
      'GET /me/events',
      'POST /me/events/ack',
      'POST /me/events/{eventId}/ack',
      'PUT /me/devices',
      'DELETE /me/devices/{deviceId}',
      'GET /ai-profiles',
      'POST /ai-profiles',
      'GET /ai-profiles/models',
      'GET /ai-profiles/{aiProfileId}',
      'PATCH /ai-profiles/{aiProfileId}',
      'DELETE /ai-profiles/{aiProfileId}',
      'POST /ai-profiles/{aiProfileId}/uploads',
      'POST /ai-profiles/{aiProfileId}/reference-images',
      'DELETE /ai-profiles/{aiProfileId}/reference-images',
      'PATCH /ai-profiles/{aiProfileId}/reference-images/main',
    ]) {
      const route = routes.find((candidate) => candidate.Properties.RouteKey === routeKey);
      expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
    }
  });

  test('WARDROBE-126 share routes: create/revoke owner-auth, preview public', () => {
    const routes = Object.values(
      template.findResources('AWS::ApiGatewayV2::Route'),
    ) as Array<{
      Properties: { RouteKey: string; AuthorizationType?: string };
    }>;

    for (const routeKey of [
      'POST /wardrobes/{wardrobeId}/items/{itemId}/share',
      'POST /wardrobes/{wardrobeId}/outfits/{outfitId}/share',
      'DELETE /shares/{token}',
    ]) {
      const route = routes.find((candidate) => candidate.Properties.RouteKey === routeKey);
      expect(route?.Properties.AuthorizationType).toBe('CUSTOM');
    }

    const preview = routes.find(
      (candidate) => candidate.Properties.RouteKey === 'GET /public/shares/{token}',
    );
    expect(preview?.Properties.AuthorizationType ?? 'NONE').toBe('NONE');

    type PolicyResource = {
      Properties: {
        PolicyDocument: {
          Statement: Array<{
            Action?: string | string[];
          }>;
        };
      };
    };
    const policies = Object.values(
      template.findResources('AWS::IAM::Policy'),
    ) as PolicyResource[];
    const actionsFor = (prefix: string): string[] =>
      policies
        .filter((policy) => JSON.stringify(policy).includes('SharesFn'))
        .flatMap((policy) =>
          policy.Properties.PolicyDocument.Statement.flatMap((statement) => {
            const actions = statement.Action;
            const list = Array.isArray(actions) ? actions : actions ? [actions] : [];
            return list.filter((action) => action.startsWith(prefix));
          }),
        );

    expect(actionsFor('dynamodb:')).toEqual(
      expect.arrayContaining([
        'dynamodb:GetItem',
        'dynamodb:PutItem',
        'dynamodb:UpdateItem',
        'dynamodb:Query',
      ]),
    );
    expect(actionsFor('s3:').some((action) => action.startsWith('s3:Get'))).toBe(
      true,
    );
    expect(actionsFor('sqs:')).toEqual([]);
  });

  test('WARDROBE-114 job-done inbox routes and optional FCM secret', () => {
    template.hasResourceProperties('AWS::SecretsManager::Secret', {
      Name: 'wardrobe/dev/firebase-fcm',
    });
    template.hasOutput('FirebaseFcmSecretName', {
      Description: Match.stringLikeRegexp('FCM'),
    });

    const synthesized = JSON.stringify(template.toJSON());
    expect(synthesized).toContain('FIREBASE_FCM_SECRET_ARN');
    expect(synthesized).not.toMatch(/-----BEGIN PRIVATE KEY-----/);
    expect(synthesized).not.toMatch(/"private_key":\s*"-----BEGIN/);
  });

  test('HTTP API stage RouteSettings keys match Route RouteKeys and DependsOn those routes (WARDROBE-214)', () => {
    expectStageRouteSettingsBoundToRoutes(template);
  });
});

type CfnTemplateResource = {
  Properties?: Record<string, unknown>;
  DependsOn?: string | string[];
};

function cfnDependsOn(resource: CfnTemplateResource): string[] {
  const dep = resource.DependsOn;
  if (!dep) {
    return [];
  }
  return Array.isArray(dep) ? dep : [dep];
}

/**
 * Every AWS::ApiGatewayV2::Stage RouteSettings key must be an existing
 * AWS::ApiGatewayV2::Route RouteKey, and the stage must DependsOn that route
 * so CloudFormation cannot update throttles before the route exists.
 */
function expectStageRouteSettingsBoundToRoutes(template: Template): void {
  const routes = template.findResources('AWS::ApiGatewayV2::Route') as Record<
    string,
    CfnTemplateResource
  >;
  const stages = template.findResources('AWS::ApiGatewayV2::Stage') as Record<
    string,
    CfnTemplateResource
  >;

  const routeIdByKey = new Map<string, string>();
  for (const [logicalId, route] of Object.entries(routes)) {
    const routeKey = route.Properties?.RouteKey;
    if (typeof routeKey === 'string') {
      routeIdByKey.set(routeKey, logicalId);
    }
  }

  expect(Object.keys(stages).length).toBeGreaterThan(0);

  let routeSettingsCount = 0;
  for (const stage of Object.values(stages)) {
    const settings = (stage.Properties?.RouteSettings ?? {}) as Record<
      string,
      unknown
    >;
    const deps = cfnDependsOn(stage);
    for (const routeKey of Object.keys(settings)) {
      routeSettingsCount += 1;
      const routeId = routeIdByKey.get(routeKey);
      expect(routeId).toBeDefined();
      expect(deps).toContain(routeId);
    }
  }

  expect(routeSettingsCount).toBeGreaterThan(0);
  expect(routeIdByKey.has('GET /billing/plans')).toBe(true);
}
