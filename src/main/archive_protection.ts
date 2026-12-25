import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scrypt,
} from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { Writable } from "node:stream";
import { z } from "zod";

const hex = (bytes: number) =>
  z
    .string()
    .length(bytes * 2)
    .regex(/^[0-9a-f]+$/);
const block = z.strictObject({ iv: hex(12), tag: hex(16) });
const envelope = z.strictObject({
  version: z.literal(1),
  salt: hex(16),
  iv: hex(12),
  tag: hex(16),
  payload: z.string(),
});
type Block = z.infer<typeof block>;
async function derive(pass: string, salt: Buffer) {
  if (pass.length < 12 || pass.length > 256)
    throw Error("Invalid passphrase length");
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(
      pass,
      salt,
      32,
      { N: 131072, r: 8, p: 1, maxmem: 256 * 1024 ** 2 },
      (err, key) => (err ? reject(err) : resolve(key)),
    ),
  );
}
function encrypt(key: Buffer, name: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(name));
  return {
    cipher,
    seal: () => ({
      iv: iv.toString("hex"),
      tag: cipher.getAuthTag().toString("hex"),
    }),
  };
}
function decrypt(key: Buffer, name: string, b: Block) {
  const cipher = createDecipheriv("aes-256-gcm", key, Buffer.from(b.iv, "hex"));
  cipher.setAAD(Buffer.from(name));
  cipher.setAuthTag(Buffer.from(b.tag, "hex"));
  return cipher;
}
function protection(key: Buffer, salt: Buffer, blocks: Record<string, Block>) {
  return {
    async write(input: string, output: string, id: string) {
      const { cipher, seal } = encrypt(key, id);
      await pipeline(
        createReadStream(input),
        cipher,
        createWriteStream(output, { mode: 0o600, flags: "wx" }),
      );
      blocks[id] = seal();
    },
    async read(input: string, id: string, output?: string) {
      const cipher = decrypt(key, id, blocks[id]);
      const hash = createHash("sha256");
      const sink = output
        ? createWriteStream(output, { mode: 0o600, flags: "wx" })
        : new Writable({
            write(chunk, _enc, done) {
              hash.update(chunk);
              done();
            },
          });
      await pipeline(createReadStream(input), cipher, sink);
      return output ? undefined : hash.digest("hex");
    },
    encode(index: unknown) {
      const { cipher, seal } = encrypt(key, "dyad-source-v1");
      const payload = Buffer.concat([
        cipher.update(JSON.stringify({ index, blocks })),
        cipher.final(),
      ]).toString("base64");
      return JSON.stringify({
        version: 1,
        salt: salt.toString("hex"),
        ...seal(),
        payload,
      });
    },
  };
}
export async function protectSource(password: string) {
  const salt = randomBytes(16);
  return protection(await derive(password, salt), salt, {});
}
export async function unlockSource(json: string, password: string) {
  const e = envelope.parse(JSON.parse(json));
  const salt = Buffer.from(e.salt, "hex");
  const key = await derive(password, salt);
  const decipher = decrypt(key, "dyad-source-v1", e);
  const decoded = Buffer.concat([
    decipher.update(Buffer.from(e.payload, "base64")),
    decipher.final(),
  ]);
  const { index, blocks } = z
    .strictObject({
      index: z.unknown(),
      blocks: z.record(z.string().regex(/^\d+$/), block),
    })
    .parse(JSON.parse(decoded.toString("utf8")));
  return { index, protection: protection(key, salt, blocks) };
}
