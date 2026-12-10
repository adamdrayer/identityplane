---
title: "Cross-App Access on the wire: how Claude reaches your apps without a consent screen"
description: "A request-by-request walk through Enterprise-Managed Authorization for MCP: token exchange at the IdP, the ID-JAG it returns, and the JWT bearer grant that turns it into an access token."
date: 2026-12-15
tags: [oauth, xaa, mcp, ai-agents]
---

## Without EMA or XAA: one consent screen per user, per MCP server

Most people connect Claude to an MCP server the same way they connect any app to any other app: with plain OAuth. They add the MCP server, get sent to its sign-in page, approve a consent screen, and Claude walks away with tokens for that one user and that one MCP server. Nothing about it involves Enterprise-Managed Authorization (EMA) or Cross-App Access (XAA), and it's worth walking through first, because XAA reuses most of it and only replaces the part in the middle.

Our example is a task tracker. Its MCP server is `https://mcp.tracker.example/mcp`, and the OAuth authorization server that protects it is `https://auth.tracker.example`. Nothing about it needs to be SaaS; any MCP server protected by OAuth works the same way.

### Adding the server

In Claude on the web, desktop or mobile, a user either clicks **Connect** on a connector from the directory or adds a custom connector by pasting the server's URL. In Claude Code, it's one command, followed by a sign-in from inside a session:

```bash
claude mcp add --transport http tracker https://mcp.tracker.example/mcp
```

```text
/mcp
```

This works as-is when the MCP server's authorization server supports CIMD or DCR (more on those below), because Claude Code picks them up from its metadata. When it supports neither, the command also needs the credentials of a pre-registered client.

Whichever way the MCP server is added, Claude starts with nothing but a URL. Everything else, including which authorization server protects the MCP server and how Claude can register with it, it learns from metadata documents it discovers from that URL.

### Getting a client ID

Before the MCP server's authorization server will issue anything, it has to know Claude as a client: every authorization request and token request carries a `client_id`. The current MCP authorization spec lists the options in the order a client should try them:

1. **A pre-registered client.** Someone created an OAuth client for Claude in the MCP server's authorization server ahead of time: the vendor, for a connector in Claude's directory, or the customer, for a custom connector.
2. **Client ID Metadata Document** (CIMD). If the MCP server's authorization server says `"client_id_metadata_document_supported": true` in its metadata, Claude's `client_id` is simply a URL, and the authorization server fetches the JSON document at that URL to learn Claude's name and redirect URIs. Claude on the web, desktop and mobile uses `https://claude.ai/oauth/mcp-oauth-client-metadata`; Claude Code has its own, `https://claude.ai/oauth/claude-code-client-metadata`.
3. **Dynamic Client Registration** ([RFC 7591](https://datatracker.ietf.org/doc/html/rfc7591)). If the metadata lists a `registration_endpoint`, Claude registers itself on the spot and gets a fresh `client_id` back. DCR is on its way out: the 2026-07-28 revision of the MCP spec deprecated it in favor of CIMD, keeping it only for backwards compatibility for at least another year.
4. **Ask the user.** If none of the above works, the user has to supply the client details themselves.

CIMD vs DCR deserves its own post, and will get one. In both cases, Claude gets a client ID on its own and the user never sees it.

If the MCP server's authorization server supports neither, the client must be pre-registered: someone creates an OAuth client for Claude in its admin console, with Claude's redirect URI, and gets back a client ID, plus a client secret if the server treats Claude as a confidential client. Then those credentials have to reach Claude in one of two ways. In a Team or Enterprise organization, an admin can enter them once, when setting up the connector for everyone. Otherwise, the user has to have them beforehand and supply them when adding the MCP server.

In Claude Code, they're flags on the same command:

```bash
claude mcp add --transport http \
  --client-id 9f1c2e7a-tracker-claude --client-secret --callback-port 8080 \
  tracker https://mcp.tracker.example/mcp
```

`--client-secret` takes no value on the command line. Claude Code prompts for it with masked input, or reads it from the `MCP_CLIENT_SECRET` environment variable, so it stays out of shell history. Once added, the secret is stored in the macOS keychain, or in a credentials file on other platforms, not in Claude Code's MCP config.

The callback port has to be agreed in advance too. Claude Code receives the authorization code on a loopback address, `http://localhost:8080/callback` here. A pre-registered client must have that exact redirect URI on file, so whoever registers the client and whoever runs the command need to use the same port. Without `--callback-port`, Claude Code picks a random port, which only works with CIMD or DCR.

In Claude on the web, desktop or mobile, the client ID and secret go into the custom connector's advanced settings, and the redirect URI to register is `https://claude.ai/api/mcp/auth_callback`.

One more variation: if the MCP server is listed in Claude's connector directory, its vendor can register a client and give the credentials to Anthropic, and then nobody at the customer ever handles them.

### Sign-in and consent

With a client ID, Claude sends the user's browser to the authorization endpoint, using Authorization Code with PKCE:

```http
GET /oauth/authorize?response_type=code
  &client_id=https://claude.ai/oauth/mcp-oauth-client-metadata
  &redirect_uri=https://claude.ai/api/mcp/auth_callback
  &scope=tasks.read tasks.write
  &resource=https://mcp.tracker.example/mcp
  &state=Zq3…&code_challenge=E9Mel…
  &code_challenge_method=S256 HTTP/1.1
Host: auth.tracker.example
```

This is the request from Claude on the web. Claude Code's is the same except for the `client_id` and its loopback `redirect_uri`.

The user is redirected to Tracker and signs in, if they don't already have a session there (which may itself mean an SSO trip to the company IdP), then approves the consent screen and is redirected back to Claude with an authorization code. Claude redeems it.

Claude's request:

```http
POST /oauth/token HTTP/1.1
Host: auth.tracker.example
Content-Type: application/x-www-form-urlencoded

grant_type=authorization_code
&code=SplxlOBeZQQYbYS6WxSbIA
&redirect_uri=https://claude.ai/api/mcp/auth_callback
&client_id=https://claude.ai/oauth/mcp-oauth-client-metadata
&code_verifier=dBjftJeZ4CVP…
&resource=https://mcp.tracker.example/mcp
```

Tracker's response:

```http
HTTP/1.1 200 OK
Content-Type: application/json

{
  "access_token": "trk_at_Lp4…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "trk_rt_9Vx…",
  "scope": "tasks.read tasks.write"
}
```

### What that leaves behind

Claude now holds a refresh token for this user at this server, and uses it to get new access tokens for as long as the server lets it live, often months. Claude Code keeps its copy on the user's machine; Claude on the web keeps it on Anthropic's side. The grant is recorded inside Tracker. The IdP saw, at most, the user signing in to Tracker. It never saw a decision about whether Claude should be allowed in, because it was never asked.

That's fine for one person. In a company, every employee repeats it for every server, every grant lives in a different admin console, and the identity team that runs SSO has no say in any of it. Cross-App Access is the fix: the IdP, not the user, decides whether Claude gets in, and the consent screen goes away.

## Enterprise-Managed Authorization and Cross-App Access

**Cross-App Access** puts the IdP back in the middle. Claude asks the IdP, not the user, for permission to reach a server on the user's behalf. The IdP checks its policy and, if the answer is yes, hands back a signed, short-lived JWT that Tracker's authorization server accepts in place of an interactive login. That JWT is an **ID-JAG**: an Identity Assertion JWT Authorization Grant.

The pattern is defined in an IETF OAuth working group draft, [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/) (version -06 at the time of writing). The Model Context Protocol adopted it as the [Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization), and Claude implements that extension for its connectors, with Okta as the first supported identity provider. Okta's product name for the pattern is Cross App Access; MCP calls it Enterprise-Managed Authorization; Claude's admin console calls it **Auto-connect**. Same protocol.

An admin sets it up once per connector for the whole organization, and the connectors it covers work in Claude on the web, desktop and mobile and in Claude Code alike. Users never see a consent screen, and never need to know a client ID.

One scope note before the details. Everything here is about MCP servers protected by their own authorization servers, like Tracker's: apps outside Okta. An MCP server protected by an Okta custom authorization server is a different setup, where Okta issues the access token itself, and it's out of scope for this post.

This is part 1 of 2. It follows the protocol on the wire. Part 2, later this week, walks through configuring the whole thing in Okta and Claude, step by step.

## The cast

With Enterprise-Managed Authorization, four parties take part, and two of them are authorization servers. Keeping the two apart is most of the work in understanding this flow.

| Role | In this post | What it does |
|---|---|---|
| Client | Claude | Signs the user in via SSO, then requests access to MCP servers |
| IdP (Okta's authorization server) | `https://acme.okta.com` | Authenticates the user, evaluates policy, issues the ID-JAG |
| Tracker's authorization server | `https://auth.tracker.example` | The app's own OAuth server. Accepts the ID-JAG, issues an access token |
| Resource server | `https://mcp.tracker.example/mcp` | The app's MCP server. Accepts the access token |

Tracker's authorization server never accepts an Okta access token. What it accepts is the ID-JAG, a signed assertion from Okta that is deliberately *not* an access token, and it trades that for an access token of its own. The MCP server never sees an Okta token of any kind. The app keeps issuing its own tokens, with its own scopes and lifetimes, exactly as it does after an interactive login. What changes is *what it accepts as proof* before issuing one.

The whole exchange, in order:

<figure style="margin:1.5rem 0;overflow-x:auto"><svg viewBox="0 0 680 542" role="img" aria-labelledby="xaa-seq-title" xmlns="http://www.w3.org/2000/svg" style="width:100%;min-width:560px;height:auto;font-family:var(--sans)"><title id="xaa-seq-title">Sequence: Claude signs in to Okta with SAML, trades the assertion for a refresh token, exchanges it for an ID-JAG, redeems the ID-JAG at Tracker's authorization server for an access token, then calls Tracker's MCP server.</title><defs><marker id="xaa-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--accent)"/></marker><marker id="xaa-arr2" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--muted)"/></marker></defs><rect x="8" y="76" width="664" height="152" rx="8" style="fill:var(--accent-soft)"/><rect x="8" y="228" width="664" height="220" rx="8" style="fill:var(--accent-soft)"/><line x1="80" y1="56" x2="80" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="10" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="80" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Claude</text><text x="80" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">client</text><line x1="250" y1="56" x2="250" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="180" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="250" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Okta</text><text x="250" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">IdP</text><line x1="430" y1="56" x2="430" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="360" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="430" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Tracker AS</text><text x="430" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">app authorization server</text><line x1="600" y1="56" x2="600" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="530" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="600" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Tracker MCP</text><text x="600" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">MCP server</text><rect x="540.8" y="80" width="123.2" height="18" rx="9" style="fill:var(--surface);stroke:var(--rule)"/><text x="602.4" y="93" text-anchor="middle" style="fill:var(--muted);font-size:11px;font-family:var(--mono)">once per sign-in</text><rect x="279.5" y="232" width="384.5" height="18" rx="9" style="fill:var(--surface);stroke:var(--rule)"/><text x="471.75" y="245" text-anchor="middle" style="fill:var(--muted);font-size:11px;font-family:var(--mono)">per MCP server, and again when the access token expires</text><line x1="84" y1="112" x2="246" y2="112" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="106" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">1. SAML sign-in</text><line x1="246" y1="146" x2="84" y2="146" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="140" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">SAML assertion</text><line x1="84" y1="180" x2="246" y2="180" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="174" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">2. assertion → refresh token</text><line x1="246" y1="214" x2="84" y2="214" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="208" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">IdP refresh token</text><line x1="84" y1="264" x2="246" y2="264" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="258" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">3. token exchange</text><rect x="199.0" y="286" width="102" height="22" rx="11" style="fill:var(--bg);stroke:var(--accent)"/><text x="250" y="301" text-anchor="middle" style="fill:var(--accent);font-size:11px;font-family:var(--mono)">policy check</text><line x1="246" y1="332" x2="84" y2="332" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="326" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">ID-JAG</text><line x1="84" y1="366" x2="426" y2="366" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="255.0" y="360" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">4. JWT bearer grant (ID-JAG)</text><rect x="368.5" y="388" width="123" height="22" rx="11" style="fill:var(--bg);stroke:var(--accent)"/><text x="430" y="403" text-anchor="middle" style="fill:var(--accent);font-size:11px;font-family:var(--mono)">validate ID-JAG</text><line x1="426" y1="434" x2="84" y2="434" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="255.0" y="428" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">access token</text><line x1="84" y1="468" x2="596" y2="468" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="340.0" y="462" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">5. tools/call + Bearer token</text><line x1="596" y1="502" x2="84" y2="502" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="340.0" y="496" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">result</text></svg></figure>

Claude finds Tracker's authorization server just as before, and steps 1 and 2 happen once per sign-in, not once per connector. Steps 3 to 5 repeat for each MCP server, and whenever an access token expires.

What's different is what Tracker's authorization server advertises in its metadata:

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
  "client_id_metadata_document_supported": true,
  "token_endpoint_auth_methods_supported": ["private_key_jwt", "none"]
}
```

`urn:ietf:params:oauth:grant-type:jwt-bearer` in `grant_types_supported` says the server accepts a signed JWT as an authorization grant ([RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523)). `authorization_grant_profiles_supported` is new in the ID-JAG draft and says *which kind* of JWT grant: the ID-JAG profile. The draft is explicit that advertising the profile is not a promise to accept any particular issuer. Each customer still has to tell the app which IdP it trusts, which comes up again in step 4.

Client registration narrows too. For Enterprise-Managed Authorization, Claude's connector documentation says Tracker must know Claude through CIMD or a pre-registered client.

Two strings from the discovery matter from here on. Tracker's authorization server's `issuer`, `https://auth.tracker.example`, becomes the ID-JAG's **audience**. The MCP server's own identifier, its `resource`, `https://mcp.tracker.example/mcp`, becomes its **resource**. They are different things, and the protocol keeps them apart on purpose.

## Step 1: The user signs in to Claude with SAML

None of this works unless the user signed in to Claude through the company IdP. SSO between Okta and Claude runs through a SAML app for Claude in Okta (part 2 covers setting it up). Each sign-in leaves Claude with a SAML assertion from Okta, trimmed here to the parts that matter:

```xml
<saml:Assertion ID="id1797343092" IssueInstant="2026-12-15T13:58:12Z" Version="2.0">
  <saml:Issuer>http://www.okta.com/exk9claude1Ex4x7</saml:Issuer>
  <ds:Signature>…</ds:Signature>
  <saml:Subject>
    <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">dana@acme.example</saml:NameID>
  </saml:Subject>
  <saml:Conditions NotBefore="2026-12-15T13:53:12Z" NotOnOrAfter="2026-12-15T14:03:12Z">
    <saml:AudienceRestriction>
      <saml:Audience>0oa9claude1Ex4x7</saml:Audience>
    </saml:AudienceRestriction>
  </saml:Conditions>
  <saml:AuthnStatement AuthnInstant="2026-12-15T13:58:00Z">…</saml:AuthnStatement>
</saml:Assertion>
```

The `Audience`, `0oa9claude1Ex4x7`, is the client ID of Claude's SAML app in Okta.

## Step 2: Trade the SAML assertion for a refresh token

The SAML assertion only exists for the SSO login and expires within minutes, so Claude doesn't use it to request ID-JAGs. Instead, it exchanges the assertion once, right after sign-in while it's still valid, for an Okta refresh token, and redeems that refresh token for an ID-JAG whenever it needs one (draft section 4.5).

This is the point where Claude stops being just an app that users sign in to. In Okta, Claude is also registered as an AI agent identity, linked to its SAML app so the two share one client ID, and it authenticates with a key pair: Okta holds the public key, and the private key never leaves Claude. Part 2 covers that setup.

The first exchange is an [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693) token exchange: "here is a token I have, give me a token of a different type."

```http
POST /oauth2/v1/token HTTP/1.1
Host: acme.okta.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&requested_token_type=urn:ietf:params:oauth:token-type:refresh_token
&subject_token=PHNhbWw6QXNzZXJ0aW9uIElEPSJpZDE3OTcz…
&subject_token_type=urn:ietf:params:oauth:token-type:saml2
&scope=openid offline_access
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=eyJhbGciOiJSUzI1NiIs…
```

(Form values are shown unencoded for readability. On the wire, the colons, slashes and spaces are percent-encoded.)

The `subject_token` is the base64-encoded `<saml:Assertion>` element on its own, not the whole SAML response around it.

The client authenticates with a `client_assertion`: a short JWT that Claude builds and signs with its private key, and that Okta verifies with the public key pasted into the agent's settings earlier:

```json
header: { "alg": "RS256", "kid": "claude-xaa-2026-12", "typ": "JWT" }
claims: { "iss": "0oa9claude1Ex4x7",
          "sub": "0oa9claude1Ex4x7",
          "aud": "https://acme.okta.com/oauth2/v1/token",
          "jti": "c41e9a7d-…",
          "iat": 1797343093, "exp": 1797343393 }
```

`iss` and `sub` are Claude's client ID in Okta, `aud` is Okta's token endpoint, and the `kid` must match the key on file. Before issuing anything, Okta also checks that the SAML assertion's `Audience` is that same client ID. Otherwise a client could replay an assertion that was issued to some other SAML app.

```http
HTTP/1.1 200 OK
Content-Type: application/json
Cache-Control: no-store

{
  "issued_token_type": "urn:ietf:params:oauth:token-type:refresh_token",
  "access_token": "rt.Wq0vB8kE2nX…",
  "token_type": "N_A",
  "scope": "openid offline_access"
}
```

The refresh token comes back in a field called `access_token`, with `token_type` set to `N_A`. That's not a mistake. RFC 8693 requires it.

This refresh token is the long-lived credential in the new model: one per user, held by Claude, issued by the IdP. Hold on to that thought for the security section.

## Step 3: Token exchange for an ID-JAG

Now Claude asks Okta for an ID-JAG for Tracker, using the refresh token as evidence that the user still has a valid session with the IdP:

```http
POST /oauth2/v1/token HTTP/1.1
Host: acme.okta.com
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:token-exchange
&requested_token_type=urn:ietf:params:oauth:token-type:id-jag
&subject_token=rt.Wq0vB8kE2nX…
&subject_token_type=urn:ietf:params:oauth:token-type:refresh_token
&audience=https://auth.tracker.example
&resource=https://mcp.tracker.example/mcp
&scope=tasks.read tasks.write
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=eyJhbGciOiJSUzI1NiIs…
```

Parameter by parameter:

- **`grant_type`** is token exchange again.
- **`requested_token_type`** is where it becomes ID-JAG-specific: `urn:ietf:params:oauth:token-type:id-jag`.
- **`subject_token`** and **`subject_token_type`** carry the refresh token from step 2. An OIDC client would send its ID token here instead, with `subject_token_type` set to `urn:ietf:params:oauth:token-type:id_token`.
- **`audience`** is the *issuer* of Tracker's authorization server, from discovery. The IdP uses it to look up which app the client is asking for. The draft allows exactly one value; more than one is `invalid_request`.
- **`resource`** is the MCP server. It's optional in the draft and in the MCP extension, but if present, the MCP extension requires it to be the server's resource identifier from its metadata.
- **`scope`** is the set of the app's scopes Claude wants. These are Tracker's scope names, not Okta's.
- **Client authentication** is required. The `client_assertion` is the same kind of signed JWT as in step 2, freshly built. The draft says the IdP MUST authenticate the client and reject the request with `invalid_client` otherwise.

**ID-JAGs are only ever issued by Okta's org authorization server** (`https://acme.okta.com/oauth2/v1/token`), **never by a custom authorization server** such as `/oauth2/default`. Both token exchanges in this post, steps 2 and 3, go to the org authorization server. Sending either one to a custom authorization server fails.

This is the moment the enterprise gets its say. Before issuing anything, the IdP checks that the refresh token is its own, bound to this client, unexpired and unrevoked; that the audience is an app it knows; and that its policy lets this client act for this user toward this app with these scopes. Okta only does this for an audience it knows: Tracker has to be registered in Okta as an app with Cross App Access enabled, with an issuer URL that matches the `audience`, and Claude's AI agent identity needs a resource connection to it. That resource connection is where the policy lives (part 2 covers both). A resource that the connection doesn't govern is `invalid_target`; scopes the connection doesn't allow are refused. The draft also says the IdP should rebuild the user's claims from current data when the subject token is a refresh token, so an ID-JAG reflects today's attributes, not the ones from the morning's sign-in.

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

Again the token arrives as `access_token` with `token_type` `N_A`. An ID-JAG is not an access token, and nothing should accept it as a bearer token for an API.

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

Note the issuer: the org authorization server, `https://acme.okta.com`, with no `/oauth2/...` path. If you've seen an OIDC ID token from Okta, this will look familiar, and that's the point: it's an identity assertion about the same user, from the same issuer, in the same signed JWT format. Here's what's different.

**The `typ` header is `oauth-id-jag+jwt`.** The draft makes this mandatory, and Tracker's authorization server must reject anything else. Without it, an ID-JAG and an ID token would be two JWTs signed by the same keys with overlapping claims, and a sloppy validator could be tricked into accepting one as the other. Explicit typing is the standard defence against that kind of cross-JWT confusion ([RFC 8725](https://datatracker.ietf.org/doc/html/rfc8725), section 3.11).

**`aud` is Tracker's authorization server, not Claude.** The SAML assertion from step 1 was addressed to Claude. The ID-JAG is addressed to `https://auth.tracker.example`, and its validator must check that `aud` is its own issuer identifier, exactly. An ID-JAG minted for one app is useless at another.

**`resource` narrows it further, to one MCP server.** One authorization server can protect many MCP servers, a production one and a staging one, say. `aud` picks the authorization server; `resource` picks the MCP server behind it. The access token issued in step 4 must be audience-restricted to that resource.

**`client_id` is not Claude's Okta client ID.** This one catches people out. Claude authenticated to Okta as `0oa9claude1Ex4x7`, but the ID-JAG carries the client ID that *Tracker* knows Claude by. Claude typically registers with MCP authorization servers using a [Client ID Metadata Document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/), so its client ID at Tracker is a URL. When it authenticates with `private_key_jwt`, that URL is `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client`. Okta stores that mapping as part of the resource connection (the "external client ID" of the agent in the resource app), and writes it into every ID-JAG it issues for that app. The IdP is translating the client's identity from its own namespace into the app's.

**`sub` must mean the same user to the app.** The draft requires the ID-JAG's `sub` to be the same subject identifier the app would receive if the user signed in to it through SSO from the same IdP. That's what lets the app find the account without guessing: it already links `(iss, sub)` to a user from ordinary SSO. `email` is there as a fallback for linking accounts that predate SSO, and the MCP extension describes it that way.

**`jti` and a five-minute `exp`.** The ID-JAG is short-lived and carries a unique ID so the receiver can refuse to accept it twice.

**`auth_time` and `amr` travel with it.** The app can see when and how the user actually authenticated, not just that they did. The draft has a section on step-up authentication for when policy wants a fresher or stronger login than the one the subject token reflects.

Optional claims not shown here include `tenant` and `aud_tenant` for multi-tenant issuers and apps, `sub_id` for apps that know their users by a SAML NameID, `authorization_details` for [RFC 9396](https://datatracker.ietf.org/doc/html/rfc9396) rich authorization requests, `cnf` for sender-constrained ID-JAGs, and `act` for naming an actor distinct from the subject, which we'll come back to.

## Step 4: The JWT bearer grant at the app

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

Tracker's authorization server runs these checks, in the order Claude's connector documentation recommends running them:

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

What's missing is as important as what's there: **there is no refresh token**. The draft says Tracker's authorization server SHOULD NOT issue one for this grant, and Claude's connector documentation says not to. When the access token expires, Claude goes back to step 3 and asks the IdP again, using the same IdP refresh token. Every hour, or whatever lifetime the app chooses, the IdP's policy gets re-evaluated.

Error handling is split cleanly. `invalid_grant` means something about the ID-JAG failed validation and a fresh one might work. `access_denied` means the ID-JAG was fine but the user or client isn't allowed, and asking again won't help.

## Step 5: Calling the MCP server

From here on, it's ordinary MCP:

```http
POST /mcp HTTP/1.1
Host: mcp.tracker.example
Authorization: Bearer trk_at_7Hq2vN0cLw9sXr4ZbE1mYpK8
Content-Type: application/json

{"jsonrpc":"2.0","id":7,"method":"tools/call",
 "params":{"name":"list_tasks","arguments":{"assignee":"me","status":"open"}}}
```

The MCP server validates the access token exactly as it would after an interactive login. It never sees the ID-JAG and doesn't need to know XAA exists. All the new logic sits in Okta and in Tracker's authorization server.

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

**The long-lived credential changes shape.** Claude still needs something long-lived to keep requesting ID-JAGs after the SAML assertion has expired: the IdP refresh token from step 2. So instead of N refresh tokens, one per user per app, scattered across N authorization servers, there's one per user, issued by the IdP and checked against policy on every use. Its lifetime is the IdP's to set, and when it runs out, the user signs in again. That's a real improvement, and it concentrates the risk in one place. That IdP credential, and the client authentication that goes with it, become the thing to protect.

**Client authentication at the app matters more than it looks.** Check 6 compares the `client_id` claim with the client that authenticated. If the app lets Claude in as a public client (its metadata lists `none` as an authentication method and Claude sends just a `client_id`), that check is a string comparison against a publicly known URL, and the ID-JAG is effectively a bearer token for its lifetime. The draft says the app's authorization server MUST reject a request that has neither client authentication nor a sender-constrained ID-JAG. Claude publishes a `confidential_client` metadata document with signing keys for exactly this reason. Apps should require it.

**The user is the subject. The agent is a client ID.** Nothing in the ID-JAG above says that a model, not Dana, is going to decide which tools to call. The only trace is `client_id`. The draft defines an optional `act` claim for naming an actor separately from the subject, and Okta documents `act` with an `ai_agent` profile in its ID-JAG validation guide, but nothing requires it, and the app's audit log will typically just say "Dana, via Claude." If you want to distinguish agent actions from human ones downstream, check whether your IdP and apps populate and log `act`.

**Group membership is now an access grant to N apps.** Under consent, each user opted in per app. Under XAA, adding someone to a group grants them every app the policy attaches to that group, with no prompt. Somebody needs to own those groups as access decisions, not just as distribution lists.

## What's still moving

The ID-JAG draft is a working group draft, not an RFC. Version -06 was published on 31 October 2026, and parameter names have changed during its life. The MCP extension is stable, but it was written against an earlier revision of the draft (-04). If you're building an app authorization server that accepts ID-JAGs, implement against the current draft and test against [xaa.dev](https://xaa.dev), Okta's public Cross App Access sandbox.

A few areas to watch:

- **Sender-constrained ID-JAGs.** The draft describes binding the ID-JAG to a DPoP key or an mTLS certificate, so a stolen one can't be redeemed by anyone else. Check that your IdP and apps support it before relying on it.
- **SAML on the app side.** Step 2 covers a client that signs in with SAML. An app that knows its users by a SAML NameID rather than an OIDC `sub` needs `sub_id` in the ID-JAG, and that part of the draft is newer and less widely implemented.
- **More identity providers.** Okta is the only IdP that issues ID-JAGs for Claude today. Claude's documentation tells connector builders not to hardcode Okta, and the draft is IdP-neutral.
- **Actor claims.** `act` exists. Whether IdPs, clients and apps use it consistently is what will decide whether "which agent did this?" has a good answer.

## Coming in part 2

This post followed the requests. Part 2 follows the admin: creating Claude's SAML app, registering its AI agent identity and key, registering Tracker with Cross App Access enabled, and the resource connection that decides which users get ID-JAGs for which scopes. Then it turns on auto-connect in Claude and checks every step in Okta's System Log.

## References

- [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/): Identity Assertion JWT Authorization Grant (ID-JAG)
- [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693): OAuth 2.0 Token Exchange
- [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523): JWT Profile for OAuth 2.0 Client Authentication and Authorization Grants
- [RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728): OAuth 2.0 Protected Resource Metadata
- [MCP Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization) and its [specification](https://github.com/modelcontextprotocol/ext-auth/blob/main/specification/stable/enterprise-managed-authorization.mdx)
- [Claude: Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders) and [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins)
- Okta: [Request an ID-JAG with token exchange](https://developer.okta.com/docs/guides/xaa-request-token-ex/openidconnect/main/), [Validate an ID-JAG](https://developer.okta.com/docs/guides/xaa-validate-id-jag/main/), [Cross App Access for AI agents](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/)
