// Model only: ids and hashes that count up or keep their text.
export const ids = { last: 0 };
const next = () => {
  ids.last = ids.last + 1;
  return String(ids.last);
};
export const randomBytes = (count: number): any => ({
  toString: (encoding?: string) =>
    encoding === "hex"
      ? Number(next())
          .toString(16)
          .padStart(2 * count, "0")
      : count === 32
        ? next().padEnd(43, "_")
        : next(),
});
export const randomUUID = (): any => next();
const hexOf = (text: string) => {
  const bare = text.replace(/_+$/, "");
  if (bare.length > 32) return "#" + text;
  let hex = "";
  for (let i = 0; i < bare.length; i++)
    hex = hex + bare.charCodeAt(i).toString(16);
  return hex.padStart(64, "0");
};
export const createHash = (_kind: string): any => {
  let text = "";
  const hash = {
    update: (part: string) => {
      text = text + part;
      return hash;
    },
    digest: (_encoding?: string) => hexOf(text),
  };
  return hash;
};
// One to one: 32 bytes that spell the secret and the body.
export const createHmac = (_kind: string, secret: string): any => {
  let bytes = [...secret.replace(/_+$/, "")]
    .map((c) => c.charCodeAt(0))
    .concat(0);
  const mac = {
    update: (body: Uint8Array) => {
      bytes = bytes.concat([...body]);
      return mac;
    },
    digest: () => {
      if (bytes.length > 32) throw new Error("the model's bodies are short");
      return bytes.concat(new Array(32 - bytes.length).fill(0));
    },
  };
  return mac;
};
export const getRandomValues = (bytes: Uint8Array) => {
  bytes[bytes.length - 1] = Number(next());
  return bytes;
};
export const webcrypto = { getRandomValues, randomUUID };
export const timingSafeEqual = (left: any, right: any) =>
  typeof left === "string"
    ? left === right
    : [...left].join() === [...right].join();
export class X509Certificate {
  constructor(..._args: any[]) {}
}
