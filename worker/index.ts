// PANAME multiplayer relay: one Durable Object per room, WebSocket hibernation.
// The server is a thin relay: each client is authoritative for its own player and car,
// the server only stamps messages with the sender id and fans them out.
import { DurableObject } from 'cloudflare:workers';

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  ASSETS: Fetcher;
}

const MAX_PLAYERS = 16;
const COLORS = ['#e8c547', '#e5484d', '#3e9cff', '#46c46a', '#c45cf2', '#ff8a3d', '#37d3c8', '#ff6fb1', '#9be15d', '#f2f2f2', '#8a7dff', '#ffb547', '#5ad1ff', '#ff5a5a', '#b4ff5a', '#d9a3ff'];

interface Meta {
  id: number;
  name: string;
  color: string;
}

const ROOM_RE = /^\/ws\/([a-z0-9_-]{1,32})$/i;

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const m = url.pathname.match(ROOM_RE);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('websocket attendu', { status: 426 });
      const stub = env.ROOMS.get(env.ROOMS.idFromName(m[1].toLowerCase()));
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
} satisfies ExportedHandler<Env>;

export class Room extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // latency probe answered by the runtime without waking the object
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private metas() {
    const out: Meta[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const m = ws.deserializeAttachment() as Meta | null;
      if (m) out.push(m);
    }
    return out;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    const metas = this.metas();
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    if (metas.length >= MAX_PLAYERS) {
      server.send(JSON.stringify({ t: 'full', max: MAX_PLAYERS }));
      server.close(4000, 'salon plein');
      return new Response(null, { status: 101, webSocket: client });
    }
    const used = new Set(metas.map((m) => m.id));
    let id = 1;
    while (used.has(id)) id++;
    const raw = (url.searchParams.get('name') ?? '').replace(/[^\p{L}\p{N} _.\-']/gu, '').trim().slice(0, 16);
    const name = raw || `Joueur ${id}`;
    const color = COLORS[(id - 1) % COLORS.length];
    const meta: Meta = { id, name, color };
    server.serializeAttachment(meta);
    server.send(JSON.stringify({ t: 'welcome', id, name, color, players: metas, max: MAX_PLAYERS }));
    this.broadcast(JSON.stringify({ t: 'join', id, name, color }), server);
    return new Response(null, { status: 101, webSocket: client });
  }

  private broadcast(msg: string, except: WebSocket | null) {
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try {
        ws.send(msg);
      } catch {
        /* socket closing */
      }
    }
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    if (typeof data !== 'string' || data.length > 65536) return;
    const meta = ws.deserializeAttachment() as Meta | null;
    if (!meta) return;
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') return;
    if (msg.t === 'chat' && typeof msg.m === 'string') msg.m = msg.m.slice(0, 140);
    msg.i = meta.id;
    const out = JSON.stringify(msg);
    // targeted messages (hits) only go to their victim
    if (typeof msg.to === 'number') {
      for (const o of this.ctx.getWebSockets()) {
        const m = o.deserializeAttachment() as Meta | null;
        if (m && m.id === msg.to) {
          try {
            o.send(out);
          } catch {
            /* closing */
          }
        }
      }
      return;
    }
    this.broadcast(out, ws);
  }

  private gone(ws: WebSocket) {
    const meta = ws.deserializeAttachment() as Meta | null;
    if (!meta) return;
    ws.serializeAttachment(null);
    this.broadcast(JSON.stringify({ t: 'leave', id: meta.id }), ws);
  }

  async webSocketClose(ws: WebSocket, code: number) {
    this.gone(ws);
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws: WebSocket) {
    this.gone(ws);
  }
}
