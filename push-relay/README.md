# The notification relay

Passes the notifications of every office on to the phone apps. Apple and Google
take a notification only from the owner of the app's key, and that key cannot go
to every office.

The office closes each message for one phone. The relay cannot open it, and it
stores nothing: all it needs to know about a phone is sealed inside the address
that the office sends to.

The contract with the app and the office is in
[internal-docs/mobile-apps.md](../internal-docs/mobile-apps.md), section 7. This
file has the relay's own rules and how to run it.

## Routes

**`POST /register`**: the app sends `{phone, token, key, id}` as JSON and gets
201 with `{endpoint}`.

| Field   | Rule                                                                             |
| ------- | -------------------------------------------------------------------------------- |
| `phone` | `ios` or `android`                                                               |
| `token` | `ios`: 64 to 200 hex characters. `android`: 1 to 1,024 visible ASCII characters. |
| `key`   | the office's public push key: a P-256 point of 65 bytes, base64url               |
| `id`    | 1 to 64 of `A-Z a-z 0-9 _ -`                                                     |

Anything else, and a body of more than 4,096 bytes, gets 400. An unknown field is
skipped.

**`POST /send/<sealed>`**: the office sends as to a browser's push service. The
checks, in order:

1. The address opens, else 400.
2. The signature is by the sealed key, for this relay, and ends within 24 hours,
   else 400.
3. `Content-Encoding` is `aes128gcm`, `TTL` is a whole number of 0 or more (cut
   to 28 days, Google's maximum), and `Topic`, when there is one, is 1 to 32 of
   `A-Z a-z 0-9 _ -`, else 400.
4. The body is not empty (400) and has at most 2,816 bytes (413).
5. The limits below, else 429 with `Retry-After`.

| Answer                           | When                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------ |
| 201                              | Apple or Google took it.                                                             |
| 410 `X-Isomux-Relay: token-dead` | Apple answered 410, or Google answered `UNREGISTERED`.                               |
| 502                              | They refused it for another reason.                                                  |
| 503                              | They did not answer in 8 seconds, have a fault or a limit, or the relay has a fault. |

An office drops a phone only on 410 with that header, whatever its value. So the
header stands only on an address that can never work again, and never on a fault
that can be ours. Apple's `BadDeviceToken` is a 502: Apple also gives it for
every phone when the relay asks the wrong one of its two services.

The relay does not try again. The office does.

**`GET /health`**: 200 when Apple and Google both accept our keys, else 503, with
`{"apple": true, "google": true}`. It needs no phone, and it asks them at most
once a minute. It does not show a wrong `topic`.

## Limits

In memory; a restart clears them. A phone's address is there only as a hash. An
IP address is there as it is, until its limit is full again and a later request
clears it.

| What                             | At once | Then, a minute |
| -------------------------------- | ------- | -------------- |
| `/register`, for each IP address | 100     | 60             |
| sends, for each IP address       | 600     | 300            |
| sends, for each phone and office | 60      | 20             |

An IPv6 address counts by its /64 network. A send counts only after the signature
check, so a leaked address cannot use up an office's limit.

## Config

`bun push-relay/main.ts <config file>`. A path in it is relative to the file. The
relay reads all files once, when it starts.

```json
{
  "origin": "https://push.isomux.com",
  "host": "0.0.0.0",
  "port": 8080,
  "clientIpHeader": "X-Forwarded-For",
  "sealKeys": ["seal-new.key", "seal-old.key"],
  "apple": {
    "keyFile": "apple.p8",
    "keyId": "ABC123DEFG",
    "teamId": "DEF123GHIJ",
    "topic": "com.example.app"
  },
  "google": { "serviceAccountFile": "google.json" }
}
```

- `origin`: what phones and offices keep. It can never change.
- `port`: 8080 in the container. Its health check and `compose.yaml` use that one.
- `clientIpHeader`: set it when a proxy stands in front, to the header where that
  proxy writes the client's IP address. The **last** value counts, because a
  client can send the header too. Leave it out when nothing stands in front:
  then the connection's own address counts. In a container without it, every
  client can have the address of the container network's gateway, and all of them
  share one limit.
- `apple.topic`: the app's bundle id. The relay uses Apple's production service:
  it reaches the App Store and TestFlight, not a build straight from Xcode.

## Sealing keys

Make one that only you can read:

```
(umask 077 && openssl rand -base64 32 > seal-new.key)
```

The first key in `sealKeys` seals new addresses, and all of them open old ones.
To change the key, put the new one first and restart. Keep the old one for at
least 180 days: an app registers again when its registration is older than 30
days, but only when someone opens it.

**A lost key means that every phone it sealed is lost.** Its addresses get 400,
the offices keep the phones, and no notification arrives. An app registers again
only when Apple or Google gives the phone a new token, or when someone opens it
with a registration older than 30 days. So a phone can stay silent for 30 days,
also when its member opens the app each day. Notifications off and on again in
the app gives it a new address at once. Keep a copy of the keys away from the
server.

**A stolen key** opens the addresses that it sealed, for whoever has them, and
makes new ones. The messages stay closed: only the phone has their key.

## Log

Fixed texts and the error code of Apple or Google, the same line at most once a
minute. Never an address, a token or an IP address. A proxy in front must not
write an access log for the relay either: the path of `/send/` is the address.

## Container

`Dockerfile` builds from the repository root:

```
docker build -f push-relay/Dockerfile -t isomux-push-relay .
```

`compose.yaml` is an example. The relay speaks plain HTTP; TLS is the proxy's
part. The image's health check asks only if the process answers: with `/health`,
an outage at Apple would mark the container as unhealthy. `/health` is for a
monitor.

The relay takes about 50 MB. With every limit's table full it takes about 150 MB.

On SIGTERM the relay takes no new requests, lets the running ones finish (9
seconds at most) and stops. Give it 15 seconds.

At the first start with real keys, try one wrong key for each service and see
`false` in `/health`. The tests use stand-ins for both.
