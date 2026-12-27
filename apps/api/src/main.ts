import * as dotenv from 'dotenv';
import * as path from 'path';

// Guarantee environment variables are loaded regardless of process.cwd()
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), 'apps/api/.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { AppModule } from './app.module';
import helmet from 'helmet';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import { GlobalExceptionFilter } from './common/filters/global-exception.filter';
import { ResponseInterceptor } from './common/interceptors/response.interceptor';
import { MetricsInterceptor } from './common/interceptors/metrics.interceptor';

// DEVOPS-002 / DEVOPS-003: Fail-closed JWT secret bootstrap guard.
// Prevents the application from starting in production with insecure secrets.
const KNOWN_DEFAULT_JWT_SECRETS = [
  'JEST_POLICY_SUPER_SECRET_KEY_CHANGE_IN_PRODUCTION_2026',
  'JEST_POLICY_REFRESH_SECRET_KEY_CHANGE_IN_PRODUCTION_2026',
  'secret',
  'changeme',
  'your-secret-key',
];

function validateJwtSecrets(): void {
  const isProduction = process.env.NODE_ENV === 'production';
  const jwtSecret = process.env.JWT_SECRET;
  const jwtRefreshSecret = process.env.JWT_REFRESH_SECRET;

  if (!jwtSecret || !jwtRefreshSecret) {
    throw new Error(
      'CRITICAL: JWT_SECRET and JWT_REFRESH_SECRET must be set in environment variables.',
    );
  }

  if (isProduction) {
    const isPlaceholder = (secret: string) => {
      const lower = secret.toLowerCase();
      return (
        KNOWN_DEFAULT_JWT_SECRETS.includes(secret) ||
        lower.includes('change_me') ||
        lower.includes('changeme') ||
        lower.includes('placeholder')
      );
    };

    if (isPlaceholder(jwtSecret)) {
      throw new Error(
        'CRITICAL: JWT_SECRET is set to a known default/placeholder value. ' +
          'This is forbidden in production. Set a strong, unique secret.',
      );
    }
    if (isPlaceholder(jwtRefreshSecret)) {
      throw new Error(
        'CRITICAL: JWT_REFRESH_SECRET is set to a known default/placeholder value. ' +
          'This is forbidden in production. Set a strong, unique secret.',
      );
    }
    if (jwtSecret.length < 32) {
      throw new Error(
        `CRITICAL: JWT_SECRET must be at least 32 characters in production (got ${jwtSecret.length}).`,
      );
    }
    if (jwtRefreshSecret.length < 32) {
      throw new Error(
        `CRITICAL: JWT_REFRESH_SECRET must be at least 32 characters in production (got ${jwtRefreshSecret.length}).`,
      );
    }
  }
}

async function bootstrap() {
  validateJwtSecrets();

  // SEC-001: PII encryption key is mandatory — no fallback allowed.
  if (
    !process.env.PII_ENCRYPTION_KEY ||
    process.env.PII_ENCRYPTION_KEY.length < 32
  ) {
    throw new Error(
      'CRITICAL: PII_ENCRYPTION_KEY must be set and at least 32 characters. Application cannot start without it.',
    );
  }

  const app = await NestFactory.create(AppModule, { rawBody: true });
  app.enableShutdownHooks();

  // Trust Nginx Proxy to correctly parse X-Forwarded-For for IP rate limiting
  app.getHttpAdapter().getInstance().set('trust proxy', 1);

  // 0. Cookie Parser — MUST be registered before any route handlers
  //    so req.cookies is populated for the JWT cookieExtractor strategy.
  app.use(cookieParser());

  // 1. Security Headers
  app.use(helmet());

  // 2. Dynamic CORS Configuration (Supports local dev on 3000, 3001, 3002, 3003)
  const isDev = process.env.NODE_ENV !== 'production';
  const allowedOrigins = process.env.ALLOWED_ORIGINS
    ? process.env.ALLOWED_ORIGINS.split(',').map((o) => o.trim())
    : isDev
      ? [
          'http://localhost:3000',
          'http://localhost:3001',
          'http://localhost:3002',
          'http://localhost:3003',
        ]
      : [];

  app.enableCors({
    origin: (origin, callback) => {
      // No origin = server-to-server, webhook, CLI, monitoring, native app.
      // These are NOT cross-site browser requests. CORS is a browser mechanism only.
      // Authentication (JWT + RBAC) handles authorization for all non-browser clients.
      if (!origin) return callback(null, true);

      if (
        allowedOrigins.includes(origin) ||
        (isDev && origin.startsWith('http://localhost:'))
      ) {
        callback(null, true);
      } else {
        callback(new Error(`Origin ${origin} not allowed by CORS`));
      }
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    allowedHeaders:
      'Content-Type,Accept,Authorization,X-Requested-With,X-CSRF-Token,x-csrf-token,X-Idempotency-Key,X-Correlation-ID,x-correlation-id',
    credentials: true,
  });

  // 3. Global Prefix and Versioning
  app.setGlobalPrefix('api/v1');

  // 4. Global Validation — enables all class-validator decorators across every DTO.
  //    whitelist: strips unknown fields so attackers cannot inject extra properties.
  //    forbidNonWhitelisted: rejects requests with unknown fields (400 not 200).
  //    transform: auto-coerces @Query() strings to typed values (numbers, booleans, enums).
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: {
        enableImplicitConversion: true,
      },
    }),
  );

  // 5. Global Exception Filter — catches ALL unhandled exceptions.
  //    Prevents Prisma internals, stack traces, and DB schema details
  //    from leaking to clients. Normalises all error responses.
  app.useGlobalFilters(new GlobalExceptionFilter());

  // 6. Global Response Interceptor — wraps every successful response
  //    in a consistent { success, data, meta } envelope.
  app.useGlobalInterceptors(new ResponseInterceptor());
  app.useGlobalInterceptors(new MetricsInterceptor());

  // 7. API Documentation (Swagger)
  if (
    process.env.NODE_ENV !== 'production' ||
    process.env.ENABLE_SWAGGER === 'true'
  ) {
    const config = new DocumentBuilder()
      .setTitle('JEST Policy CRM API')
      .setDescription('The API documentation for the enterprise insurance CRM')
      .setVersion('1.0')
      .addBearerAuth()
      .build();

    const document = SwaggerModule.createDocument(app, config);
    SwaggerModule.setup('api/docs', app, document);
  }

  app.enableShutdownHooks();

  const port = process.env.PORT || 4000;
  await app.listen(port, '0.0.0.0');
  console.log(
    `[NestJS API] Server listening on http://localhost:${port}/api/v1`,
  );
}
bootstrap();
