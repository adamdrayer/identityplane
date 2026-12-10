---
title: "Cross-App Access on the wire: how Claude reaches your apps without a consent screen"
description: "A request-by-request walk through Enterprise-Managed Authorization for MCP: token exchange at the IdP, the ID-JAG it returns, and the JWT bearer grant that turns it into an access token."
date: 2026-12-15
tags: [oauth, xaa, mcp, ai-agents]
---

## One consent screen per user, per app

Connect an AI assistant to a SaaS app the ordinary way and you get the ordinary OAuth dance: the user clicks **Connect**, lands on the app's login page, signs in, approves a consent screen, and the assistant walks away with an access token and a long-lived refresh token for that one user and that one app.

That's fine for one person. In a company it means every employee repeats it for every connector, every grant lives inside a different SaaS admin console, and the identity team that runs SSO has no say in any of it. The IdP authenticated the user when they logged into the assistant, and then stepped out of the conversation.

**Cross-App Access** (XAA) puts the IdP back in the middle. The assistant asks the IdP, not the user, for permission to reach a given app on the user's behalf. The IdP checks its policy and, if the answer is yes, hands back a signed, short-lived JWT that the app's authorization server will accept in place of an interactive login. That JWT is called an **ID-JAG**: an Identity Assertion JWT Authorization Grant.

The pattern is defined in an IETF OAuth working group draft, [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/) (version -06 at the time of writing). The Model Context Protocol adopted it as the [Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization), and Claude implements that extension for its connectors, with Okta as the first identity provider. Okta's product name for the pattern is Cross App Access; MCP calls it Enterprise-Managed Authorization; Claude's admin console calls it **Auto-connect**. Same protocol.

This post follows one request from start to finish. The HTTP requests and decoded tokens below are reconstructed from the draft, the MCP extension and the Claude and Okta developer docs, with example hostnames and IDs. They are not a packet capture, but every parameter and claim name is the real one.

## The cast

Four parties take part, and two of them are authorization servers. Keeping the two authorization servers apart is most of the work in understanding this flow.

| Role | In this post | What it does |
|---|---|---|
| Client | Claude | Signs the user in via SSO, then requests access to MCP servers |
| IdP authorization server | `https://acme.okta.com` | Authenticates the user, evaluates policy, issues the ID-JAG |
| Resource authorization server | `https://auth.tracker.example` | The SaaS app's own OAuth server. Accepts the ID-JAG, issues an access token |
| Resource server | `https://mcp.tracker.example/mcp` | The app's MCP server. Accepts the access token |

The resource authorization server never trusts Okta's access tokens directly, and the MCP server never sees an Okta token at all. The app keeps issuing its own tokens, with its own scopes and lifetimes, exactly as it does after an interactive login. What changes is *what it accepts as proof* before issuing one.

The whole exchange, in order:

```text
Claude             Okta            Tracker AS       Tracker MCP
  |                 |                  |                 |
  |-- 0. sign-in -->|                  |                 |
  |<-- ID token ----|                  |                 |
  |-- 1. discovery ------------------------------------->|
  |<-------------------------- 401 + resource metadata --|
  |-- 2. exchange ->|                  |                 |
  |            (policy)                |                 |
  |<--- ID-JAG -----|                  |                 |
  |-- 3. jwt-bearer grant ------------>|                 |
  |                               (validate)             |
  |<------------------ access token ---|                 |
  |-- 4. tools/call + Bearer --------------------------->|
```

## Step 0: The user signs in to Claude

None of this works unless the user signed in to Claude through the company IdP. That sign-in is a normal OpenID Connect authorization code flow, and it leaves Claude holding an ID token:

```json
// ID token issued by Okta to Claude at sign-in
header: { "alg": "RS256", "kid": "Xk2mQ9vT" }
claims: { "iss": "https://acme.okta.com",
          "sub": "00u8f3k2lqZr1Tx9e4x7",
          "aud": "0oa9claudeweb1Ex4x7",
          "email": "dana@acme.example",
          "auth_time": 1797343080,
          "amr": ["pwd", "okta_verify"],
          "iat": 1797343092, "exp": 1797346692 }
```

Look at the `aud`. This token is addressed to Claude's client registration in Okta (`0oa9claudeweb1Ex4x7`) and nobody else. An app that respects OIDC will refuse it if Claude tries to present it somewhere else, which is exactly why a second token is needed.

Hold on to that ID token. In the next step it becomes the **subject token**: the evidence that this user, right now, has a session with the IdP. The draft also allows a SAML assertion or an IdP refresh token in that slot, which matters once the ID token expires. Okta's token exchange accepts either an ID token or a refresh token as the subject token.

## Step 1: Discovery

Claude knows the connector's URL and nothing else. It learns the rest the same way any MCP client does, from an unauthenticated request that fails:

```http
POST /mcp HTTP/1.1
Host: mcp.tracker.example
Content-Type: application/json

{"jsonrpc":"2.0","id":1,"method":"initialize","params":{ … }}

HTTP/1.1 401 Unauthorized
WWW-Authenticate: Bearer resource_metadata="https://mcp.tracker.example/.well-known/oauth-protected-resource/mcp"
```

The Protected Resource Metadata document ([RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728)) names the server's own identifier and the authorization server that protects it:

```json
{
  "resource": "https://mcp.tracker.example/mcp",
  "authorization_servers": ["https://auth.tracker.example"],
  "scopes_supported": ["tasks.read", "tasks.write"]
}
```

Then the authorization server's metadata ([RFC 8414](https://datatracker.ietf.org/doc/html/rfc8414)) says whether it can take part:

```json
{
  "issuer": "https://auth.tracker.example",
  "token_endpoint": "https://auth.tracker.example/oauth/token",
  "grant_types_supported": [
    "authorization_code",
    "refresh_token",
    "urn:ietf:params:oauth:grant-type:jwt-bearer"
  ],
  "authorization_grant_profiles_supported": [
    "urn:ietf:params:oauth:grant-profile:id-jag"
  ],
  "token_endpoint_auth_methods_supported": ["private_key_jwt", "none"]
}
```

Two values matter here. `urn:ietf:params:oauth:grant-type:jwt-bearer` in `grant_types_supported` says the server accepts a signed JWT as an authorization grant ([RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523)). `authorization_grant_profiles_supported` is new in the ID-JAG draft and says *which kind* of JWT grant: the ID-JAG profile. The draft is explicit that advertising the profile is not a promise to accept any particular issuer. Each customer still has to tell the app which IdP it trusts, which comes up again in step 3.

Write down two strings from this step. The authorization server's `issuer`, `https://auth.tracker.example`, becomes the ID-JAG's **audience**. The MCP server's `resource`, `https://mcp.tracker.example/mcp`, becomes its **resource**. They are different things, and the protocol keeps them apart on purpose.

## Step 2: Token exchange at the IdP

Now Claude goes back to Okta and asks for an ID-JAG. The request is an [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693) token exchange: "here is a token I have, give me a token of a different type."

```http
POST /oauth2/v1/token HTTP/1.1
Host: acme.okta.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&requested_token_type=urn:ietf:params:oauth:token-type:id-jag
&subject_token=eyJraWQiOiJYazJtUTl2VCIsImFsZy…
&subject_token_type=urn:ietf:params:oauth:token-type:id_token
&audience=https://auth.tracker.example
&resource=https://mcp.tracker.example/mcp
&scope=tasks.read tasks.write
&client_id=0oa9claudeweb1Ex4x7
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=eyJhbGciOiJSUzI1NiIs…
```

(Form values are shown unencoded for readability. On the wire, the colons, slashes and spaces are percent-encoded.)

Parameter by parameter:

- **`grant_type`** is the token exchange grant. Nothing ID-JAG-specific yet.
- **`requested_token_type`** is where it becomes specific: `urn:ietf:params:oauth:token-type:id-jag`.
- **`subject_token`** and **`subject_token_type`** carry the ID token from step 0, and say what it is.
- **`audience`** is the *issuer* of the resource authorization server, from step 1. The IdP uses it to look up which app the client is asking for. The draft allows exactly one value; more than one is `invalid_request`.
- **`resource`** is the MCP server. It's optional in the draft and in the MCP extension, but if present, the MCP extension requires it to be the server's resource identifier from its metadata.
- **`scope`** is the set of the app's scopes Claude wants. These are the app's scope names, not Okta's.
- **Client authentication** is required. The draft says the IdP MUST authenticate the client and reject the request with `invalid_client` otherwise. The example shows `private_key_jwt`; Okta's guide uses it too, though other client authentication methods work. On Okta, the request goes to the **org authorization server** (`/oauth2/v1/token`). Sending it to a custom authorization server such as `/oauth2/default` fails.

This is the moment the enterprise gets its say. Before issuing anything, the IdP checks that the subject token is valid and was issued to *this* client (the ID token's `aud` must match the authenticated `client_id`), that the audience is an app it knows, and that its policy lets this client act for this user toward this app with these scopes. In Okta that policy lives in a resource connection between the AI agent (Claude) and the resource app. A resource that the connection doesn't govern is `invalid_target`; scopes the connection doesn't allow are refused.

If everything passes:

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "issued_token_type": "urn:ietf:params:oauth:token-type:id-jag",
  "access_token": "eyJhbGciOiJSUzI1NiIsInR5cCI6Im9hdXRoLWlkLWphZytqd3Qi…",
  "token_type": "N_A",
  "scope": "tasks.read",
  "expires_in": 300
}
```

Two details here are worth a second look.

The ID-JAG comes back in a field called `access_token`, but `token_type` is `N_A`. RFC 8693 requires the response field to be named `access_token` even when the issued token isn't one, and `N_A` ("not applicable") is how it says so. An ID-JAG is not an access token. Nothing should accept it as a bearer token for an API.

The granted `scope` is smaller than the requested one. Policy can narrow the request, and here it allowed `tasks.read` but not `tasks.write`. The response says so, and the ID-JAG carries only what was granted.

## Inside the ID-JAG

```json
// ID-JAG issued by Okta for Tracker
header: { "alg": "RS256", "kid": "Xk2mQ9vT", "typ": "oauth-id-jag+jwt" }
claims: { "iss": "https://acme.okta.com",
          "sub": "00u8f3k2lqZr1Tx9e4x7",
          "email": "dana@acme.example",
          "aud": "https://auth.tracker.example",
          "resource": "https://mcp.tracker.example/mcp",
          "client_id": "https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client",
          "scope": "tasks.read",
          "auth_time": 1797343080,
          "amr": ["pwd", "okta_verify"],
          "jti": "a1c9e0f4-7d2b-4e8a-9b51-3f6d0c27e8aa",
          "iat": 1797343360, "exp": 1797343660 }
```

It looks a lot like the ID token from step 0, which is the point: it's an identity assertion about the same user, from the same issuer. Here's what's different.

**The `typ` header is `oauth-id-jag+jwt`.** The draft makes this mandatory, and the resource authorization server must reject anything else. Without it, an ID-JAG and an ID token would be two JWTs signed by the same keys with overlapping claims, and a sloppy validator could be tricked into accepting one as the other. Explicit typing is the standard defence against that kind of cross-JWT confusion ([RFC 8725](https://datatracker.ietf.org/doc/html/rfc8725), section 3.11).

**`aud` is the app's authorization server, not Claude.** The ID token was addressed to Claude. The ID-JAG is addressed to `https://auth.tracker.example`, and its validator must check that `aud` is its own issuer identifier, exactly. An ID-JAG minted for one app is useless at another.

**`resource` narrows it further, to one MCP server.** One authorization server can protect many MCP servers, a production one and a staging one, say. `aud` picks the authorization server; `resource` picks the server inside it. The access token issued in step 3 must be audience-restricted to that resource.

**`client_id` is not Claude's Okta client ID.** This one catches people out. Claude authenticated to Okta as `0oa9claudeweb1Ex4x7`, but the ID-JAG carries the client ID that *Tracker* knows Claude by. Claude typically registers with MCP authorization servers using a [Client ID Metadata Document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/), so its client ID at Tracker is a URL. When it authenticates with `private_key_jwt`, that URL is `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client`. Okta stores that mapping as part of the resource connection (the "external client ID" of the agent in the resource app), and writes it into every ID-JAG it issues for that app. The IdP is translating the client's identity from its own namespace into the app's.

**`sub` must mean the same user to the app.** The draft requires the ID-JAG's `sub` to be the same subject identifier the app would receive if the user signed in to it through SSO from the same IdP. That's what lets the app find the account without guessing: it already links `(iss, sub)` to a user from ordinary SSO. `email` is there as a fallback for linking accounts that predate SSO, and the MCP extension describes it that way.

**`jti` and a five-minute `exp`.** The ID-JAG is short-lived and carries a unique ID so the receiver can refuse to accept it twice.

**`auth_time` and `amr` travel with it.** The app can see when and how the user actually authenticated, not just that they did. The draft has a section on step-up authentication for when policy wants a fresher or stronger login than the one the subject token reflects.

Optional claims not shown here include `tenant` and `aud_tenant` for multi-tenant issuers and apps, `sub_id` for apps that know their users by a SAML NameID, `authorization_details` for [RFC 9396](https://datatracker.ietf.org/doc/html/rfc9396) rich authorization requests, `cnf` for sender-constrained ID-JAGs, and `act` for naming an actor distinct from the subject, which we'll come back to.

## Step 3: The JWT bearer grant at the app

Claude now takes the ID-JAG to the app's token endpoint, using the JWT bearer grant from RFC 7523:

```http
POST /oauth/token HTTP/1.1
Host: auth.tracker.example
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer
&assertion=eyJhbGciOiJSUzI1NiIsInR5cCI6Im9hdXRoLWlkLWphZytqd3Qi…
&resource=https://mcp.tracker.example/mcp
&scope=tasks.read
&client_id=https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=eyJhbGciOiJFUzI1NiIs…
```

Note there are two JWTs in this request. The `assertion` is the ID-JAG: signed by Okta, about the user. The `client_assertion` is Claude's own `private_key_jwt`: signed by Claude, about Claude, verified against the keys published from Claude's client metadata document. One proves who the user is and that the IdP approved this access; the other proves who is presenting it.

The authorization server's checks, in the order Claude's connector documentation recommends running them:

1. **Issuer.** `iss` exactly matches an issuer this customer's workspace trusts. Exact means the whole URL, path included. Before anything else, the app has to know which IdP this customer uses, so each workspace admin registers their issuer in the app's settings.
2. **Keys.** Fetch the issuer's discovery document, confirm its `issuer` matches, and get the signing keys from its `jwks_uri`. For Okta's org authorization server, that's `https://acme.okta.com/oauth2/v1/keys`. Ignore any key or key URL in the JWT header.
3. **Signature.** Verify it, allowing only expected algorithms (ES256, RS256) and never `none` or an HMAC algorithm.
4. **Type.** `typ` is `oauth-id-jag+jwt`.
5. **Audience.** `aud` is this server's own `issuer`, exactly as published.
6. **Client.** The `client_id` claim equals the client that authenticated on this request.
7. **Subject.** `sub` is present.
8. **Time.** `exp` hasn't passed, `iat` isn't in the future, with a small clock skew allowance.
9. **Replay.** This `jti` from this issuer hasn't been seen before. Remember it until it expires.
10. **Resource.** The `resource` claim and the request's `resource` parameter both name one of this app's MCP servers.

Then it maps `(iss, sub)` to a user in that customer's workspace, applies its own authorization on top of the IdP's (the user still needs a seat and the right role in Tracker), and answers:

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "access_token": "trk_at_7Hq2vN0cLw9sXr4ZbE1mYpK8",
  "token_type": "Bearer",
  "expires_in": 3600,
  "scope": "tasks.read"
}
```

That's Tracker's own access token, in Tracker's own format. It may be a JWT or an opaque string. Claude doesn't need to know.

What's missing is as important as what's there: **there is no refresh token**. The draft says the resource authorization server SHOULD NOT issue one for this grant, and Claude's connector documentation says not to. When the access token expires, Claude goes back to step 2 and asks the IdP again. Every hour, or whatever lifetime the app chooses, the IdP's policy gets re-evaluated.

Error handling is split cleanly. `invalid_grant` means something about the ID-JAG failed validation and a fresh one might work. `access_denied` means the ID-JAG was fine but the user or client isn't allowed, and asking again won't help.

## Step 4: Calling the MCP server

From here on, it's ordinary MCP:

```http
POST /mcp HTTP/1.1
Host: mcp.tracker.example
Authorization: Bearer trk_at_7Hq2vN0cLw9sXr4ZbE1mYpK8
Content-Type: application/json

{"jsonrpc":"2.0","id":7,"method":"tools/call",
 "params":{"name":"list_tasks","arguments":{"assignee":"me","status":"open"}}}
```

The MCP server validates the access token exactly as it would after an interactive login. It never sees the ID-JAG and doesn't need to know XAA exists. All the new logic sits in the two authorization servers.

## Two kinds of issuer

Everything above is what Claude calls **IdP-managed** auto-connect: the customer's IdP signs the ID-JAG. Claude also supports a second kind, **Claude-issued**, where Claude itself signs the assertion under an issuer URL unique to the customer's Claude organization:

```json
// Claude-issued identity assertion (from Claude's connector docs)
claims: { "iss": "https://identity.anthropic.com/issuers/<issuer-id>",
          "sub": "abcdefghijklmnopqrstuvwxyz",
          "email": "alex@example.com",
          "aud": ["https://auth.example.com"],
          "client_id": "your-registered-client-id",
          "resource": "https://mcp.example.com",
          "scope": "read write",
          "aud_tenant": "your-tenant-id",
          "iat": 1790000000, "exp": 1790000045,
          "jti": "ABCDEFGHIJKLMNOPQRSTUVWXYZ" }
```

The format and the JWT bearer exchange at the app are identical. Note the 45-second lifetime. What's different is who is vouching, and for what:

- **The issuer is Claude, not the IdP.** There's no token exchange at an IdP, so no IdP policy is evaluated per connector. Claude's documentation says this mode checks Claude organization membership only and doesn't enforce SSO, MFA or the app's own sign-in rules.
- **`sub` is opaque, so users are matched by `email`.** The app must find the account by email address, which is only safe if the app has verified that address, or the customer has verified the email domain with the app. Claude's docs spell out why: an issuer URL isn't a secret, and anyone who controls an issuer can put any address in `email`.
- **Issuer URLs differ only by path.** Every Claude organization's issuer is on the same host, `identity.anthropic.com`. An app that matches issuers by host, or by prefix, lets one customer's users into another customer's workspace. Exact string matching on the full URL isn't a nicety here.

Claude-issued assertions are the easier path for organizations without an IdP that supports XAA. IdP-issued ones are where the enterprise policy story in this post actually holds.

## What changes for the security team

Reading the wire format closely surfaces some consequences the product pages don't dwell on.

**The grant record moves.** With interactive OAuth, "Dana granted Claude `tasks.write` on Tracker" is a row in Tracker's connected-apps page. With XAA there is no per-user grant in Tracker at all. The authorization decision is the IdP policy plus its token issuance log. The MCP extension's security considerations put it plainly: the IdP sees token issuance, not the MCP traffic that follows. Access reviews that enumerate grants inside each SaaS app will find less than before, and need to read the IdP's policy and logs instead.

**Revocation is bounded by token lifetimes, not instant.** Remove Dana from the group that the policy keys on, and the next token exchange fails. But Tracker's access token, already issued, stays valid until it expires. The worst case is roughly the access token's remaining lifetime, plus the ID-JAG's lifetime if the app doesn't enforce single-use `jti` (the draft allows an app to accept the same ID-JAG again until it expires). Keeping that window small means asking each app to keep access tokens short-lived and to enforce `jti`. Claude's connector guidance suggests an hour, and requires `jti` replay checks. Compare that with the interactive model, though, where revocation in the IdP did nothing to a refresh token sitting in Claude for months.

**The long-lived credential changes shape.** Claude still needs something long-lived to keep requesting ID-JAGs after the morning's ID token expires, which in practice means an IdP session or an IdP refresh token (both are valid subject tokens under the draft). So instead of N refresh tokens, one per user per app, scattered across N authorization servers, there's one credential per user, held at the IdP and checked against policy on every use. That's a real improvement, and it concentrates the risk in one place. That IdP credential, and the client authentication that goes with it, become the thing to protect.

**Client authentication at the app matters more than it looks.** Check 6 compares the `client_id` claim with the client that authenticated. If the app lets Claude in as a public client (its metadata lists `none` as an authentication method and Claude sends just a `client_id`), that check is a string comparison against a publicly known URL, and the ID-JAG is effectively a bearer token for its lifetime. The draft says the resource authorization server MUST reject a request that has neither client authentication nor a sender-constrained ID-JAG. Claude publishes a `confidential_client` metadata document with signing keys for exactly this reason. Apps should require it.

**The user is the subject. The agent is a client ID.** Nothing in the ID-JAG above says that a model, not Dana, is going to decide which tools to call. The only trace is `client_id`. The draft defines an optional `act` claim for naming an actor separately from the subject, and Okta documents `act` with an `ai_agent` profile in its ID-JAG validation guide, but nothing requires it, and the app's audit log will typically just say "Dana, via Claude." If you want to distinguish agent actions from human ones downstream, check whether your IdP and apps populate and log `act`.

**Group membership is now an access grant to N apps.** Under consent, each user opted in per app. Under XAA, adding someone to a group grants them every app the policy attaches to that group, with no prompt. Somebody needs to own those groups as access decisions, not just as distribution lists.

## What's still moving

The ID-JAG draft is a working group draft, not an RFC. Version -06 was published on 31 October 2026, and parameter names have changed during its life. The MCP extension is stable, but it was written against an earlier revision of the draft (-04). If you're building a resource authorization server, implement against the current draft and test against [xaa.dev](https://xaa.dev), Okta's public Cross App Access sandbox.

A few areas to watch:

- **Sender-constrained ID-JAGs.** The draft describes binding the ID-JAG to a DPoP key or an mTLS certificate, so a stolen one can't be redeemed by anyone else. Check that your IdP and apps support it before relying on it.
- **SAML-only apps and IdPs.** The draft allows a SAML assertion as the subject token, and `sub_id` lets the ID-JAG carry a SAML NameID for apps that know users that way. The MCP extension routes SAML through an IdP refresh token instead.
- **More identity providers.** Okta is the only IdP that issues ID-JAGs for Claude today. Claude's documentation tells connector builders not to hardcode Okta, and the draft is IdP-neutral.
- **Actor claims.** `act` exists. Whether IdPs, clients and apps use it consistently is what will decide whether "which agent did this?" has a good answer.

## References

- [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/): Identity Assertion JWT Authorization Grant (ID-JAG)
- [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693): OAuth 2.0 Token Exchange
- [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523): JWT Profile for OAuth 2.0 Client Authentication and Authorization Grants
- [RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728): OAuth 2.0 Protected Resource Metadata
- [MCP Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization) and its [specification](https://github.com/modelcontextprotocol/ext-auth/blob/main/specification/stable/enterprise-managed-authorization.mdx)
- [Claude: Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders) and [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins)
- Okta: [Request an ID-JAG with token exchange](https://developer.okta.com/docs/guides/xaa-request-token-ex/openidconnect/main/), [Validate an ID-JAG](https://developer.okta.com/docs/guides/xaa-validate-id-jag/main/), [Cross App Access for AI agents](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/)
