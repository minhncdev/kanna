import { expect, test } from "bun:test"
import { createDecipheriv, createECDH, createHmac, createPublicKey, randomBytes, verify } from "node:crypto"
import { encryptPush, generateVapidKeys, sendWebPush, validVapidContact, validatePushSubscription, validateVapidKeys, vapidAuthorization } from "./web-push-transport"

export function fixtureSubscription(endpoint = "https://web.push.apple.com/test-device") {
  const receiver = createECDH("prime256v1")
  const p256dh = receiver.generateKeys().toString("base64url")
  return { receiver, subscription: { endpoint, keys: { p256dh, auth: randomBytes(16).toString("base64url") } } }
}

test("subscription trust boundary rejects SSRF, invalid keys and unknown vendors", () => {
  const { subscription } = fixtureSubscription()
  expect(validatePushSubscription(subscription)).toEqual(subscription)
  for (const endpoint of ["http://web.push.apple.com/x", "https://127.0.0.1/x", "https://web.push.apple.com.evil.test/x", "https://web.push.apple.com:444/x", "https://u:p@web.push.apple.com/x", "https://web.push.apple.com/x#y", "https://fcm.googleapis.com/other", "https://localhost/x"]) {
    expect(() => validatePushSubscription({ ...subscription, endpoint })).toThrow()
  }
  expect(() => validatePushSubscription({ ...subscription, keys: { ...subscription.keys, auth: "x" } })).toThrow()
  expect(() => validatePushSubscription({ ...subscription, keys: { ...subscription.keys, p256dh: Buffer.alloc(65, 4).toString("base64url") } })).toThrow()
})

test("RFC8291 record decrypts at browser key, authenticates ciphertext, randomizes salt/sender", () => {
  const { receiver, subscription } = fixtureSubscription()
  const message = '{"body":"A chat finished."}'
  const encrypted = encryptPush(subscription, message)
  const salt = encrypted.subarray(0, 16)
  expect(encrypted.readUInt32BE(16)).toBe(4096)
  expect(encrypted[20]).toBe(65)
  const sender = encrypted.subarray(21, 86)
  const hm = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest()
  const ex = (key: Buffer, info: Buffer, length: number) => hm(key, Buffer.concat([info, Buffer.from([1])])).subarray(0, length)
  const auth = hm(Buffer.from(subscription.keys.auth, "base64url"), receiver.computeSecret(sender))
  const ikm = ex(auth, Buffer.concat([Buffer.from("WebPush: info\0"), receiver.getPublicKey(), sender]), 32)
  const prk = hm(salt, ikm)
  const decrypt = (wire: Buffer) => {
    const decipher = createDecipheriv("aes-128-gcm", ex(prk, Buffer.from("Content-Encoding: aes128gcm\0"), 16), ex(prk, Buffer.from("Content-Encoding: nonce\0"), 12))
    decipher.setAuthTag(wire.subarray(-16))
    return Buffer.concat([decipher.update(wire.subarray(86, -16)), decipher.final()])
  }
  expect(decrypt(encrypted)).toEqual(Buffer.concat([Buffer.from(message), Buffer.from([2])]))
  const corrupt = Buffer.from(encrypted)
  corrupt[86] ^= 1
  expect(() => decrypt(corrupt)).toThrow()
  expect(encryptPush(subscription, message)).not.toEqual(encrypted)
  expect(() => encryptPush(subscription, "x".repeat(3001))).toThrow()
})

test("VAPID signatures verify with persistent public key and endpoint origin audience", async () => {
  const keys = validateVapidKeys(generateVapidKeys())
  const authorization = vapidAuthorization("https://web.push.apple.com/private-path", keys, "mailto:ops@example.test", 10_000)
  const jwt = authorization.slice(8).split(",")[0]!
  const [header, body, signature] = jwt.split(".")
  expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toEqual({ aud: "https://web.push.apple.com", exp: 43210, sub: "mailto:ops@example.test" })
  expect(verify("sha256", Buffer.from(`${header}.${body}`), { key: createPublicKey(keys.privateKey), dsaEncoding: "ieee-p1363" }, Buffer.from(signature!, "base64url"))).toBe(true)
  expect(() => validateVapidKeys({ ...keys, publicKey: generateVapidKeys().publicKey })).toThrow()
  expect(validVapidContact("mailto:ops@example.test")).toBe(true)
  expect(validVapidContact("not a contact")).toBe(false)
  const { subscription } = fixtureSubscription()
  await sendWebPush(subscription, "{}", keys, "mailto:ops@example.test", "test", (async (_url, options) => {
    expect(options?.redirect).toBe("error")
    expect(new Headers(options?.headers).get("content-encoding")).toBe("aes128gcm")
    expect(options?.body).toBeInstanceOf(Buffer)
    return new Response(null, { status: 201 })
  }) as typeof fetch)
})
