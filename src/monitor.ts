import { EventEmitter } from "events";
import fetch from "node-fetch";
import WebSocket from "ws";
import { Config } from "./config";

export interface DetectedTrade {
  tradeId: string;
  maker: string;
  tokenId: string;
  conditionId: string;
  side: "BUY" | "SELL";
  price: number;
  size: number;
  outcomeIndex: number;
  detectedAt: number;
}

interface ActivityItem {
  id: string;
  maker_address?: string;
  proxy_wallet?: string;
  asset_id?: string;
  condition_id?: string;
  side?: string;
  price?: string | number;
  size?: string | number;
  outcome_index?: number;
  type?: string;
  transaction_hash?: string;
  timestamp?: string | number;
}

export interface TradeMonitorEvents {
  newTrade: (trade: DetectedTrade) => void;
  error: (err: Error) => void;
}

// Bounded LRU-style set for seen trade IDs — prevents unbounded memory growth
class BoundedSet {
  private set = new Set<string>();
  private queue: string[] = [];
  private readonly maxSize: number;

  constructor(maxSize = 10_000) {
    this.maxSize = maxSize;
  }

  has(id: string): boolean {
    return this.set.has(id);
  }

  add(id: string): void {
    if (this.set.has(id)) return;
    if (this.queue.length >= this.maxSize) {
      const oldest = this.queue.shift()!;
      this.set.delete(oldest);
    }
    this.set.add(id);
    this.queue.push(id);
  }
}

const WS_RTDS_URL = "wss://ws-subscriptions-clob.polymarket.com/ws/market";
const POLYMARKET_RTDS_WS = "wss://api.polymarket.com/ws";

export class TradeMonitor extends EventEmitter {
  private readonly config: Config;
  private readonly seenTradeIds = new BoundedSet(10_000);
  private readonly walletSet: Set<string>;
  private pollTimers: ReturnType<typeof setInterval>[] = [];
  private wsClient: WebSocket | null = null;
  private wsAlive = false;
  private stopped = false;

  constructor(config: Config) {
    super();
    this.config = config;
    this.walletSet = new Set(config.targetWallets.map((w) => w.toLowerCase()));
  }

  start(): void {
    console.log(
      `[Monitor] Starting — watching ${this.config.targetWallets.length} wallet(s)`
    );
    this.startPolling();
    this.startWebSocket();
  }

  stop(): void {
    this.stopped = true;
    this.pollTimers.forEach((t) => clearInterval(t));
    this.pollTimers = [];
    if (this.wsClient) {
      this.wsClient.terminate();
      this.wsClient = null;
    }
  }

  // ─── Polling path (primary) ────────────────────────────────────────────────

  private startPolling(): void {
    for (const wallet of this.config.targetWallets) {
      const timer = setInterval(
        () => this.pollWallet(wallet),
        this.config.pollIntervalMs
      );
      this.pollTimers.push(timer);
      // Kick off immediately without waiting for first interval
      void this.pollWallet(wallet);
    }
  }

  private async pollWallet(wallet: string): Promise<void> {
    if (this.stopped) return;
    try {
      const url = `${this.config.dataApiUrl}/activity?user=${wallet}&limit=20`;
      const res = await fetch(url, { timeout: 5000 } as Parameters<typeof fetch>[1]);
      if (!res.ok) {
        console.warn(`[Monitor] Data API ${res.status} for ${wallet}`);
        return;
      }
      const data = (await res.json()) as ActivityItem[];
      if (!Array.isArray(data)) return;

      for (const item of data) {
        this.processActivityItem(item);
      }
    } catch (err) {
      // Swallow per-wallet poll errors; emit general error for visibility
      this.emit("error", new Error(`Poll error for ${wallet}: ${err}`));
    }
  }

  // ─── WebSocket path (secondary) ───────────────────────────────────────────

  private startWebSocket(): void {
    this.connectWs();
  }

  private connectWs(): void {
    if (this.stopped) return;
    try {
      const ws = new WebSocket(POLYMARKET_RTDS_WS, {
        handshakeTimeout: 10_000,
      });
      this.wsClient = ws;

      ws.on("open", () => {
        console.log("[Monitor] WebSocket connected");
        this.wsAlive = true;
        // Subscribe to global activity/trades topic — we filter by wallet locally
        ws.send(
          JSON.stringify({
            subscriptions: [
              {
                topic: "activity",
                type: "trades",
              },
            ],
          })
        );
      });

      ws.on("message", (raw: Buffer | string) => {
        try {
          const text = raw.toString();
          const msg = JSON.parse(text);
          this.handleWsMessage(msg);
        } catch {
          // ignore malformed messages
        }
      });

      ws.on("ping", () => ws.pong());

      ws.on("close", () => {
        console.warn("[Monitor] WebSocket closed — reconnecting…");
        this.wsAlive = false;
        this.scheduleWsReconnect();
      });

      ws.on("error", (err) => {
        console.error("[Monitor] WebSocket error:", err.message);
        this.emit("error", err);
        ws.terminate();
      });
    } catch (err) {
      console.error("[Monitor] Failed to open WebSocket:", err);
      this.scheduleWsReconnect();
    }
  }

  private scheduleWsReconnect(): void {
    if (this.stopped) return;
    setTimeout(() => this.connectWs(), this.config.wsReconnectDelayMs);
  }

  private handleWsMessage(msg: unknown): void {
    if (!msg || typeof msg !== "object") return;
    const m = msg as Record<string, unknown>;

    // Real-time-data-client format: { topic, type, payload }
    if (m["topic"] === "activity" && m["type"] === "trades" && m["payload"]) {
      const item = m["payload"] as ActivityItem;
      this.processActivityItem(item);
      return;
    }

    // Array of items
    if (Array.isArray(msg)) {
      for (const item of msg as ActivityItem[]) {
        this.processActivityItem(item);
      }
    }
  }

  // ─── Shared processing ─────────────────────────────────────────────────────

  private processActivityItem(item: ActivityItem): void {
    if (!item || typeof item !== "object") return;

    // Must be a trade
    if (item.type && item.type !== "trade" && item.type !== "TRADE") return;

    const maker = (
      item.maker_address ??
      item.proxy_wallet ??
      ""
    ).toLowerCase();

    if (!this.walletSet.has(maker)) return;

    const tradeId = item.id ?? item.transaction_hash ?? "";
    if (!tradeId) return;
    if (this.seenTradeIds.has(tradeId)) return;
    this.seenTradeIds.add(tradeId);

    const side = this.parseSide(item.side ?? "");
    if (!side) return;

    const tokenId = item.asset_id ?? "";
    const conditionId = item.condition_id ?? "";
    if (!tokenId && !conditionId) return;

    const price = parseFloat(String(item.price ?? "0"));
    const size = parseFloat(String(item.size ?? "0"));
    if (size <= 0) return;

    const trade: DetectedTrade = {
      tradeId,
      maker,
      tokenId,
      conditionId,
      side,
      price,
      size,
      outcomeIndex: item.outcome_index ?? 0,
      detectedAt: Date.now(),
    };

    console.log(
      `[Monitor] New trade from ${maker.slice(0, 8)}… | ${side} ${size} @ ${price} | token=${tokenId.slice(0, 12)}…`
    );
    this.emit("newTrade", trade);
  }

  private parseSide(raw: string): "BUY" | "SELL" | null {
    const s = raw.toUpperCase();
    if (s === "BUY") return "BUY";
    if (s === "SELL") return "SELL";
    return null;
  }
}
