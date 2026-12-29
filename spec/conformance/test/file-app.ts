import { RTCPeerConnection } from "werift";
import * as P from "../src/protocol/index.ts";

/** What can be wrong with it. */
export type FileFault = "is-silent-at-the-end" | "sends-what-is-not-there" | "messages-too-long" | "knows-every-file";

const MESSAGE = 16_384;

/** The part of a sender app that serves files over a data channel. */
export function fileApp(file: { id: number; size: number }, fault?: FileFault) {
  const peer = new RTCPeerConnection({});
  const channel = peer.createDataChannel("contrail.file.1", { ordered: true });
  const send = (id: number, kind: number, data = new Uint8Array()): void => {
    const message = Buffer.alloc(5 + data.length);
    message.writeUInt32BE(id);
    message[4] = kind;
    message.set(data, 5);
    channel.send(message);
  };
  channel.onMessage.subscribe((bytes) => {
    const { op, id, file: which, off, len } = P.decodeMap(new Uint8Array(bytes as Buffer)) as { op: string; id: number; file: number; off: number; len: number };
    if (op !== "read") return;
    if (which !== file.id && fault !== "knows-every-file") return send(id, 2, new Uint8Array(P.utf8("no such file")));
    if (off >= file.size && fault === "is-silent-at-the-end") return;
    if (off >= file.size && fault === "sends-what-is-not-there") send(id, 0, new Uint8Array(1));
    const most = fault === "messages-too-long" ? MESSAGE : MESSAGE - 5;
    for (let at = off; at < Math.min(off + len, file.size); at += most) send(id, 0, new Uint8Array(Math.min(most, off + len - at, file.size - at)));
    send(id, 1);
  });
  return {
    async offer(): Promise<string> {
      await peer.setLocalDescription(await peer.createOffer());
      return peer.localDescription!.sdp;
    },
    answered: (sdp: string): Promise<void> => peer.setRemoteDescription({ type: "answer", sdp }),
    close: (): Promise<void> => peer.close(),
  };
}
