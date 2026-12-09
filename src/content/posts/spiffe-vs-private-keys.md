---
title: "SPIFFE vs private keys: same assertion, different owner"
description: "With SPIFFE JWT-SVIDs the workload holds no private key at all. Very little changes on the IdP's side; a lot changes on the workload's."
date: 2026-12-09
tags: [spiffe, workload-identity, oauth]
---

## Two ways to prove you're a workload

When software (a service, a batch job, an AI agent) asks an identity provider for an access token, it has to prove which client it is.

The strongest common option today is **public/private key authentication**, known in OAuth as `private_key_jwt`. The workload holds a private key, signs a short JWT with it, and the IdP checks the signature against a public key it has on file for that client.

SPIFFE goes a step further. With **SPIFFE JWT-SVIDs**, the workload **holds no private key at all**. It gets a freshly signed, minutes-long credential from its own platform, based on evidence about where and how it is running, so there's nothing long-lived to store, copy, leak or rotate. Compared with private key authentication, the interesting part is how *little* changes from the IdP's side, and how *much* changes on the workload's side.

## From the IdP's side, it's almost the same thing

Here's a `private_key_jwt` token request:

```http
POST https://example.okta.com/oauth2/default/v1/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&scope=reports.read
&client_id=0oa1example
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-bearer
&client_assertion=eyJhbGciOiJSUzI1NiIs…
```

And here's the SPIFFE version:

```http
POST https://example.okta.com/oauth2/default/v1/token
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
&scope=reports.read
&client_id=0oa2example
&client_assertion_type=urn:ietf:params:oauth:client-assertion-type:jwt-spiffe
&client_assertion=eyJhbGciOiJFUzI1NiIs…
```

Apart from the client ID, only one field is different: `client_assertion_type`. In both cases the workload sends a signed JWT, and the IdP verifies the signature with a public key it trusts. If it all checks out, the IdP issues the same kind of access token.

The JWTs themselves look different, though:

```json
// private_key_jwt client assertion (signed by the workload's own private key)
header: { "alg": "RS256", "kid": "client-key-2026-11" }
claims: { "iss": "0oa1example",
          "sub": "0oa1example",
          "aud": "https://example.okta.com/oauth2/default/v1/token",
          "jti": "5f0c…9a1e",
          "iat": 1796820000, "exp": 1796820300 }

// SPIFFE JWT-SVID (signed by the trust domain's authority)
header: { "alg": "ES256", "kid": "hCHLw2oHknYMVKuVv9bCjdCPzRJ5iHs8", "typ": "JWT" }
claims: { "sub": "spiffe://acme.example/agents/research-agent",
          "aud": ["https://example.okta.com/oauth2/default"],
          "iat": 1796820053, "exp": 1796820353 }
```

Four differences carry the rest of this post:

1. **`sub` isn't the client ID.** It's a **SPIFFE ID**: an identity issued on the workload's side, not by the IdP. The IdP's only job is to associate that SPIFFE ID with one of its clients.
2. **There's no `iss`.** In `private_key_jwt`, the workload names itself as the issuer. A JWT-SVID's issuer is implied by its SPIFFE ID, as we'll see.
3. **The `kid` isn't client-specific.** It identifies a signing key shared by every workload in the same trust domain, because the workload didn't sign this JWT. More on who did below.
4. **There's no `jti`.** That has consequences for replay, covered near the end.

## The SPIFFE ID

A SPIFFE ID names a workload. It's written like a URL:

```text
spiffe://acme.example/agents/research-agent
         \__________/\_____________________/
         trust domain        path
```

- The **trust domain** is everything between `spiffe://` and the first `/`. It names the authority that issues identities to workloads. That authority runs on the workload's side, in your own infrastructure, **not in the IdP**. It looks like a domain name, but nothing ever looks it up in DNS: it's just a name. It's good practice to use a domain you own, so the name can't collide with someone else's.
- The **path** names the workload inside that trust domain. Its structure is up to you: `/agents/research-agent`, `/ns/payments/sa/api`, and so on.

This is a reversal of the usual model, so it's worth saying plainly. With `private_key_jwt`, the IdP issues the client ID, and the workload's key is registered against it. With SPIFFE, **the workload's identity is issued on the workload's side**. The IdP still issues its own client ID, but its role is to map one SPIFFE ID to one client. In the IdP, the client holds exactly one full SPIFFE ID, which must match `sub` exactly. Wildcards aren't allowed.

## Validating the signature: a key per client, or a bundle per trust domain

This is where the two models really part ways. Here we're only talking about how the IdP gets the **public key it uses to check the JWT's signature**.

With `private_key_jwt`, the IdP stores **one public key (or JWKS) per client**. That key is how the IdP recognizes the client: whoever can sign with the matching private key is that client.

With SPIFFE, the IdP doesn't store a key per client. To validate signatures, it stores **one registration per trust domain**: the trust domain's name, plus a URL where it can fetch the trust domain's public keys. In Okta you add this under **Identity Providers**, as a SPIFFE provider, and you only need two things:

```text
Trust Domain: acme.example
Bundle URL:   https://spiffe.acme.example/bundle.json
```

The set of public keys at that URL is called a **trust bundle**:

```json
{
  "spiffe_sequence": 4,
  "spiffe_refresh_hint": 300,
  "keys": [
    { "use": "x509-svid", "kty": "EC", "crv": "P-256", "x5c": ["<CA certificate>"], "x": "…", "y": "…" },
    { "use": "jwt-svid",  "kty": "EC", "crv": "P-256", "kid": "hCHLw2oHknYMVKuVv9bCjdCPzRJ5iHs8", "x": "…", "y": "…" }
  ]
}
```

It's an ordinary JWKS with a few SPIFFE additions:

- Keys with `"use": "jwt-svid"` verify JWT-SVIDs. **These are the only keys the IdP uses to verify the signature of the client assertion.**
- Keys with `"use": "x509-svid"` are the trust domain's certificate authority. They're used only on the workload side, for mutual TLS between workloads and between SPIFFE components. They play no part in the token request, and the IdP ignores them. Okta's SPIFFE client authentication accepts JWT-SVIDs only, never X.509 certificates.
- `spiffe_sequence` goes up every time the bundle changes.

When a JWT-SVID arrives, the IdP:

1. reads the trust domain from `sub`, and finds that trust domain's registration;
2. fetches (or uses a cached copy of) the bundle and finds the `jwt-svid` key whose `kid` matches the JWT header;
3. verifies the signature, then checks `aud` (it must be exactly this authorization server), `exp` (in the future, and at most an hour away) and that `sub` equals the client's configured SPIFFE ID;
4. applies its normal access policy: grant types, scopes and so on.

The trust domain is the **trust boundary**. The IdP is saying: *I trust whatever `acme.example` says about the workloads in `acme.example`.* One registration covers every SPIFFE ID under that trust domain, and the IdP has no say in how the trust domain decides who is who. The same `jwt-svid` key in the bundle validates the signature for every workload issued within that trust boundary. Normally there's one active key; during a rotation the bundle briefly carries two.

That cuts both ways. Whoever holds the trust domain's private signing key, or can change what the bundle URL serves, **is** the trust domain. They can mint a valid JWT-SVID for any SPIFFE ID in it, and the IdP can't tell the difference. Protect the bundle location as carefully as the key itself, and use separate trust domains for separate trust boundaries.

## You could do all of this with a stored private key

Nothing so far needs anything special. You could generate a key pair, publish the public half as a bundle, pick a SPIFFE ID, sign a JWT with a matching `sub`, and send it. The IdP would accept it. At that point you'd have `private_key_jwt` with a different JSON shape, and you'd still have a private key to store, protect and rotate.

**The real difference in SPIFFE is that the workload never holds a private key.** It holds no key of any kind, in fact, and it doesn't sign anything. It asks a local service for a JWT-SVID, passing just the audience it wants, and gets back a JWT that is already signed and ready to send:

```text
# With private_key_jwt, the workload signs:
load private key from disk / vault / env  →  build claims  →  sign  →  send to IdP

# With SPIFFE, the workload asks:
call the SPIFFE Workload API (a local endpoint on the same machine,
  served by the SPIFFE agent)              →  "JWT-SVID for aud=https://example.okta.com/oauth2/default"
                                           ←  signed JWT-SVID (valid 5 min)
send it to the IdP as-is
```

There's no secret on the workload to steal, copy into a log, commit to a repo or rotate. The credential is fetched when needed and expires minutes later.

So who holds the private key, and how does it decide whom to sign for?

## What the SPIFFE server does

The reference implementation of SPIFFE is **SPIRE**. It has two parts:

- a **server**, which is the authority for a trust domain and holds its signing keys;
- an **agent** on every machine, which serves the Workload API to the workloads on that machine and talks to the server on their behalf. (To avoid confusion with AI agents, I'll call it the **SPIFFE agent**.)

Here's what happens, in order.

### 1. It creates the trust domain's keys

On first start, the server generates two kinds of signing keys:

- an **X.509 certificate authority (CA)**, which signs X.509-SVIDs: the certificates workloads and SPIFFE agents use for mutual TLS with each other. This stays entirely on the workload side.
- a **JWT signing key** (SPIRE calls it the **JWT authority**), which signs JWT-SVIDs. Its public half is the `jwt-svid` key in the bundle, and it's the only one the IdP ever uses.

In production these keys usually live in a KMS or HSM. The server publishes their public halves as the trust bundle and rotates them on a schedule. It adds the next key to the bundle *before* it starts signing with it, so relying parties such as the IdP already have it.

```text
Active JWT authority:
  Authority ID: hCHLw2oHknYMVKuVv9bCjdCPzRJ5iHs8      ← this is the kid
  Expires at:   2026-12-15 20:37:48 UTC
Prepared JWT authority:
  Authority ID: 9xQ3…                                  ← next key, already in the bundle
```

### 2. It verifies the machine (node attestation)

The SPIFFE spec calls a machine a **node**, and proving that a machine is genuine is called **node attestation**. This step is about the machine, not yet the workload. Before a SPIFFE agent may ask for anything on behalf of workloads, it has to prove that the machine it runs on is what it claims to be. It does this with evidence the platform itself vouches for:

| Platform | Evidence | What the server checks |
| --- | --- | --- |
| AWS EC2 | Instance identity document, signed by AWS | AWS's signature; that the instance exists (EC2 API); its account, region, tags, security groups, IAM role |
| GCP / Azure | Instance identity token / managed identity token | The cloud's signature and instance metadata |
| Kubernetes | Projected service account token | Validated by the Kubernetes API: cluster, node, service account |
| Bare metal | TPM attestation, an existing X.509 certificate, or a one-time join token | A hardware-rooted key, a certificate chain, or a pre-shared token |

Here's what node attestation looks like on AWS. It happens once, when the SPIFFE agent starts. **No JWT-SVID is involved yet.**

```text
1. SPIFFE agent → server: "here is proof of the machine I'm running on"
     instance identity document: { "accountId": "111122223333", "instanceId": "i-0abc…",
                                   "region": "us-east-1", … }
     AWS signature:              "MIAGCSqGSIb3DQEHAqCA…"

2. Server checks it:
     verify AWS's signature  →  ask EC2 whether i-0abc… exists  →  read its tags, security groups, role
     result ("selectors"):   aws_iid:tag:env:prod, aws_iid:sg:id:sg-0123…, aws_iid:iamrole:…

3. Server → SPIFFE agent: the SPIFFE agent's own identity
     spiffe://acme.example/spire/agent/aws_iid/111122223333/us-east-1/i-0abc…
     delivered as an X.509 certificate (valid about an hour, renewed automatically)
```

That certificate in step 3 is the SPIFFE agent's own credential, not a workload's. From then on, the SPIFFE agent uses it to authenticate to the server over mutual TLS whenever it asks for workload identities. Like every X.509 piece of SPIFFE, it never leaves the workload side and never reaches the IdP.

### 3. It applies registration entries

The server holds **registration entries**: rules that say "a workload matching *these properties*, on machines matching *those properties*, gets *this SPIFFE ID*". These entries are the whole credential policy:

```text
SPIFFE ID : spiffe://acme.example/agents/research-agent
Parent ID : spiffe://acme.example/node/prod-agents        ← machines tagged env=prod
Selectors : k8s:ns:agents                                 ← Kubernetes namespace
            k8s:sa:research-agent                         ← Kubernetes service account
JWT-SVID TTL : 300
```

Each SPIFFE agent downloads the entries that apply to its machine and keeps them up to date.

### 4. It verifies the workload (workload attestation)

Now the workload itself. The spec calls this **workload attestation**. Here's the sequence when a workload asks for a JWT-SVID:

1. The workload calls the Workload API, which the SPIFFE agent serves locally on the same machine. It sends only the audience it wants. It sends no name, password or key.
2. The SPIFFE agent asks the operating system which process is on the other end of that local connection (the workload). The kernel reports the caller's process ID; the caller doesn't get a say.
3. The SPIFFE agent inspects that process and collects its properties:

| Environment | What the SPIFFE agent can check |
| --- | --- |
| Any Linux host | User ID, group ID, executable path, binary hash |
| Kubernetes | Namespace, service account, pod labels, container image |
| Docker | Container labels, image ID |
| systemd | Unit name |

4. It compares those properties with the registration entries. If they match, the workload gets that entry's SPIFFE ID. If nothing matches, it gets nothing:

```text
rpc error: code = PermissionDenied desc = no identity issued
```

The properties come from the kernel and the container runtime, not from the request, so a workload can't claim to be something it isn't.

### 5. It issues the JWT-SVID

The SPIFFE agent asks the server to sign a JWT-SVID for that SPIFFE ID and the requested audience. The server signs it with the JWT authority's private key, and the SPIFFE agent caches it and hands it back to the workload.

**Is a JWT-SVID a pre-built client assertion? Essentially, yes,** with one important difference. A `private_key_jwt` assertion is *self-signed*: the workload vouches for itself with its own key. A JWT-SVID is *issued by a third party*: the trust domain's authority vouches for the workload. In OAuth terms, it's much closer to an assertion "issued by a separate entity" (RFC 7521) than to a client signing its own JWT. That's why it carries no `iss` and no client ID: the IdP gets the issuer from the trust domain, and matches the client from the SPIFFE ID.

## So is SPIRE just a PKI plus an authorization server?

Close. SPIRE combines three familiar roles:

| Familiar role | SPIRE's equivalent |
| --- | --- |
| **Certificate authority** | The X.509 CA that signs X.509-SVIDs, with the trust bundle as its published root |
| **Registration authority** (checks who you are before the CA issues) | Node attestation + workload attestation + registration entries, done automatically every time |
| **Security token service** (issues short-lived signed tokens for an audience) | JWT-SVID issuance |

It is **not** an OAuth authorization server, though. It has no scopes, no consent, no grant types and no notion of what a workload may *do*. It only answers *who* the workload is. That's why it pairs with an IdP rather than replacing one: **SPIFFE authenticates the workload, and the IdP still decides what the client may access.** Scopes, access policies, audit logs and the off switch for a client all stay in the IdP.

The genuinely new part compared with a classic PKI is the registration authority. In a classic PKI, a human or a script decides who gets a certificate, usually once, and the certificate lasts for months. In SPIFFE, the platform makes that decision every few minutes, from evidence it can verify.

## The trade-offs, side by side

|  | private_key_jwt | SPIFFE JWT-SVID |
| --- | --- | --- |
| Who issues the workload's identity | The IdP (client ID) | The trust domain authority, on the workload's side (SPIFFE ID); the IdP maps it to a client |
| What the IdP stores to validate signatures | One public key per client | One trust domain registration (bundle URL), shared by every client in that trust domain |
| What the workload holds | A long-lived private key | Nothing persistent |
| Who signs the assertion | The workload itself | The trust domain authority |
| How the workload gets its credential | Someone provisions it | The platform attests the machine and the process |
| Lifetime | Key: months to years. Assertion: set by the workload | JWT-SVID: minutes. Signing keys rotate automatically |
| Replay of a single assertion | Blocked: the IdP requires a unique `jti` | Possible until `exp`, because JWT-SVIDs typically carry no `jti` |
| If the root credential leaks | Unlimited fresh assertions, from anywhere, until someone rotates the key | There's no per-workload key to leak. An attacker has to keep running *as* the workload |
| Worst-case blast radius | One client | Every client in the trust domain (if the signing key or bundle URL is compromised) |
| Revocation | Remove the key or deactivate the client: immediate | Delete the registration entry (no new JWT-SVIDs; existing ones expire within minutes), or deactivate the client: immediate |
| What you have to run | Nothing extra | A SPIFFE implementation (SPIRE server and agents) plus bundle hosting |
| Standards status | RFC 7523, supported nearly everywhere | IETF draft (draft-ietf-oauth-spiffe-client-auth); support is early |

Two rows deserve a sentence each.

**Replay.** Attestation controls who can *get* a JWT-SVID, not who can *use* one. A captured JWT-SVID is a bearer token until it expires, and without a `jti` the IdP can't refuse a second use. In practice that window is small: minutes, one audience, one client. A leaked private key, by contrast, is good indefinitely. Keep JWT-SVID lifetimes short.

**Blast radius.** SPIFFE doesn't make secrets disappear; it **concentrates** them. Hundreds of workload keys scattered across repos, vaults and CI systems become a single high-value signing key, run by a platform team. That's usually a better place for the risk, but it's a tier-0 asset and should be protected like one.

## When to use which

- **SPIFFE** when you have many workloads on platforms you control (Kubernetes, VMs, containers), they come and go dynamically, and you want identity tied to *what is running* rather than *what was copied onto the machine*. AI agents that are spun up on demand are close to the ideal case.
- **private_key_jwt** for a handful of clients, workloads running somewhere you can't attest (a partner's server, a CLI on a laptop), or IdPs that don't support SPIFFE yet. If you're on a single cloud, keeping the private key in that cloud's KMS, usable only by the workload's role, gets you part of the way there without running SPIRE.

## Further reading

**The SPIFFE specifications** (vendor-neutral, CNCF):

- [SPIFFE ID](https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE-ID.md): the ID format and trust domain rules
- [JWT-SVID](https://github.com/spiffe/spiffe/blob/main/standards/JWT-SVID.md): required claims, audience and validation
- [X.509-SVID](https://github.com/spiffe/spiffe/blob/main/standards/X509-SVID.md): the certificate form used on the workload side
- [SPIFFE Trust Domain and Bundle](https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE_Trust_Domain_and_Bundle.md): the bundle format, `spiffe_sequence` and `spiffe_refresh_hint`
- [SPIFFE Workload API](https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE_Workload_API.md) and [Workload Endpoint](https://github.com/spiffe/spiffe/blob/main/standards/SPIFFE_Workload_Endpoint.md): how workloads ask for identities

**Background and implementation:**

- [SPIFFE concepts](https://spiffe.io/docs/latest/spiffe-about/spiffe-concepts/) and [SPIRE concepts](https://spiffe.io/docs/latest/spire-about/spire-concepts/) on spiffe.io
- [Solving the Bottom Turtle](https://spiffe.io/book/): the free book on SPIFFE and SPIRE by the project's authors

**OAuth standards:**

- [draft-ietf-oauth-spiffe-client-auth](https://datatracker.ietf.org/doc/draft-ietf-oauth-spiffe-client-auth/): the IETF draft for SPIFFE as an OAuth client credential
- [RFC 7521](https://datatracker.ietf.org/doc/html/rfc7521) (assertion framework) and [RFC 7523](https://datatracker.ietf.org/doc/html/rfc7523) (JWT client assertions, i.e. `private_key_jwt`)
- [IETF WIMSE working group](https://datatracker.ietf.org/wg/wimse/about/): workload identity in multi-system environments

**Okta-specific:**

- [Authenticate a client with a SPIFFE JWT-SVID](https://developer.okta.com/docs/guides/spiffe-jwt-client-auth/main/) (Okta developer docs)
