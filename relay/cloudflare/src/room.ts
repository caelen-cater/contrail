import { DurableObject } from "cloudflare:workers";
import { MAX_ENVELOPE, Room, type Admission, type Attachment, type RoomHost, type RoomState, type Socket } from "@contrail/relay-core";
import { clock, isSwitchedOff, relayConfig, relayTokens, unnamed, type Env } from "./env.ts";
import { ban, giveBack, limiters } from "./limiter.ts";
import { workerLog } from "./log.ts";

const ADMISSION = "X-Contrail-Admission";

/**
 * Frames that may still come from a device after the relay has closed its socket. The connection lasts until the
 * device closes it too, and one that does not, on purpose, would have us pay for all it sends for as long as it likes.
 */
const FRAMES_AFTER_CLOSE = 5_000;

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

  get backlog(): number {
    return this.raw.bufferedAmount;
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
  readonly #afterClose = new WeakMap<WebSocket, number>();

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
    this.ctx.acceptWebSocket(socket, [admission.client]);
    this.#room.open(new DeviceSocket(this.ctx, socket), admission);
    return new Response(null, { status: 101, webSocket: device });
  }

  override webSocketMessage(raw: WebSocket, data: string | ArrayBuffer): void | Promise<void> {
    const socket = new DeviceSocket(this.ctx, raw);
    const frame = typeof data === "string" ? data : new Uint8Array(data);
    if (socket.attachment.state === "gone") return this.#ignore(raw, frame.length);
    if (isSwitchedOff(this.env)) return this.#switchOff();
    return this.#room.message(socket, frame);
  }

  override async webSocketClose(raw: WebSocket): Promise<void> {
    const socket = new DeviceSocket(this.ctx, raw);
    const done = this.#room.closed(socket);
    socket.close(1000, "");
    await Promise.all([done, this.#leave(raw)]);
  }

  override async webSocketError(raw: WebSocket): Promise<void> {
    await Promise.all([this.#room.closed(new DeviceSocket(this.ctx, raw)), this.#leave(raw)]);
  }

  override async alarm(): Promise<void> {
    this.#alarmAt = null;
    if (isSwitchedOff(this.env)) return this.#switchOff();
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

  /** There is no way to end one connection from this side, only all of them. The others dial again by themselves. */
  async #ignore(raw: WebSocket, size: number): Promise<void> {
    const before = this.#afterClose.get(raw) ?? 0;
    const now = before + Math.ceil(size / MAX_ENVELOPE);
    this.#afterClose.set(raw, now);
    if (before > FRAMES_AFTER_CLOSE || now <= FRAMES_AFTER_CLOSE) return;
    workerLog(this.env.LOG_LEVEL)("warn", "room_reset", { reason: "a device goes on sending on a socket that is closed" });
    const [client] = this.ctx.getTags(raw);
    if (client !== undefined) await ban(this.env, client).catch(() => {});
    this.ctx.abort("a device goes on sending on a socket that is closed");
  }

  async #leave(raw: WebSocket): Promise<void> {
    const [client] = this.ctx.getTags(raw);
    if (client !== undefined) await giveBack(this.env, client);
  }

  /** Every room with a socket in it wakes up within three and a half intervals of `ping`, and then gets here. */
  async #switchOff(): Promise<void> {
    for (const socket of this.sockets()) {
      socket.attachment = { state: "gone" };
      socket.close(1001, "this relay is switched off");
    }
    await this.ctx.storage.deleteAll();
  }
}

export function enterRoom({ CONTRAIL_ROOMS: rooms }: Env, admission: Admission): Promise<Response> {
  return unnamed(rooms, admission.room).fetch("https://room/", {
    headers: { Upgrade: "websocket", [ADMISSION]: JSON.stringify(admission) },
  });
}
