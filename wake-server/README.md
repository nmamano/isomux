# The wake-up server for iPhone notifications

When an office has something new, it asks this server to wake one iPhone, and this server asks Apple. The Isomux app on the phone then asks its offices directly what is new. No text, title, agent, room, member or number of messages passes through here. Android does not use it.

It is one Bun process with no packages. It writes nothing to disk and keeps no list of phones or offices.

## The contract

Offices and apps stay on old versions for years, so nothing in this section may change. Add, never edit.

`POST https://push.isomux.com/v1/wake`, with the wake address as the body and nothing else. Every other method or path gets a 404.

| Status      | `isomux-wake` | What it means                                                                        |
| ----------- | ------------- | ------------------------------------------------------------------------------------ |
| 202         | `taken`       | Apple took it.                                                                       |
| 410         | `dead`        | The app is gone from that phone. Only this ends an address.                          |
| 400         | `bad`         | Not an address of ours, over its last day, or unknown to Apple. The phone stays.     |
| 429 and 503 | `later`       | Try again after `Retry-After` seconds: a limit, or Apple does not take it right now. |

The office believes an answer only with the `isomux-wake` header. Without it, the answer comes from something in between and means "try later".

The wake address is `<number of the key>.<base64url>`. `address.ts` has its form. The app makes it, and an office cannot read it.

## Limits

- For each wake address: 3 at once, then one every 2 minutes.
- For each IP address (IPv6: each /64): 60 at once, then one a second.
- After 5 addresses in 10 minutes that Apple does not know: nothing from that IP address until the 10 minutes are over. So at most 5 pushes of an IP address are on their way at the same time, fewer after each bad one. The others wait up to 10 seconds.

There is no limit for a phone over its offices: one office could use up another's. The counters are in memory for at most 10 minutes, under hashed names.

## What it logs

Once in 24 hours, one line with totals. Each kind of error once an hour, as Apple's word for it. Nothing about a request.

`http://127.0.0.1:<status port>` shows the last contact with Apple and the totals since the start. After an hour with no push, the server sends Apple one to an address that is no phone. Apple's "bad address" for it shows that our key is good. It does not show that the topic is right.

## Run it

The folder of the keys has:

| File                   | What                                                                                                                                                                                                  |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apple.p8`             | Apple's push key: Production only, for the app's topic only.                                                                                                                                          |
| `apple.json`           | `{ "keyId": "…", "teamId": "…", "topic": "com.isomux.app" }`. The topic is the id of the one app that the server wakes. Add `"isTest": true` for Apple's test service, which development builds need. |
| `address-<number>.pem` | The key of the wake addresses: `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out address-1.pem`.                                                                                   |

The app has the public half built in: `openssl pkey -in address-1.pem -pubout -outform DER | tail -c 65 | base64`. A new key gets the next number, and the old one stays while versions of the app with it are in use.

```sh
bun wake-server/server.ts <folder of the keys> 127.0.0.1:3000 127.0.0.1:3001
```

The proxy in front must end TLS, write the client's address at the end of `X-Forwarded-For`, and log no request for this name. Without that header, every answer is "try later".

`.github/workflows/wake-image.yml` builds the image. `deploy/compose.yaml` runs it by its digest. Nothing deploys by itself.
