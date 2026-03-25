import {
  ClobClient,
  ApiKeyCreds,
  Side,
  OrderType,
} from "@polymarket/clob-client";
import { ethers } from "ethers";
import { Config } from "./config";
import { DetectedTrade } from "./monitor";

export class Trader {
  private readonly config: Config;
  private client!: ClobClient;
  // Prevent double-execution of the same trade across both detection paths
  private readonly executingTradeIds = new Set<string>();

  constructor(config: Config) {
    this.config = config;
  }

  async init(): Promise<void> {
    const wallet = new ethers.Wallet(this.config.privateKey);
    const creds: ApiKeyCreds = {
      key: this.config.apiKey,
      secret: this.config.apiSecret,
      passphrase: this.config.apiPassphrase,
    };
    this.client = new ClobClient(
      this.config.clobApiUrl,
      this.config.chainId,
      wallet,
      creds
    );
    // Verify connectivity — throws if credentials are invalid
    await this.client.getOk();
    console.log(`[Trader] CLOB client initialised (chain=${this.config.chainId})`);
  }

  async copyTrade(trade: DetectedTrade): Promise<void> {
    // Deduplication: both polling and WebSocket paths may fire for the same trade
    if (this.executingTradeIds.has(trade.tradeId)) return;
    this.executingTradeIds.add(trade.tradeId);
    // Clean up after 60 s to prevent unbounded growth
    setTimeout(() => this.executingTradeIds.delete(trade.tradeId), 60_000);

    const copiedSize = this.calculateSize(trade.size);
    if (copiedSize < this.config.minOrderSizeUsdc) {
      console.log(
        `[Trader] Skipping trade ${trade.tradeId} — copied size ${copiedSize.toFixed(4)} < min ${this.config.minOrderSizeUsdc}`
      );
      return;
    }

    const side = trade.side === "BUY" ? Side.BUY : Side.SELL;

    try {
      // Get live best price from the orderbook for the freshest execution
      const price = await this.getBestPrice(trade.tokenId, side);
      if (price === null) {
        console.warn(`[Trader] No liquidity for token ${trade.tokenId}, skipping`);
        return;
      }

      const order = await this.client.createOrder({
        tokenID: trade.tokenId,
        price,
        size: copiedSize,
        side,
      });

      const result = await this.client.postOrder(order, OrderType.FOK);

      console.log(
        `[Trader] Order placed | ${trade.side} ${copiedSize.toFixed(4)} @ ${price} | result:`,
        result?.status ?? result
      );
    } catch (err) {
      // Log error but never crash the bot
      console.error(
        `[Trader] Failed to copy trade ${trade.tradeId}:`,
        (err as Error).message
      );
    }
  }

  private calculateSize(originalSize: number): number {
    const scaled = (originalSize * this.config.copyRatioPct) / 100;
    return Math.min(scaled, this.config.maxBetSizeUsdc);
  }

  private async getBestPrice(
    tokenId: string,
    side: Side
  ): Promise<number | null> {
    try {
      const book = await this.client.getOrderBook(tokenId);
      if (!book) return null;

      if (side === Side.BUY) {
        // To buy: take the best ask (lowest offer)
        const asks: { price: string; size: string }[] = book.asks ?? [];
        if (asks.length === 0) return null;
        const sorted = asks
          .map((a) => parseFloat(a.price))
          .filter((p) => p > 0)
          .sort((a, b) => a - b);
        return sorted[0] ?? null;
      } else {
        // To sell: take the best bid (highest bid)
        const bids: { price: string; size: string }[] = book.bids ?? [];
        if (bids.length === 0) return null;
        const sorted = bids
          .map((b) => parseFloat(b.price))
          .filter((p) => p > 0)
          .sort((a, b) => b - a);
        return sorted[0] ?? null;
      }
    } catch (err) {
      console.warn(`[Trader] getOrderBook failed for ${tokenId}:`, (err as Error).message);
      // Fall back to trade's detected price
      return null;
    }
  }
}
