import { DurableObject } from "cloudflare:workers";
import { Room, type Admission, type Attachment, type RoomHost, type RoomState, type Socket } from "@contrail/relay-core";
import { clock, relayConfig, relayTokens, type Env } from "./env.ts";
import { limiters } from "./limiter.ts";
import { workerLog } from "./log.ts";

const ADMISSION = "X-Contrail-Admission";

class DeviceSocket implements Socket {
  constructor(
    private readonly ctx: DurableObjectState,
    private readonly raw: WebSocket,
  ) {}

  get attachment(): Attachment {
    return this.raw.deserializeAttachment() as Attachment;
  }

  set attachment(value: Attachment) {
    this.raw.serializeAttachment(value);
  }

  get lastPing(): number | null {
    return this.ctx.getWebSocketAutoResponseTimestamp(this.raw)?.getTime() ?? null;
  }

  send(frame: Uint8Array): void {
    try {
      this.raw.send(frame);
    } catch {
      // It is going away, and `webSocketClose` says so in a moment.
    }
  }

  close(code: number, reason: string): void {
    try {
      this.raw.close(code, reason);
    } catch {
      // It has closed already.
    }
  }
}

/** One receiver and its senders. Asleep whenever nothing happens, with every socket open. */
export class ContrailRoom extends DurableObject<Env> implements RoomHost {
  readonly #room: Room;
  #alarmAt: number | null = null;
  #state: RoomState | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.#room = new Room(this, {
      config: relayConfig(env),
      clock,
      limiter: limiters(env),
      tokens: relayTokens(env),
      log: workerLog(env.LOG_LEVEL),
    });
    void ctx.blockConcurrencyWhile(async () => {
      this.#alarmAt = await ctx.storage.getAlarm();
    });
  }

  override fetch(request: Request): Response {
    const admission = JSON.parse(request.headers.get(ADMISSION)!) as Admission;
    const { 0: device, 1: socket } = new WebSocketPair();
    this.ctx.acceptWebSocket(socket);
    this.#room.open(new DeviceSocket(this.ctx, socket), admission);
    return new Response(null, { status: 101, webSocket: device });
  }

  override webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): void | Promise<void> {
    return this.#room.message(new DeviceSocket(this.ctx, socket), typeof data === "string" ? data : new Uint8Array(data));
  }

  override webSocketClose(raw: WebSocket): void {
    const socket = new DeviceSocket(this.ctx, raw);
    this.#room.closed(socket);
    socket.close(1000, "");
  }

  override webSocketError(raw: WebSocket): void {
    this.#room.closed(new DeviceSocket(this.ctx, raw));
  }

  override async alarm(): Promise<void> {
    this.#alarmAt = null;
    this.#room.alarm();
    // An object that has stored anything takes up 12 KB for good, unless it clears up after itself. A device that
    // was closed for its silence never answers, so its socket stays on the list.
    const isOpen = ({ readyState }: WebSocket) => readyState === WebSocket.OPEN;
    if (this.#alarmAt === null && !this.ctx.getWebSockets().some(isOpen)) await this.ctx.storage.deleteAll();
  }

  *sockets(): Iterable<Socket> {
    for (const socket of this.ctx.getWebSockets()) yield new DeviceSocket(this.ctx, socket);
  }

  get state(): RoomState {
    return (this.#state ??= this.ctx.storage.kv.get<RoomState>("state") ?? {});
  }

  set state(state: RoomState) {
    this.#state = state;
    if (state.receiverLeft === undefined) this.ctx.storage.kv.delete("state");
    else this.ctx.storage.kv.put("state", state);
  }

  wakeBy(ticks: number): void {
    if (this.#alarmAt !== null && this.#alarmAt <= ticks) return;
    this.#alarmAt = ticks;
    void this.ctx.storage.setAlarm(ticks);
  }
}

export function enterRoom({ CONTRAIL_ROOMS: rooms }: Env, admission: Admission): Promise<Response> {
  return rooms.getByName(admission.room).fetch("https://room/", {
    headers: { Upgrade: "websocket", [ADMISSION]: JSON.stringify(admission) },
  });
}
