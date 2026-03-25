import * as dotenv from "dotenv";
dotenv.config();

export interface Config {
  // Bot credentials
  privateKey: string;
  apiKey: string;
  apiSecret: string;
  apiPassphrase: string;
  chainId: number;
  clobApiUrl: string;

  // Wallets to copy-trade
  targetWallets: string[];

  // Risk controls
  maxBetSizeUsdc: number;
  copyRatioPct: number;
  minOrderSizeUsdc: number;

  // Monitor settings
  pollIntervalMs: number;
  dataApiUrl: string;
  wsReconnectDelayMs: number;
}

function requireEnv(name: string): string {
  const val = process.env[name];
  if (!val) throw new Error(`Missing required env var: ${name}`);
  return val;
}

function optionalEnv(name: string, defaultVal: string): string {
  return process.env[name] ?? defaultVal;
}

export function loadConfig(): Config {
  const rawWallets = requireEnv("TARGET_WALLETS");
  const targetWallets = rawWallets
    .split(",")
    .map((w) => w.trim().toLowerCase())
    .filter(Boolean);

  if (targetWallets.length === 0) {
    throw new Error("TARGET_WALLETS must contain at least one wallet address");
  }

  const config: Config = {
    privateKey: requireEnv("PRIVATE_KEY"),
    apiKey: requireEnv("API_KEY"),
    apiSecret: requireEnv("API_SECRET"),
    apiPassphrase: requireEnv("API_PASSPHRASE"),
    chainId: parseInt(optionalEnv("CHAIN_ID", "137"), 10),
    clobApiUrl: optionalEnv("CLOB_API_URL", "https://clob.polymarket.com"),
    targetWallets,
    maxBetSizeUsdc: parseFloat(optionalEnv("MAX_BET_SIZE_USDC", "10")),
    copyRatioPct: parseFloat(optionalEnv("COPY_RATIO_PERCENT", "10")),
    minOrderSizeUsdc: parseFloat(optionalEnv("MIN_ORDER_SIZE_USDC", "1")),
    pollIntervalMs: parseInt(optionalEnv("POLL_INTERVAL_MS", "250"), 10),
    dataApiUrl: optionalEnv("DATA_API_URL", "https://data-api.polymarket.com"),
    wsReconnectDelayMs: parseInt(
      optionalEnv("WS_RECONNECT_DELAY_MS", "2000"),
      10
    ),
  };

  // Validate numeric ranges
  if (config.maxBetSizeUsdc <= 0)
    throw new Error("MAX_BET_SIZE_USDC must be > 0");
  if (config.copyRatioPct <= 0 || config.copyRatioPct > 100)
    throw new Error("COPY_RATIO_PERCENT must be between 1 and 100");
  if (config.pollIntervalMs < 100)
    throw new Error("POLL_INTERVAL_MS must be >= 100");

  return config;
}
