import { loadConfig } from "./config";
import { CopyBot } from "./copybot";

async function main(): Promise<void> {
  console.log("=== Polymarket Copy Trading Bot ===");

  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error("[Startup] Configuration error:", (err as Error).message);
    console.error(
      "Copy .env.example to .env and fill in your credentials / target wallets."
    );
    process.exit(1);
  }

  console.log(`[Startup] Target wallets (${config.targetWallets.length}):`);
  for (const w of config.targetWallets) {
    console.log(`  • ${w}`);
  }
  console.log(
    `[Startup] Risk: max=${config.maxBetSizeUsdc} USDC  ratio=${config.copyRatioPct}%  poll=${config.pollIntervalMs}ms`
  );

  const bot = new CopyBot(config);
  await bot.start();
}

main().catch((err) => {
  console.error("[Fatal]", err);
  process.exit(1);
});
