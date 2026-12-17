/** Typed access to environment configuration, validated at boot. */
export interface AppConfig {
  appUrl: string;
  apiUrl: string;
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  tokenEncryptionKey: string;
  meta: { appId: string; appSecret: string };
  google: { clientId: string; clientSecret: string };
  tiktok: { clientKey: string; clientSecret: string };
  paypal: { clientId: string; clientSecret: string; base: string };
  payway: { merchantId: string; apiKey: string; base: string };
  redisUrl: string;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.startsWith("replace-")) {
    throw new Error(`Missing or placeholder environment variable: ${name}`);
  }
  return v;
}

export function loadConfig(): AppConfig {
  return {
    appUrl: process.env.APP_URL ?? "http://localhost:3000",
    apiUrl: process.env.API_URL ?? "http://localhost:4000",
    jwtAccessSecret: required("JWT_ACCESS_SECRET"),
    jwtRefreshSecret: required("JWT_REFRESH_SECRET"),
    tokenEncryptionKey: required("TOKEN_ENCRYPTION_KEY"),
    meta: {
      appId: process.env.META_APP_ID ?? "",
      appSecret: process.env.META_APP_SECRET ?? "",
    },
    google: {
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
    },
    tiktok: {
      clientKey: process.env.TIKTOK_CLIENT_KEY ?? "",
      clientSecret: process.env.TIKTOK_CLIENT_SECRET ?? "",
    },
    paypal: {
      clientId: process.env.PAYPAL_CLIENT_ID ?? "",
      clientSecret: process.env.PAYPAL_CLIENT_SECRET ?? "",
      base: process.env.PAYPAL_BASE_URL ?? "https://api-m.sandbox.paypal.com",
    },
    payway: {
      merchantId: process.env.PAYWAY_MERCHANT_ID ?? "",
      apiKey: process.env.PAYWAY_API_KEY ?? "",
      base: process.env.PAYWAY_BASE_URL ?? "https://checkout-sandbox.payway.com.kh",
    },
    redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  };
}
