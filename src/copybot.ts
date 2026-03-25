import { Config } from "./config";
import { TradeMonitor, DetectedTrade } from "./monitor";
import { Trader } from "./trader";

export class CopyBot {
  private readonly monitor: TradeMonitor;
  private readonly trader: Trader;
  private running = false;

  constructor(config: Config) {
    this.monitor = new TradeMonitor(config);
    this.trader = new Trader(config);
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    await this.trader.init();

    // Wire monitor events → trader
    this.monitor.on("newTrade", (trade: DetectedTrade) => {
      // Fire and forget — do not await so monitor is never blocked
      void this.trader.copyTrade(trade).catch((err) => {
        console.error("[CopyBot] Unexpected trader error:", err);
      });
    });

    this.monitor.on("error", (err: Error) => {
      console.error("[CopyBot] Monitor error:", err.message);
    });

    // Graceful shutdown
    const shutdown = () => {
      if (!this.running) return;
      console.log("\n[CopyBot] Shutting down…");
      this.stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);

    this.monitor.start();
    console.log("[CopyBot] Running. Press Ctrl+C to stop.");
  }

  stop(): void {
    this.running = false;
    this.monitor.stop();
  }
}
