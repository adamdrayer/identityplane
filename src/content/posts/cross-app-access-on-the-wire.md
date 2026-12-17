---
title: "Cross-App Access for MCP: how Claude gets tokens without a consent screen"
description: "A request-by-request walk-through of Enterprise-Managed Authorization for MCP: token exchange at the IdP, the ID-JAG it returns, and the JWT bearer grant that turns it into an access token."
date: 2026-12-15
tags: [oauth, xaa, mcp, ai-agents]
---

## Without EMA or XAA: one consent screen per user, per MCP server

Most people connect Claude to an MCP server the same way they connect any other modern apps together: with plain OAuth. They add the MCP server, get sent to its sign-in page, approve a consent screen, and Claude walks away with tokens for that one user and that one MCP server. Nothing about it involves Enterprise-Managed Authorization (EMA) or Cross-App Access (XAA). It's worth walking through this pattern first, because XAA reuses most of it and only replaces the part in the middle.

Our example MCP server is a task tracker. Its resource URL is `https://mcp.tracker.example/mcp`, and the OAuth authorization server that protects it is `https://auth.tracker.example`.

### Adding the server

In Claude on the web, desktop or mobile, a user either clicks **Connect** on a pre-built connector from the directory or adds a custom connector by pasting the server's resource URL. In Claude Code, it's one command, followed by a sign-in from inside a session:

```bash
claude mcp add --transport http tracker https://mcp.tracker.example/mcp
```

```text
/mcp
```

This works as-is when the MCP server's authorization server supports CIMD or DCR (more on those below), because Claude doesn't need to know the client ID in advance. When it supports neither, the command also needs the credentials of a pre-registered client.

Whichever way the MCP server is added, Claude starts with a single URL for the resource. Everything else, including which authorization server protects the MCP server and how Claude can register with it, it learns from metadata documents it discovers from that URL.

### Getting a client ID

Before the MCP server's authorization server will issue anything, it has to know Claude as a client: every authorization request and token request to that authorization server carries a `client_id`. The MCP authorization spec lists four ways to get one, in the order a client should try them. Options 1 and 4 need a client created ahead of time in the authorization server; 2 and 3 don't.

1. **Pre-registered and already known to Claude.** Someone created an OAuth client for Claude in the authorization server, and its details are already stored with the connector in Claude's directory. This is the usual case for a vendor's pre-built connector.
2. **Client ID Metadata Document** (CIMD). If the authorization server metadata says `"client_id_metadata_document_supported": true`, the `client_id` is simply a URL, and the authorization server fetches the JSON document at that URL to learn the client's name and redirect URIs.
3. **Dynamic Client Registration** ([RFC 7591](https://datatracker.ietf.org/doc/html/rfc7591)). If the metadata lists a `registration_endpoint`, Claude registers itself on the spot and gets a fresh `client_id` back. Note that DCR is on its way out: the 2026-07-28 revision of the MCP spec deprecated it in favor of CIMD, keeping it only for backwards compatibility for at least another year.
4. **Pre-registered and supplied by the customer.** If the authorization server supports neither CIMD nor DCR, someone creates an OAuth client for Claude in the app's admin console, with Claude's redirect URI, and gets back a client ID, plus a client secret if the server treats Claude as a confidential client. This is the most common case for a new custom connector that doesn't support CIMD or DCR. In a Claude Team or Enterprise organization, an admin enters the credentials once for everyone; otherwise, the user supplies them when adding the MCP server.

We will use CIMD in this article, but technical details on CIMD and DCR deserve their own post, and will get one. In both cases, Claude gets a client ID and the user doesn't need to worry about it or know it in advance.

In Claude Code, pre-registered client credentials are added as flags on the same command:

```bash
claude mcp add --transport http \
  --client-id 9f1c2e7a-tracker-claude --client-secret --callback-port 8080 \
  tracker https://mcp.tracker.example/mcp
```

`--client-secret` takes no value on the command line. Claude Code prompts for it with masked input, or reads it from the `MCP_CLIENT_SECRET` environment variable.

`--callback-port` sets the port of the loopback address Claude Code uses as its redirect URI, `http://localhost:8080/callback` here. The callback port has to be registered in the authorization server in advance too, but we'll cover this in another post.

In Claude on the web, desktop or mobile, the client ID and secret go into the custom connector's advanced settings, and the redirect URI used is `https://claude.ai/api/mcp/auth_callback`.

### Sign-in and consent

Claude's first call to the MCP server, without a token, gets a `401 Unauthorized`. The 401 can point to the MCP server's Protected Resource Metadata, or Claude tries a series of well-known addresses to find it (more on that in an upcoming post on MCP servers). That metadata names the MCP server's authorization server and its scopes. The authorization server's own metadata then lists its endpoints and the client registration and authentication methods it supports. Now, with a client ID from CIMD, DCR or pre-registration, Claude sends the user's browser to the authorization endpoint, using Authorization Code with PKCE:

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

The request above is from Claude on the web using CIMD. Claude Code's is similar, except it uses a slightly different CIMD `client_id` and its `redirect_uri` is a loopback address.

The user is redirected to Tracker and signs in, if they don't already have a session there (which may itself mean an SSO trip to the company IdP), then approves the consent screen and is then redirected back to Claude with an authorization code. Claude redeems that code for an access token and a refresh token.

Claude's token request:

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

Claude now holds an access token and a refresh token for this user, and uses the refresh token to get new access tokens for as long as the server lets it live, often months. The IdP saw, at most, the user signing in to Tracker. It never saw a decision about whether Claude should be allowed in, because it was never asked. To the IdP, the client was Tracker, not Claude. So the IdP has no record that Claude can act for this user at Tracker, and no way to stop it.

In a company, every employee repeats it for every server, every grant lives in a different place, and the identity team that runs SSO has no say in any of it, and no visibility into which agents have access to what. **Cross-App Access is the fix:** the IdP, not the user, decides whether Claude gets in, and the consent screen goes away.

## Enterprise-Managed Authorization and Cross-App Access

**Cross-App Access** puts the IdP back in the middle. Claude asks the IdP, not the user, for permission to reach an MCP server on the user's behalf. The IdP checks its policy and, if the answer is yes, hands back a signed, short-lived JWT that Tracker's authorization server accepts in place of an interactive login. That JWT is an **ID-JAG**: an Identity Assertion JWT Authorization Grant.

This pattern is defined in an IETF OAuth working group draft, [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/) (version -06 at the time of writing). The Model Context Protocol adopted it as the [Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization), and Claude implements that extension for its connectors, with Okta as the first supported identity provider. Okta's product name for the pattern is Cross App Access; MCP calls it Enterprise-Managed Authorization; Claude's admin console calls it **Auto-connect**. Same protocol.

Okta includes this pattern with standard SSO licensing as [Agent SSO](https://www.okta.com/resources/datasheets/agent-sso/), up to 250 ID-JAGs per user, per app, per month. [Okta for AI Agents](https://www.okta.com/products/govern-ai-agent-identity/) removes this limit and adds many more features.

An admin sets this up once per connector for the whole organization, and the connectors work in Claude on the web, desktop and mobile and in Claude Code alike. Users never see a consent screen, and never need to know a client ID.

One scope note before the details. Everything discussed here is about MCP servers protected by their own authorization servers, like Tracker's. An MCP server protected by an Okta custom authorization server in the same tenant that is issuing the ID-JAG is a different setup, and it's out of scope for this post. This article also doesn't cover express admin setup, where an admin clicks **Connect** in Claude's auto-connect setup and Claude registers the trusted issuer with the app's authorization server for them. To configure your authorization server for express admin setup, see [Claude's documentation](https://claude.com/docs/connectors/building/enterprise-managed-auth#support-express-admin-setup).

This article is part 1 of 2. It follows the protocol on the wire. [Part 2](/posts/cross-app-access-configuring-okta-and-claude/) walks through configuring the whole thing in Okta and Claude, step by step.

## The cast

With Enterprise-Managed Authorization, four parties take part, and two of them are authorization servers. Keeping the two apart is most of the work in understanding this flow.

| Role | In this post | What it does |
|---|---|---|
| Client | Claude | Signs the user in via SSO, then requests access to MCP servers |
| IdP (Okta's authorization server) | `https://acme.okta.com` | Authenticates the user, evaluates policy, issues the ID-JAG |
| Tracker's authorization server | `https://auth.tracker.example` | The app's own OAuth server. Accepts the ID-JAG, issues an access token |
| Resource server | `https://mcp.tracker.example/mcp` | The app's MCP server. Accepts the access token |

Tracker's authorization server never accepts an Okta access token. What it accepts is the ID-JAG, a signed assertion from Okta that is deliberately *not* an access token, and it trades that for an access token of its own.

The whole exchange, in order:

<figure style="margin:1.5rem 0;overflow-x:auto"><svg viewBox="0 0 680 542" role="img" aria-labelledby="xaa-seq-title" xmlns="http://www.w3.org/2000/svg" style="width:100%;min-width:560px;height:auto;font-family:var(--sans)"><title id="xaa-seq-title">Sequence: Claude signs in to Okta with SAML or OIDC; with SAML it trades the assertion for a refresh token; it exchanges that or the ID token for an ID-JAG, redeems the ID-JAG at Tracker's authorization server for an access token, then calls Tracker's MCP server.</title><defs><marker id="xaa-arr" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--accent)"/></marker><marker id="xaa-arr2" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" style="fill:var(--muted)"/></marker></defs><rect x="8" y="76" width="664" height="186" rx="8" style="fill:var(--accent-soft)"/><rect x="8" y="262" width="664" height="220" rx="8" style="fill:var(--accent-soft)"/><line x1="80" y1="56" x2="80" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="10" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="80" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Claude</text><text x="80" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">client</text><line x1="250" y1="56" x2="250" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="180" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="250" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Okta</text><text x="250" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">IdP</text><line x1="430" y1="56" x2="430" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="360" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="430" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Tracker AS</text><text x="430" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">app authorization server</text><line x1="600" y1="56" x2="600" y2="534" style="stroke:var(--rule);stroke-width:1.5"/><rect x="530" y="10" width="140" height="44" rx="8" style="fill:var(--surface);stroke:var(--rule)"/><text x="600" y="30" text-anchor="middle" style="fill:var(--fg);font-size:14px;font-weight:600;font-family:var(--display)">Tracker MCP</text><text x="600" y="45" text-anchor="middle" style="fill:var(--muted);font-size:10.5px">MCP server</text><rect x="540.8" y="80" width="123.2" height="18" rx="9" style="fill:var(--surface);stroke:var(--rule)"/><text x="602.4" y="93" text-anchor="middle" style="fill:var(--muted);font-size:11px;font-family:var(--mono)">once per sign-in</text><rect x="279.5" y="266" width="384.5" height="18" rx="9" style="fill:var(--surface);stroke:var(--rule)"/><text x="471.75" y="279" text-anchor="middle" style="fill:var(--muted);font-size:11px;font-family:var(--mono)">per MCP server, and again when the access token expires</text><line x1="84" y1="112" x2="246" y2="112" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="106" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">1. SSO sign-in</text><line x1="246" y1="146" x2="84" y2="146" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="140" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">SAML assertion or ID token</text><line x1="84" y1="180" x2="246" y2="180" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="174" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">2. assertion → refresh token</text><rect x="110.5" y="202" width="109" height="22" rx="11" style="fill:var(--bg);stroke:var(--accent)"/><text x="165" y="217" text-anchor="middle" style="fill:var(--accent);font-size:11px;font-family:var(--mono)">SAML SSO only</text><line x1="246" y1="248" x2="84" y2="248" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="242" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">IdP refresh token</text><line x1="84" y1="298" x2="246" y2="298" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="165.0" y="292" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">3. token exchange</text><rect x="199.0" y="320" width="102" height="22" rx="11" style="fill:var(--bg);stroke:var(--accent)"/><text x="250" y="335" text-anchor="middle" style="fill:var(--accent);font-size:11px;font-family:var(--mono)">policy check</text><line x1="246" y1="366" x2="84" y2="366" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="165.0" y="360" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">ID-JAG</text><line x1="84" y1="400" x2="426" y2="400" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="255.0" y="394" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">4. JWT bearer grant (ID-JAG)</text><line x1="426" y1="434" x2="84" y2="434" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="255.0" y="428" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">access token</text><line x1="84" y1="468" x2="596" y2="468" style="stroke:var(--accent);stroke-width:1.6;" marker-end="url(#xaa-arr)"/><text x="340.0" y="462" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">5. tools/call + Bearer token</text><line x1="596" y1="502" x2="84" y2="502" style="stroke:var(--muted);stroke-width:1.6;stroke-dasharray:5 4;" marker-end="url(#xaa-arr2)"/><text x="340.0" y="496" text-anchor="middle" style="fill:var(--fg);font-size:12px;font-family:var(--mono)">result</text></svg></figure>

Steps 1 and 2 happen once per sign-in, not once per connector. Steps 3 to 5 repeat for each MCP server, and whenever an access token expires. Note that SSO to Claude can use either SAML or OIDC. With SAML, there's an extra step (step 2) to exchange the assertion for an OAuth refresh token.

Whether or not an authorization server accepts ID-JAGs is advertised in its metadata, at `/.well-known/oauth-authorization-server`:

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

`authorization_grant_profiles_supported` is new in the ID-JAG draft and says *which kind* of JWT grant is supported: the ID-JAG profile. The draft is explicit that advertising the profile is not a promise to accept any particular issuer. Each customer still has to tell the app which IdP it trusts, which comes up again in step 4.

Two strings from the discovery matter from here on. Its `issuer`, `https://auth.tracker.example`, becomes the ID-JAG's **audience**. The MCP server's own identifier, its `resource`, `https://mcp.tracker.example/mcp`, becomes its **resource**. They are different things, and the protocol keeps them apart on purpose.

## Step 1: The user signs in to Claude with SSO

None of this works unless the user signed in to Claude through the company IdP. Claude supports Okta as its SSO provider with either SAML or OIDC, and which one you use changes the next step. Setting those up in Okta is covered in part 2 of this article.

With OIDC, the sign-in leaves Claude with an ID token from Okta, which Claude uses directly to request ID-JAGs in step 3. With SAML, the sign-in leaves Claude with a SAML assertion, trimmed here to the parts that matter:

```xml
<saml:Assertion ID="id1797343092" IssueInstant="2026-12-15T13:58:12Z" Version="2.0">
  <saml:Issuer>http://www.okta.com/exk9claude1Ex4x7</saml:Issuer>
  <ds:Signature>…</ds:Signature>
  <saml:Subject>
    <saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">dana@acme.example</saml:NameID>
  </saml:Subject>
  <saml:Conditions NotBefore="2026-12-15T13:53:12Z" NotOnOrAfter="2026-12-15T14:03:12Z">
    <saml:AudienceRestriction>
      <saml:Audience>IM80iIH4hHriCycdxXfUnWNvR</saml:Audience>
    </saml:AudienceRestriction>
  </saml:Conditions>
  <saml:AuthnStatement AuthnInstant="2026-12-15T13:58:00Z">…</saml:AuthnStatement>
</saml:Assertion>
```

The `Audience` is the SP Entity ID that Claude provides during SSO setup. A SAML app in Okta has no OAuth client ID, which matters in a moment.

In either the OIDC or SAML flow, the user is signed in to Claude. For the steps that follow, Claude must also be registered as an AI agent in Okta, linked to its SSO app. With OIDC, the AI Agent shares the client ID with the SSO app and authenticates to the IdP with the same client secret that was set up for SSO, so nothing new is needed when the first MCP server is added. With SAML, the linked AI Agent gets its own client ID and authenticates with a key pair. More on this below.

## Step 2 (SAML only): Trade the assertion for a refresh token

With OIDC, skip this step: Claude already holds an ID token from sign-in, and sends it as the subject token in step 3.

The SAML assertion only exists for the SSO login and expires within minutes, so Claude doesn't use it to request ID-JAGs. Instead, it exchanges the assertion once, right after sign-in while it's still valid, for an Okta refresh token, and redeems that refresh token for an ID-JAG whenever it needs one (draft section 4.5).

This exchange of SAML assertion for refresh token happens at login, but only after a linked AI Agent is created in Okta and the first MCP connector is added to Claude. During this setup, Claude provides a public key to paste into the AI Agent's settings in Okta and asks for the AI Agent's client ID. The private key never leaves Claude. Part 2 of this blog covers that setup in detail.

Example of the [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693) token exchange: "here is a SAML assertion, give me a token of a different type (a refresh token)."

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

Claude authenticates as the AI agent with a `client_assertion`: a short JWT that Claude builds and signs with its private key, and that Okta verifies with the public key pasted into the agent's settings:

```json
header: { "alg": "RS256", "kid": "claude-xaa-2026-12", "typ": "JWT" }
claims: { "iss": "0oa9claudeAgnt4x7",
          "sub": "0oa9claudeAgnt4x7",
          "aud": "https://acme.okta.com/oauth2/v1/token",
          "jti": "c41e9a7d-…",
          "iat": 1797343093, "exp": 1797343393 }
```

`iss` and `sub` are the AI agent's client ID, the one the admin gave Claude during the first auto-connect setup. `aud` is the token endpoint of Okta's org authorization server, because it must match the endpoint the assertion is sent to. `kid` tells Okta which of the agent's keys signed it.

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

Now Claude asks Okta for an ID-JAG for Tracker. The subject token is the evidence that the user still has a valid session with the IdP: the refresh token from step 2 with SAML, or the ID token from sign-in with OIDC. Here's the refresh token from the SAML case:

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
- **`subject_token`** and **`subject_token_type`** carry the refresh token from step 2. With OIDC, they carry the ID token instead, with `subject_token_type` set to `urn:ietf:params:oauth:token-type:id_token`.
- **`audience`** is the *issuer* of Tracker's authorization server, which Claude learned from the metadata discovery it did from the MCP server's resource URL. The IdP uses it to look up which app the client is asking for (more below).
- **`resource`** is the MCP server. It's optional in the draft and in the MCP extension, but if present, the MCP extension requires it to be the server's resource identifier from its metadata.
- **`scope`** is the set of scopes Claude wants for the MCP server. These are Tracker's scope names, not Okta's.
- **Client authentication** is required. With SAML, the `client_assertion` is the same kind of signed JWT shown in step 2, freshly built. With OIDC, Claude authenticates with the SSO app's client secret (`client_secret_basic`) instead.

**ID-JAGs are only ever issued by Okta's org authorization server** (`https://acme.okta.com/oauth2/v1/token`), **never by a custom authorization server** such as `/oauth2/default`. Both token exchanges in this post, steps 2 and 3, go to the org authorization server. Sending either one to a custom authorization server fails.

This is the moment the enterprise gets its say: Okta issues the ID-JAG only if its policy (the "resource connection" in Okta) lets this agent act for this user toward this app with these scopes.

As for the `audience`, Okta only issues ID-JAGs for an audience it knows: Tracker has to be registered in Okta as an app with Cross App Access enabled, and with an issuer URL that matches the `audience` in the ID-JAG request. The AI Agent in Okta for Claude also needs an authorized "resource connection" to it. That resource connection is where the policy lives (part 2 of this post covers both, step by step).

If policy allows it:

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

The ID-JAG arrives as `access_token` with `token_type` `N_A`. Its type is `N_A` because an ID-JAG is not really an access token, and nothing should accept it as a bearer token for an API.

In this example, the granted `scope` is smaller than the requested one. Policy can narrow the request, and here it allowed `tasks.read` but not `tasks.write`. The response says so, and the ID-JAG carries only what was granted.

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

Note the issuer: the org authorization server, `https://acme.okta.com`, with no `/oauth2/...` path.

**The `typ` header is `oauth-id-jag+jwt`.** The draft makes this mandatory. It marks the token as an ID-JAG, so it can't be mistaken for an ID token, which is signed by the same keys and carries overlapping claims.

**`aud` is Tracker's authorization server, not Claude.** The ID-JAG is addressed to `https://auth.tracker.example` because that's the next hop: the authorization server Claude sends the ID-JAG to. An ID-JAG minted for one app is useless at another.

**`resource` narrows it further, to one MCP server.** One authorization server can protect many MCP servers, a production one and a staging one, say. `aud` picks the authorization server; `resource` picks the MCP server behind it. It's optional, but if present, the access token issued in step 4 must be audience-restricted to that resource.

**In this case, `client_id` is not Claude's Okta client ID.** This one sometimes catches people by surprise. Claude authenticated to Okta as the AI agent, `0oa9claudeAgnt4x7`, but the ID-JAG needs to carry the client ID that *Tracker* knows Claude by. Claude defaults to using a [Client ID Metadata Document](https://datatracker.ietf.org/doc/draft-ietf-oauth-client-id-metadata-document/), so its client ID for Tracker is a URL. When the app's authorization server lists `private_key_jwt` in its metadata, as Tracker's does in this example, Claude uses a signed client assertion to authenticate in the token request, and the CIMD URL is `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client`. Otherwise, there is no client authentication, and the CIMD URL is `https://claude.ai/oauth/mcp-oauth-client-metadata`. Okta must know this client ID to insert it into the ID-JAG, and it's configured as part of the resource connection (as the "external client ID"). The IdP is translating the client's identity from its own namespace into the app's.

**`sub` must mean the same user, but for the app.** The draft requires the ID-JAG's `sub` to be the same subject identifier the app would receive if the user signed in to it through SSO from the same IdP. That's what lets the app find the account. `email` is there as a fallback for linking accounts that predate SSO, and the MCP extension describes it that way.

**`jti` and a five-minute `exp`.** The ID-JAG is short-lived and carries a unique ID so the receiver can refuse to accept it twice.

**`auth_time` and `amr` travel with it.** The app can see when and how the user actually authenticated, not just that they did. The draft has a section on step-up authentication for when policy wants a fresher or stronger login than the one the subject token reflects.

Optional claims not shown here include `tenant` and `aud_tenant` for multi-tenant issuers and apps, `sub_id` for apps that know their users by a SAML NameID, `authorization_details` for [RFC 9396](https://datatracker.ietf.org/doc/html/rfc9396) rich authorization requests, and `cnf` for sender-constrained ID-JAGs.

## Step 4: The JWT bearer grant at the app

Claude now takes the ID-JAG to the app's token endpoint, using the JWT bearer grant from RFC 7523 to request an access token:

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

Note there are two JWTs in this request. The `assertion` is the ID-JAG, signed by Okta. It tells Tracker who the user is, which client Okta approved (its `client_id` claim) and for which scopes. The `client_assertion` is Claude's own, built when Tracker supports `private_key_jwt`, signed with Claude's private key, and verified against the public keys at the `jwks_uri` in Claude's `confidential_client` metadata document. It proves that the client presenting the ID-JAG really is the client Okta approved.

Only `private_key_jwt` is used here. The AI Agent's credentials in Okta, such as the client secret in an OIDC setup, play no part: they authenticate the AI Agent to Okta, and this request goes to Tracker's authorization server. Whenever Tracker supports it, Claude builds a client assertion as a confidential client for this access token request.

Tracker's authorization server validates that the ID-JAG came from a trusted issuer (Okta) and is properly signed with Okta's keys. It checks other claims in the ID-JAG, such as `aud` and `resource`, and that the client assertion is signed with Claude's private key and carries the right claims too.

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

What's missing is as important as what's there: **there is no refresh token**. The draft says Tracker's authorization server SHOULD NOT issue one for this grant, and Claude's connector documentation says not to. When the access token expires, Claude goes back to step 3 and asks the IdP for a new ID-JAG, using the same IdP refresh token (or, with OIDC, ID token). So every hour, or whatever lifetime the app chooses, the IdP's policy gets re-evaluated.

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

The access token is sent in the `Authorization: Bearer` header. The MCP server handles it exactly as it would after an interactive login. It never sees the ID-JAG and doesn't need to know XAA exists. All the new logic sits in Okta and in Tracker's authorization server.

## Two kinds of ID-JAG issuers

Everything above is what Claude calls **IdP-managed** auto-connect: the customer's IdP signs the ID-JAG. Claude also supports a second kind, **Claude-issued**, where Claude itself builds and signs the assertion (ID-JAG) with an issuer URL unique to the customer's Claude organization. That issuer must be added as a trusted issuer in the app. Claude-issued assertions are out of scope for this article, which only covers IdP-managed.

## What changes for the security team

**The grant record moves.** With interactive OAuth (non-EMA/XAA), Dana's grant to Claude is a row on Tracker's connected-apps page. With XAA, the decision is made by the IdP's policy, and the issued assertions are in the IdP's log. The IdP sees token issuance, but not the MCP traffic that follows. Access reviews are done against the IdP, not each app.

**Revocation is bounded by token lifetimes.** Remove Dana from the policy and the next token exchange fails, but an access token already issued stays valid until it expires. Short-lived access tokens (Claude's guidance suggests an hour) and single-use `jti` keep that window small. It's still far better than a refresh token sitting in Claude for months. An MCP gateway in front of the servers can close that gap, because it checks each call against the IdP's current decision instead of waiting for tokens to expire.

**The long-lived credential moves to the IdP.** Instead of one refresh token per user per app, scattered across apps, Claude holds one IdP credential per user, checked against IdP policy on every use.

**Apps should treat Claude as a confidential client.** If Tracker lets Claude in as a public client, the ID-JAG's `client_id` is just a well-known URL, and the ID-JAG works as a bearer token for its five minutes. Claude uses `private_key_jwt` whenever the app's authorization server lists it, so apps should list it and require it on the JWT bearer grant. That closes the gap.

**Group membership is now access.** Adding someone to a group may grant them agentic access to all assigned apps, with no prompt. Those groups need owners who treat them as access decisions.

## What's still moving

The ID-JAG draft is a working group draft, not an RFC. Version -06 was published on 31 October 2026, and parameter names have changed during its life. The MCP extension is stable, but it was written against an earlier revision of the draft (-04). If you're building an app authorization server that accepts ID-JAGs, implement against the current draft and test against [xaa.dev](https://xaa.dev), Okta's public Cross App Access sandbox.

A few areas to watch:

- **Sender-constrained ID-JAGs.** The draft describes binding the ID-JAG to a DPoP key or an mTLS certificate, so a stolen one can't be redeemed by anyone else. Check that your IdP and apps support it before relying on it.
- **SAML on the app side.** An app that knows its users by a SAML NameID rather than an OIDC `sub` needs `sub_id` in the ID-JAG, and that part of the draft is newer and less widely implemented.

## Part 2

This post followed the requests and responses. [Part 2](/posts/cross-app-access-configuring-okta-and-claude/) follows the admin: connecting Claude's SSO app, registering its AI agent and key in Okta, registering Tracker with Cross App Access enabled, and the resource connection that decides which users get ID-JAGs for which scopes. Then it turns on auto-connect in Claude and checks every step in Okta's System Log.

## References

- [draft-ietf-oauth-identity-assertion-authz-grant](https://datatracker.ietf.org/doc/draft-ietf-oauth-identity-assertion-authz-grant/): Identity Assertion JWT Authorization Grant (ID-JAG)
- [RFC 8693](https://datatracker.ietf.org/doc/html/rfc8693): OAuth 2.0 Token Exchange
- [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523): JWT Profile for OAuth 2.0 Client Authentication and Authorization Grants
- [RFC 9728](https://datatracker.ietf.org/doc/html/rfc9728): OAuth 2.0 Protected Resource Metadata
- [MCP Enterprise-Managed Authorization extension](https://modelcontextprotocol.io/extensions/auth/enterprise-managed-authorization) and its [specification](https://github.com/modelcontextprotocol/ext-auth/blob/main/specification/stable/enterprise-managed-authorization.mdx)
- [Claude: Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders) and [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins)
- Okta: [Request an ID-JAG with token exchange](https://developer.okta.com/docs/guides/xaa-request-token-ex/openidconnect/main/), [Validate an ID-JAG](https://developer.okta.com/docs/guides/xaa-validate-id-jag/main/), [Cross App Access for AI agents](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/)
