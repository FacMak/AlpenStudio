/** Desktop wrapper around the engine's local bridge (MCP + host-plugin REST API). */
import { randomBytes } from 'node:crypto';
import type { Engine } from '@alpenstudio/engine/service/engine.ts';
import { BridgeServer, type Handoff } from '@alpenstudio/engine/bridge/http.ts';

export interface HostBridgeOptions {
  port: number;
  mcpEnabled: boolean;
  allowWrite: boolean;
  token: string;
  version: string;
  onLog: (m: string) => void;
  onHandoff: (h: Handoff) => void;
}

export function newBridgeToken(): string {
  return randomBytes(24).toString('base64url');
}

export class HostBridge {
  private srv: BridgeServer;
  constructor(engine: Engine, o: HostBridgeOptions) {
    this.srv = new BridgeServer(engine, { port: o.port, token: o.token, mcpEnabled: o.mcpEnabled, allowWrite: o.allowWrite, version: o.version, onLog: o.onLog });
    this.srv.on('handoff', o.onHandoff);
  }
  start(): Promise<void> { return this.srv.start(); }
  stop(): Promise<void> { return this.srv.stop(); }
  status() { return this.srv.status(); }
  handoffs(): Handoff[] { return [...this.srv.handoffs.values()].sort((a, b) => b.createdUtcMs - a.createdUtcMs); }
  completeHandoff(token: string, preset: Record<string, unknown>): Handoff { return this.srv.completeHandoff(token, preset); }
}
