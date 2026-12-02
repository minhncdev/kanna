import { createCipheriv, createECDH, createHmac, createPrivateKey, generateKeyPairSync, randomBytes, sign } from "node:crypto"

export interface WebPushSubscription {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

export interface VapidKeys {
  publicKey: string
  privateKey: string
}

function decodeKey(value: unknown, length: number) {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid subscription key")
  const key = Buffer.from(value, "base64url")
  if (key.length !== length || key.toString("base64url") !== value) throw new Error("Invalid subscription key")
  return key
}

export function validatePushSubscription(value: unknown): WebPushSubscription {
  if (!value || typeof value !== "object") throw new Error("Invalid subscription")
  const subscription = value as Partial<WebPushSubscription>
  if (typeof subscription.endpoint !== "string" || subscription.endpoint.length > 2048) throw new Error("Invalid push endpoint")
  const url = new URL(subscription.endpoint)
  // Fixed vendor origins prevent user-controlled destinations, ports and DNS rebinding.
  const paths: Record<string, string> = {
    "web.push.apple.com": "/",
    "fcm.googleapis.com": "/fcm/send/",
    "updates.push.services.mozilla.com": "/wpush/v2/",
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port || url.hash
    || !Object.hasOwn(paths, url.hostname) || !url.pathname.startsWith(paths[url.hostname]!) || url.pathname.length < 2) {
    throw new Error("Unsupported push endpoint")
  }
  if (!subscription.keys || typeof subscription.keys !== "object") throw new Error("Invalid subscription keys")
  const publicKey = decodeKey(subscription.keys.p256dh, 65)
  decodeKey(subscription.keys.auth, 16)
  if (publicKey[0] !== 4) throw new Error("Invalid subscription public key")
  const ecdh = createECDH("prime256v1")
  ecdh.generateKeys()
  ecdh.computeSecret(publicKey)
  return { endpoint: url.href, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth } }
}

export function generateVapidKeys(): VapidKeys {
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  const jwk = publicKey.export({ format: "jwk" })
  return {
    publicKey: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"),
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
  }
}

export function validateVapidKeys(keys: VapidKeys) {
  const key = createPrivateKey(keys.privateKey).export({ format: "jwk" })
  if (key.crv !== "P-256" || !key.d || Buffer.concat([
    Buffer.from([4]), Buffer.from(key.x!, "base64url"), Buffer.from(key.y!, "base64url"),
  ]).toString("base64url") !== keys.publicKey) throw new Error("Invalid VAPID key file")
  return keys
}

const hmac = (key: Buffer, input: Buffer) => createHmac("sha256", key).update(input).digest()
const expand = (key: Buffer, info: Buffer, length: number) => hmac(key, Buffer.concat([info, Buffer.from([1])])).subarray(0, length)

/** RFC 8291 single-record aes128gcm; small generic payloads never need record splitting. */
export function encryptPush(subscription: WebPushSubscription, payload: string) {
  const plain = Buffer.from(payload)
  if (plain.length > 3000) throw new Error("Push payload too large")
  const receiver = Buffer.from(subscription.keys.p256dh, "base64url")
  const sender = createECDH("prime256v1")
  const publicKey = sender.generateKeys()
  const authPrk = hmac(Buffer.from(subscription.keys.auth, "base64url"), sender.computeSecret(receiver))
  const ikm = expand(authPrk, Buffer.concat([Buffer.from("WebPush: info\0"), receiver, publicKey]), 32)
  const salt = randomBytes(16)
  const prk = hmac(salt, ikm)
  const key = expand(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16)
  const nonce = expand(prk, Buffer.from("Content-Encoding: nonce\0"), 12)
  const cipher = createCipheriv("aes-128-gcm", key, nonce)
  const record = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.from([2])])), cipher.final(), cipher.getAuthTag()])
  const header = Buffer.alloc(21)
  salt.copy(header)
  header.writeUInt32BE(4096, 16)
  header[20] = publicKey.length
  return Buffer.concat([header, publicKey, record])
}

export function vapidAuthorization(endpoint: string, keys: VapidKeys, contact: string, now = Date.now()) {
  const header = Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })).toString("base64url")
  const claims = Buffer.from(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })).toString("base64url")
  const unsigned = `${header}.${claims}`
  const signature = sign("sha256", Buffer.from(unsigned), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")
  return `vapid t=${unsigned}.${signature}, k=${keys.publicKey}`
}

export function validVapidContact(contact: string | undefined): contact is string {
  if (!contact || contact.length > 512) return false
  try {
    const url = new URL(contact)
    return url.protocol === "mailto:" ? /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(url.pathname)
      : url.protocol === "https:" && !url.username && !url.password && !url.hash
  } catch { return false }
}

export async function sendWebPush(subscription: WebPushSubscription, payload: string, keys: VapidKeys, contact: string, topic: string, send: typeof fetch = fetch) {
  const safe = validatePushSubscription(subscription)
  return send(safe.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    headers: {
      Authorization: vapidAuthorization(safe.endpoint, keys, contact),
      "Content-Type": "application/octet-stream",
      "Content-Encoding": "aes128gcm",
      TTL: "86400",
      Urgency: "normal",
      Topic: topic,
    },
    body: encryptPush(safe, payload),
  })
}
