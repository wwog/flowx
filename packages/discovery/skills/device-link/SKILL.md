---
name: device-link
description: Pair browsers, troubleshoot access and build connectors with the Device Link Protocol.
---

Read capability:deviceLink for availability, status and durationHours. Only the managed desktop offers this service. The local URL under Settings > Debug information is for this Mac alone and bypasses pairing. Never share it, tunnel it or use it for a phone.

- On an explicit request use action:deviceLink.set with mode lan or remote, enabled and optional channel. Omit channel for the requesting private chat or desktop. Use enabled=true even when running to deliver the current single-use invite. The host delivers it. Never fetch, invent, repeat or log invites, authentication cookies or desktop keys.
- Explain that access permits file changes and command execution. LAN uses unencrypted HTTP and stores a persistent cookie that other ports on the same IP can receive. Remote access uses a temporary Cloudflare tunnel. Use trusted devices only.
- Paired browsers can reopen the same address or an old link. A new domain, another browser, cleared site data, expiry or revocation requires a fresh invite. Disabling disconnects devices while keeping unexpired pairings. To revoke, use Link on the desktop. Changing the lifetime affects only new pairings.
- For an HTTPS tunnel plugin read skill:plugin-development. Use a normal host plugin with deviceLink injected. After explicit activation, bind a dedicated loopback listener on 127.0.0.1, keep it closed to requests until ready and call ctx.deviceLink.openTunnel(ctx, origin) with the exact public HTTPS origin. Pass requests to endpoint.handle(req,res) with Host and Origin preserved. Read endpoint.link only for trusted delivery and refresh it after device-link invalidation. Call endpoint.close() and close the listener when the tunnel stops. The protocol owns authentication, expiry, heartbeats, subscriptions and revocation.
- Browser pairing grants no native privileges. Never expose desktop management or privileged application channels to a browser or tunnel.
