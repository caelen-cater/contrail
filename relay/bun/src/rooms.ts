import type { ServerWebSocket } from "bun";
import { Room, type Admission, type Attachment, type Clock, type RoomDeps, type RoomHost, type RoomState, type Socket } from "@contrail/relay-core";

export interface SocketData {
  readonly admission: Admission;
  /** Set when the socket opens. */
  place?: { readonly room: LiveRoom; readonly socket: DeviceSocket };
}

type Raw = ServerWebSocket<SocketData>;

class DeviceSocket implements Socket {
  // Written by `Room.open` before anything reads it.
  attachment!: Attachment;
  lastPing: number | null = null;

  constructor(readonly raw: Raw) {}

  get backlog(): number {
    return this.raw.getBufferedAmount();
  }

  send(frame: Uint8Array): void {
    // The room closes a socket whose backlog grows, and past `backpressureLimit` Bun does. A device
    // that cannot keep up is better off reconnecting than missing envelopes unnoticed.
    this.raw.sendBinary(frame);
  }

  close(code: number, reason: string): void {
    this.raw.close(code, reason);
  }
}

/** A room and the timer that is its alarm. */
class LiveRoom implements RoomHost {
  readonly live = new Set<DeviceSocket>();
  readonly room: Room;
  state: RoomState = {};
  #alarm: { readonly at: number; readonly timer: Timer } | null = null;

  constructor(
    private readonly clock: Clock,
    deps: RoomDeps,
    private readonly onIdle: () => void,
  ) {
    this.room = new Room(this, deps);
  }

  sockets(): Iterable<DeviceSocket> {
    return this.live;
  }

  wakeBy(at: number): void {
    if (this.#alarm && this.#alarm.at <= at) return;
    this.cancel();
    const timer = setTimeout(() => {
      this.#alarm = null;
      this.room.alarm();
      this.settle();
    }, Math.max(0, Math.ceil(at - this.clock.ticks())));
    this.#alarm = { at, timer };
  }

  cancel(): void {
    if (this.#alarm) clearTimeout(this.#alarm.timer);
    this.#alarm = null;
  }

  settle(): void {
    if (this.live.size === 0 && !this.#alarm) this.onIdle();
  }
}

/** Every room of this relay, for the socket handlers of `Bun.serve`. */
export class Rooms {
  readonly #rooms = new Map<string, LiveRoom>();
  #closing = false;

  constructor(private readonly deps: RoomDeps) {}

  open(raw: Raw): void {
    if (this.#closing) return raw.close(1001, "the relay is shutting down");
    raw.binaryType = "uint8array";
    const { admission } = raw.data;
    const room = this.#room(admission.room);
    const socket = new DeviceSocket(raw);
    raw.data.place = { room, socket };
    room.live.add(socket);
    room.room.open(socket, admission);
  }

  message(raw: Raw, data: string | Uint8Array): void {
    const { place } = raw.data;
    if (!place || this.#closing) return;
    if (data === "ping") {
      place.socket.lastPing = this.deps.clock.ticks();
      raw.sendText("pong");
    } else {
      void place.room.room.message(place.socket, data);
    }
  }

  closed(raw: Raw): void {
    const { place } = raw.data;
    if (!place || !place.room.live.delete(place.socket) || this.#closing) return;
    void place.room.room.closed(place.socket);
    place.room.settle();
  }

  get size(): number {
    return this.#rooms.size;
  }

  /** Closes every socket with 1001, so that devices know to come back. */
  shutDown(): void {
    this.#closing = true;
    for (const room of this.#rooms.values()) {
      room.cancel();
      for (const socket of room.live) socket.close(1001, "the relay is shutting down");
    }
    this.#rooms.clear();
  }

  #room(id: string): LiveRoom {
    const existing = this.#rooms.get(id);
    if (existing) return existing;
    const made: LiveRoom = new LiveRoom(this.deps.clock, this.deps, () => {
      if (this.#rooms.get(id) === made) this.#rooms.delete(id);
    });
    this.#rooms.set(id, made);
    return made;
  }
}
