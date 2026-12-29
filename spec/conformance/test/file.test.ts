import { expect, test } from "bun:test";
import { FileReader } from "../src/live/file.ts";
import { fileApp, type FileFault } from "./file-app.ts";

const FILE = { id: 3, size: 50_000 };

async function examined(fault?: FileFault): Promise<string | null> {
  const app = fileApp(FILE, fault);
  const reader = new FileReader();
  try {
    await app.answered(await reader.answer(await app.offer()));
    await reader.examine(FILE);
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    await Promise.all([app.close(), reader.close()]);
  }
}

test("an app that serves a file as section 13 says is right", async () => {
  expect(await examined()).toBeNull();
}, 30_000);

test("what is wrong with a file channel is noticed", async () => {
  expect(await examined("is-silent-at-the-end")).toBe("an answer to a read of 1 byte at the end of the file did not come");
  expect(await examined("sends-what-is-not-there")).toContain("the data of a read of 1 byte at the end of the file is wrong");
  expect(await examined("messages-too-long")).toContain("too long");
  expect(await examined("knows-every-file")).toContain("never named");
}, 60_000);
