/**
 * The receiver's end of a file cast (PROTOCOL.md, section 13), with a WebRTC of its own. It reads a little of the file
 * and looks at what a receiver goes by: that every read has an answer, one at the end of the file as well.
 */
import { type RTCDataChannel, RTCPeerConnection } from "werift";
import { Inbox, check, equal } from "../harness/check.ts";
import * as P from "../protocol/index.ts";

const LABEL = "contrail.file.1";
const MESSAGE = 16_384;
const HEADER = 5;
const KINDS = ["data", "the end", "an error"];

interface Message {
  read: number;
  kind: number;
  data: Uint8Array;
  length: number;
}

export interface Candidate {
  candidate: string;
  mid?: string;
  mline?: number;
}

export class FileReader {
  private readonly peer = new RTCPeerConnection({});
  private readonly channels = new Inbox<RTCDataChannel>("the sender app", (c) => c.label);
  private readonly messages = new Inbox<Message>("the sender app", (m) => `${KINDS[m.kind] ?? `kind ${m.kind}`} for read ${m.read}, ${m.data.length} bytes`);
  private early: Candidate[] | null = [];
  private channel: RTCDataChannel | undefined;
  private reads = 0;

  constructor() {
    this.peer.onDataChannel.subscribe((channel) => {
      channel.onMessage.subscribe((bytes) => {
        if (typeof bytes === "string" || bytes.length < HEADER) return this.messages.push({ read: -1, kind: -1, data: new Uint8Array(), length: bytes.length });
        this.messages.push({ read: bytes.readUInt32BE(0), kind: bytes[4]!, data: new Uint8Array(bytes.subarray(HEADER)), length: bytes.length });
      });
      this.channels.push(channel);
    });
  }

  /** The answer to an offer, with every candidate of this end in it. */
  async answer(offer: string): Promise<string> {
    await this.peer.setRemoteDescription({ type: "offer", sdp: offer });
    await this.peer.setLocalDescription(await this.peer.createAnswer());
    for (const candidate of this.early?.splice(0) ?? []) this.add(candidate);
    this.early = null;
    return this.peer.localDescription!.sdp;
  }

  heard(candidate: Candidate): void {
    if (this.early) this.early.push(candidate);
    else this.add(candidate);
  }

  private add({ candidate, mid, mline }: Candidate): void {
    if (candidate === "") return;
    // One that makes no sense here is no fault of the app.
    void this.peer.addIceCandidate({ candidate, sdpMid: mid ?? null, sdpMLineIndex: mline ?? 0 }).catch(() => {});
  }

  private async read(file: number, off: number, len: number, what: string): Promise<{ kind: number; data: Uint8Array }> {
    const id = this.reads++;
    this.channel!.send(Buffer.from(P.encode({ op: "read", id, file, off, len })));
    const parts: Uint8Array[] = [];
    for (;;) {
      const message = await this.messages.next((m) => m.read === id || m.read === -1, `an answer to ${what}`, 10_000);
      check(message.length <= MESSAGE, "a message on the file channel is too long", `at most ${MESSAGE} bytes`, message.length);
      check(message.kind in KINDS, "a message on the file channel is not one of section 13", "4 bytes of the read's id, 1 byte of kind, data", `${message.length} bytes`);
      if (message.kind !== 0) return { kind: message.kind, data: P.concat(...parts) };
      parts.push(message.data);
    }
  }

  async examine({ id, size }: { id: number; size: number }): Promise<void> {
    this.channel = await this.channels.next((c) => c.label === LABEL, `the data channel ${LABEL}`, 20_000);
    check(this.channel.ordered && this.channel.maxRetransmits == null && this.channel.maxPacketLifeTime == null, "the file channel is not reliable and ordered");

    const start = await this.read(id, 0, Math.min(size, 40_000), "a read at the start of the file");
    equal(KINDS[start.kind], "the end", "what follows the data of a read");
    equal(start.data.length, Math.min(size, 40_000), "how much a read gives");
    // A display asks for this to find out whether the sender is still there, and counts it as gone without an answer.
    for (const [off, where] of [[size, "at the end of the file"], [size + 1000, "behind the end of the file"]] as const) {
      const end = await this.read(id, off, 1, `a read of 1 byte ${where}`);
      equal(KINDS[end.kind], "the end", `the answer to a read of 1 byte ${where}`);
      equal(end.data.length, 0, `the data of a read of 1 byte ${where}`);
    }
    const other = await this.read(id + 1000, 0, 1, "a read of a file that the sender has never named");
    equal(KINDS[other.kind], "an error", "the answer to a read of a file that the sender has never named");
  }

  async close(): Promise<void> {
    await this.peer.close();
  }
}
