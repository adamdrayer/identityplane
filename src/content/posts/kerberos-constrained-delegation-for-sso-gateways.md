---
title: "Kerberos constrained delegation: how a modern SSO gateway signs you in to a 2005 app"
description: "A gateway can turn an OIDC or SAML login into a Kerberos ticket for an app that only speaks Windows auth. How it works, from AS-REQ to S4U2Proxy to IIS, and where it breaks."
date: 2027-02-02
tags: [kerberos, active-directory, delegation, sso]
---

## The problem: the app only speaks Kerberos

I recently built a customer demo with a familiar shape. Users sign in with Okta: phishing-resistant MFA, device checks, the whole modern stack. Behind that sits an internal web application on IIS that was written when "single sign-on" meant "you're on the domain, so the browser already has a Kerberos ticket." It has no idea what SAML or OIDC is, and nobody is going to rewrite it.

To make it more interesting, the gateway and the application lived in different Active Directory domains.

The usual answer is an access gateway (in my case Okta Access Gateway, but Entra Application Proxy, F5 APM and others do the same thing). The user authenticates to the gateway with modern protocols. The gateway then authenticates to the app **as that user**, with a Kerberos ticket, without ever knowing the user's password. That last part is the trick, and it's called **Kerberos constrained delegation (KCD) with protocol transition**.

There are plenty of KCD articles. Most are either a checklist of AD settings or an attacker's guide to abusing them. This post tries to do the thing I wanted when I started: explain enough of Kerberos that every setting makes sense, then follow one request from the browser to IIS and show where each failure comes from.

## Kerberos in one pass

Kerberos is a ticketing protocol from the 1980s, and Active Directory is its most widely deployed implementation. Every domain controller runs a **Key Distribution Center (KDC)**. The KDC has two roles that show up separately in the protocol: the **Authentication Service (AS)**, which handles your initial login, and the **Ticket-Granting Service (TGS)**, which issues tickets for specific services.

### Everything is a shared secret

The most important fact about Kerberos is that it uses **symmetric keys**. There are no public keys in the core protocol (PKINIT for smart cards is an extension). Every account in the domain, user or computer or service, has a long-term secret key derived from its password, and the KDC knows all of them.

For AES, the key is derived from the password with PBKDF2, salted with the realm and principal name. So `alice@CORP.EXAMPLE.COM` with password `hunter2` always produces the same key, and so does the KDC when it does the same derivation from what's stored in AD.

That design has three consequences that matter later:

1. **The KDC is the only party that can mint tickets.** It's the only one holding everyone's keys.
2. **A service can validate a ticket offline.** The ticket is encrypted with the service's own key, so if it decrypts and the contents are sane, the KDC must have issued it. The service never calls the KDC.
3. **Whoever holds a service's key can decrypt its tickets, and forge them.** A keytab file is a password equivalent. So is anything that can read an account's key.

### Getting a TGT: AS-REQ and AS-REP

When Alice signs in to a domain-joined machine, her workstation sends an **AS-REQ** to the KDC. It names her principal and asks for a ticket to the special service `krbtgt/CORP.EXAMPLE.COM`. With pre-authentication (on by default), it includes a timestamp encrypted with Alice's key, which proves she knows her password without sending it.

```text
AS-REQ   client:   alice@CORP.EXAMPLE.COM
         service:  krbtgt/CORP.EXAMPLE.COM
         padata:   PA-ENC-TIMESTAMP  (encrypted with Alice's key)
```

The KDC decrypts the timestamp with its copy of Alice's key. If it decrypts and is within the allowed clock skew (five minutes by default), she's authenticated. The **AS-REP** carries two things:

```text
AS-REP   ticket:   TGT
                   encrypted with the krbtgt account's key
                   contains: Alice's name, a new session key, flags, expiry,
                             and the PAC (her SIDs and group memberships)
         enc-part: encrypted with Alice's key
                   contains: the same session key, expiry
```

That ticket is the **ticket-granting ticket (TGT)**. Alice can't read it, because only the KDC knows the `krbtgt` key. She can read the second part, which gives her the session key she'll use to talk to the TGS. From now on her password isn't needed: the TGT plus session key are her login, usually for ten hours.

The **PAC** (Privilege Attribute Certificate) is the Microsoft addition that makes Kerberos useful for Windows authorization. It carries the user's SIDs and group memberships, signed by the KDC, so a service can build an access token without querying AD.

### Getting a service ticket: TGS-REQ and TGS-REP

When Alice wants to use a service, her machine sends a **TGS-REQ**: the TGT, an authenticator encrypted with the TGT session key, and the name of the service she wants.

```text
TGS-REQ  ticket:        Alice's TGT
         authenticator: encrypted with the TGT session key
         service:       HTTP/app.apps.example.com
```

The KDC decrypts the TGT with the `krbtgt` key, checks the authenticator, looks up the account that owns the requested service name, and returns a **service ticket** encrypted with **that account's** key. Inside are Alice's identity, her PAC and a fresh service session key.

### Presenting it: AP-REQ

Alice's machine sends the service ticket plus a new authenticator to the service. That's the **AP-REQ**. The service decrypts the ticket with its own long-term key, gets the session key, checks the authenticator, and now knows it's talking to Alice. The KDC isn't involved.

## SPNs: how the KDC knows which key to use

In the TGS-REQ above, the client asked for `HTTP/app.apps.example.com`. That string is a **service principal name (SPN)**. The KDC doesn't know about web servers or hostnames; it only knows accounts. An SPN is an attribute (`servicePrincipalName`) on an AD account that says "tickets for this name get encrypted with this account's key."

An HTTP SPN looks like this:

```text
HTTP/app.apps.example.com
\__/ \__________________/
class      host
```

Some details that cause most SPN problems:

- **The client builds the SPN from the URL it's visiting.** Browsing to `https://app.apps.example.com/` produces a request for `HTTP/app.apps.example.com`. The class is `HTTP` even for HTTPS. The port isn't included by default.
- **The SPN must exist on exactly one account.** If two accounts have it, the KDC returns `KDC_ERR_PRINCIPAL_NOT_UNIQUE` (or, on older DCs, just picks one), and the service that receives a ticket encrypted for the other account can't decrypt it.
- **Computer accounts get `HTTP` for free.** Every computer account has `HOST/server` and `HOST/server.domain` SPNs, and AD maps `HTTP` (and many other classes) onto `HOST` through the `sPNMappings` attribute. So a site reached by the server's real hostname works without registering anything.
- **CNAMEs are a trap.** Some clients resolve a DNS alias to its canonical name before building the SPN, others don't. If `app.apps.example.com` is a CNAME for `web01.apps.example.com`, you may need SPNs for both, on the same account, or an A record instead.

That "same account" point leads straight to the most confusing IIS setting, which we'll get to.

## Delegation: when a service needs to act as the user

Everything so far is one hop: Alice proves who she is to a service. Delegation is the second hop: a service that received Alice's ticket needs to call **another** service as Alice. A web front end calling a SQL back end is the textbook example. A gateway calling an IIS app is ours.

Active Directory has had three ways to do it.

### Unconstrained delegation

The original, Windows 2000-era model. An account marked "Trust this computer for delegation to any service" (the `TRUSTED_FOR_DELEGATION` flag) gets more than a service ticket from its users. The KDC sets the `ok-as-delegate` flag on the ticket, the client sends a **forwarded copy of the user's TGT** inside the AP-REQ, and the service caches it in memory.

With the user's TGT, the service can request a ticket to **anything** in the forest, as that user, for as long as the TGT is valid. There's no list and no scope. The service is the user.

That's why unconstrained delegation is now mainly famous as an attack path. Compromise any host with it, then coerce a privileged account to authenticate to it (the "printer bug" and similar coercion techniques do this to domain controllers), and you collect that account's TGT. Domain controllers themselves have unconstrained delegation by default, which is one reason they're tier zero.

The defense is straightforward to describe: don't use unconstrained delegation outside domain controllers, and keep sensitive accounts out of reach of it (see Protected Users below).

### Classic constrained delegation (KCD)

Windows Server 2003 added a scoped version. Instead of forwarding the user's TGT, the front-end service asks the KDC directly for a ticket to a back-end service, **on behalf of** the user, presenting the user's service ticket as evidence. That extension is called **S4U2Proxy** ("Service for User to Proxy").

The allowed back ends are listed on the **front-end** account, in `msDS-AllowedToDelegateTo`:

```text
svc-gateway
  msDS-AllowedToDelegateTo:  HTTP/app.corp.example.com
                             HTTP/app
```

The KDC checks that list on every S4U2Proxy request. The front end never holds a TGT for the user, so a compromised front end can impersonate users only to the listed services.

Two limitations matter for gateways:

- **Configuring it needs domain admin-level rights** (`SeEnableDelegationPrivilege`), because it's set on the front end and grants power over someone else's service.
- **It only works within a single domain.** The front-end account and the target service must be in the same domain. For my demo, that ruled it out.

### Resource-based constrained delegation (RBCD)

Windows Server 2012 flipped the direction. With RBCD, the **back-end** account says who may delegate to it, in `msDS-AllowedToActOnBehalfOfOtherIdentity`:

```text
web01$   (the IIS server's computer account, in APPS.EXAMPLE.COM)
  msDS-AllowedToActOnBehalfOfOtherIdentity:
      allow  CORP\svc-gateway
```

Because the decision lives with the resource, the resource's owner can set it without domain admin rights, and it **works across domains and forests** (with a trust in place and Windows Server 2012 or later KDCs on both sides). The front end's KDC refers the S4U2Proxy request to the resource domain's KDC, which checks the resource's attribute.

In PowerShell:

```powershell
$gw = Get-ADUser svc-gateway -Server corp.example.com
Set-ADComputer web01 -Server apps.example.com -PrincipalsAllowedToDelegateToAccount $gw
```

A side by side:

| | Unconstrained | Classic KCD | RBCD |
|---|---|---|---|
| Configured on | Front end | Front end | Back end |
| What the front end holds | User's TGT | User's service ticket | User's service ticket |
| Can reach | Anything, as the user | Listed SPNs | Resources that list the front end |
| Cross-domain | Yes | No | Yes |
| Rights to configure | Domain admin | Domain admin | Write on the resource object |

RBCD's "write on the resource object is enough" is also its attack surface. If an attacker can write `msDS-AllowedToActOnBehalfOfOtherIdentity` on a computer, and controls any account with an SPN (by default any domain user can create up to ten computer accounts, through `ms-DS-MachineAccountQuota`), they can impersonate anyone to that computer. Who can write to your computer objects is a real access review question, and setting the machine account quota to zero is a common hardening step.

## Protocol transition: S4U2Self

Constrained delegation as described still assumes the user showed up with Kerberos. S4U2Proxy needs a service ticket from the user as evidence.

A gateway doesn't have one. Alice authenticated to Okta with a passkey, and the gateway received a SAML assertion or OIDC token. There's no Kerberos anywhere in that exchange, and the gateway never sees her password.

**S4U2Self** ("Service for User to Self") fills that gap. The gateway asks the KDC: "give me a service ticket **to myself**, for this user." It names the user in a `PA-FOR-USER` structure, authenticates with its own TGT, and the KDC returns a ticket for `alice` to `svc-gateway`, complete with Alice's PAC. Alice's password, presence or consent is not required. The KDC simply trusts that the gateway authenticated her somehow.

That is **protocol transition**: some other protocol authenticated the user, and Kerberos takes it from there.

The full sequence for one request through the gateway:

```text
1. Browser  -> Okta          Alice signs in (passkey, MFA, device checks)
2. Okta     -> Gateway       SAML assertion / OIDC token: "this is alice"
3. Gateway  -> KDC (CORP)    TGS-REQ, S4U2Self for alice
              KDC -> Gateway  ticket: alice -> svc-gateway   (with Alice's PAC)
4. Gateway  -> KDC (CORP)    TGS-REQ, S4U2Proxy, evidence = step 3 ticket,
                             target HTTP/web01.apps.example.com
              KDC (CORP) -> referral to APPS.EXAMPLE.COM
              KDC (APPS) -> checks RBCD on web01$, issues
              ticket: alice -> HTTP/web01.apps.example.com
5. Gateway  -> IIS           GET with Authorization: Negotiate <AP-REQ>
6. IIS                       decrypts with web01$'s key, sees alice, builds her token
```

Whether the S4U2Self ticket is usable in step 4 depends on the flavor of delegation:

- **Classic KCD** only accepts a **forwardable** evidence ticket. The KDC marks an S4U2Self ticket forwardable only if the gateway account has `TRUSTED_TO_AUTH_FOR_DELEGATION`, which is the "Use any authentication protocol" radio button in ADUC. Choose "Use Kerberos only" and S4U2Self still works, but S4U2Proxy fails with `KDC_ERR_BADOPTION`.
- **RBCD** accepts a non-forwardable evidence ticket, so it doesn't need that flag. (That's precisely what makes the RBCD attack above work with any account that has an SPN.)

In 2020 the "Bronze Bit" vulnerability (CVE-2020-17049) showed that the forwardable flag was only protected by encryption with the front end's own key, which a compromised front end has. It could flip the bit. Microsoft fixed it by adding a KDC signature over the ticket, enforced since 2021. The lesson for the design is still useful: the front end's key is the boundary, so treat the gateway's service account like a tier-zero-adjacent asset.

### Identity mapping is now your problem

Step 2 to step 3 is a translation, and it's the part that's easiest to get wrong. The gateway has an Okta identity. It must hand the KDC an AD principal name. Usually that's the UPN or the `sAMAccountName`, taken from an Okta profile attribute.

If the Okta username is `alice@example.com` but the AD UPN is `alice@corp.example.com` and nobody configured the mapping, S4U2Self fails with `KDC_ERR_C_PRINCIPAL_UNKNOWN`. If the mapping takes a user-editable attribute, you've built an impersonation feature. The mapping should come from an attribute that's mastered by AD (imported through the AD agent) or by HR, never from something the user controls.

This is also the core security property of the whole design, and worth stating plainly: **with protocol transition, AD trusts the gateway's statement of who the user is.** Kerberos assurance at the app becomes exactly as strong as the gateway's authentication and its mapping. That's the point (Okta's MFA and device policy now protect a Kerberos app), and it's the risk.

## Who can't be delegated: Protected Users and sensitive accounts

Two settings make an account non-delegable, and both apply to S4U:

- **"Account is sensitive and cannot be delegated"** (the `NOT_DELEGATED` flag on the user).
- **Membership in the Protected Users group**, which among other things also forbids delegation, forbids NTLM, requires AES, and caps TGT lifetime at four hours.

For these users, S4U2Self returns a non-forwardable ticket, and S4U2Proxy is refused for both classic KCD and RBCD. The gateway logs a Kerberos error and the user gets an error page.

This is working as intended: you don't want domain admins' identities usable by a web gateway. But it's a classic demo failure, because the account people grab to test with is often an admin account, and admin accounts are exactly what's in Protected Users. Test with an ordinary user.

## The last hop: HTTP Negotiate

The gateway now holds a service ticket for Alice to `HTTP/web01.apps.example.com`. Getting it to IIS uses the same HTTP exchange a browser uses, defined in RFC 4559.

The first request carries no credentials, and IIS answers with a challenge that lists what it accepts:

```http
GET /reports/ HTTP/1.1
Host: web01.apps.example.com

HTTP/1.1 401 Unauthorized
WWW-Authenticate: Negotiate
WWW-Authenticate: NTLM
```

The client retries with an `Authorization` header carrying a base64 SPNEGO token that wraps the Kerberos AP-REQ:

```http
GET /reports/ HTTP/1.1
Host: web01.apps.example.com
Authorization: Negotiate YIIHHgYGKwYBBQUCoIIHEjCCBw6gMDAuBgkqhkiC9xIBAgIGCSqGSIb3EgECAgYKKwYBBAGCNwICHgYKKwYBBAGCNwICCqKCBtgEggbUYIIG0AYJKoZIhvcSAQICAQBuggbAMIIGvKADAgEFoQMCAQ6iBwMFACAAAACjggUAYYIE…

HTTP/1.1 200 OK
WWW-Authenticate: Negotiate oYG3MIG0oAMKAQChCwYJKoZIgvcSAQICooGfBIGcYIGZBgkqhkiG9xIBAgICAG+BiTCBhqADAgEFoQMCAQ+iejB4oAMCARKicQRv…
```

The final `WWW-Authenticate: Negotiate oYG…` is the AP-REP, used for mutual authentication: the server proving it, too, holds the key.

A useful trick when reading captures: the first characters of the token tell you which protocol is inside. A Kerberos SPNEGO token starts with `YII` (ASN.1 application tag `0x60`). A token starting with `TlRMTVNTUA` is base64 for `NTLMSSP`, meaning the client fell back to NTLM. A gateway doing S4U can't fall back to NTLM (it has no password to compute NTLM with), so in this design a `TlRM` token or an `NTLM` header loop means something upstream failed.

One more detail matters specifically for gateways. IIS, by default, **remembers a successful Kerberos authentication for the rest of the TCP connection** (`authPersistNonNTLM` is true). A browser connection belongs to one user, so that's fine. A gateway that pools backend connections across users could send Bob's request down a connection IIS has already associated with Alice. Make sure your gateway either keeps per-user backend connections or authenticates every request, or set `authPersistSingleRequest` on the site.

## The IIS side: which account decrypts the ticket?

Here is the setting combination that produces most "I registered the SPN and it still doesn't work" threads. Recall that a service ticket is encrypted with the key of **the account that owns the SPN**. IIS must decrypt it with **the same** key. Which key IIS uses depends on two settings.

### Kernel-mode authentication

Since IIS 7, Windows Authentication runs in kernel mode by default (`useKernelMode="true"`). The HTTP.sys driver handles the Negotiate exchange before the request reaches the worker process, which is faster and avoids some connection issues. But HTTP.sys runs as the machine, so by default it decrypts tickets with the **computer account's** key.

### useAppPoolCredentials

If your app pool runs as a domain service account (say `svc-reports`) and you registered the SPN on that account, set `useAppPoolCredentials="true"`. That tells kernel-mode auth to decrypt with the app pool identity's key instead.

```text
%windir%\system32\inetsrv\appcmd.exe set config "Reports" -section:system.webServer/security/authentication/windowsAuthentication /useKernelMode:"True" /useAppPoolCredentials:"True" /commit:apphost
```

The combinations:

| SPN registered on | App pool identity | Setting | Result |
|---|---|---|---|
| Computer account (via `HOST`) | Anything | Defaults | Works |
| `svc-reports` | `svc-reports` | `useAppPoolCredentials=true` | Works |
| `svc-reports` | `svc-reports` | Defaults | `KRB_AP_ERR_MODIFIED` |
| Computer account | `svc-reports` | `useAppPoolCredentials=true` | `KRB_AP_ERR_MODIFIED` |
| Both | Anything | Anything | Duplicate SPN, unpredictable |

`KRB_AP_ERR_MODIFIED` is the error a server reports when it can't decrypt a ticket, and it almost always means "the key that encrypted this isn't the key I'm using." It looks like tampering, but it's nearly always this table.

The simplest working setup is the first row: reach the site by the server's own hostname, leave the defaults, register nothing. Some gateways, Okta Access Gateway among them, document exactly that path for IIS for this reason. When you need a friendly hostname or a web farm behind a load balancer, move to row two: one service account, one SPN on it, and the same app pool identity on every node.

### The rest of the IIS checklist

- **Anonymous Authentication disabled, Windows Authentication enabled.** If anonymous is on, IIS never sends the 401 and the app sees no user.
- **Provider order: Negotiate above NTLM.** The providers list under Windows Authentication is ordered. If NTLM is first, browsers may never try Kerberos. While testing, you can set the provider to `Negotiate:Kerberos` only: it removes the NTLM fallback, so a Kerberos failure becomes a visible 401 instead of a silent downgrade.
- **AES on the service account.** Microsoft has been moving domain controllers to stop issuing RC4 service tickets by default for accounts with no explicit `msDS-SupportedEncryptionTypes` (the rollout is tied to CVE-2026-20833). A service account whose password predates AES support in the domain has only RC4 keys. Reset its password once to generate AES keys, and set the encryption types explicitly.
- **Rotate keytabs with passwords.** If the gateway authenticates with a keytab, the keytab holds the key **and** a key version number (kvno). Resetting the service account's password increments the kvno, and the old keytab stops working immediately with a preauth or decryption error. Generate a new keytab every time the password changes, and treat the file like the password.

## Testing and troubleshooting

Kerberos fails quietly: browsers fall back, gateways show a generic error, and the app just sees an anonymous request. Test each hop on its own.

### 1. SPNs

```text
setspn -Q HTTP/web01.apps.example.com      # who owns this SPN?
setspn -L svc-reports                      # what SPNs does this account have?
setspn -F -X                               # find duplicates across the forest
```

### 2. A plain browser, from a domain-joined client

Before involving the gateway, confirm that the app does Kerberos at all. On a domain-joined machine, put the site in the Local Intranet zone (or in the `AuthServerAllowlist` browser policy), because browsers only send Negotiate to hosts they're told to trust. Then:

```text
klist purge
# browse to https://web01.apps.example.com/
klist
```

You should see a ticket for `HTTP/web01.apps.example.com`. If it isn't there, the client never asked, which points at zone or browser policy. If it's there and the app still shows a 401 or a login box, the problem is on the IIS side: go back to the decryption-account table.

From a Linux or macOS box with a TGT, `curl` does the same thing:

```bash
kinit alice@CORP.EXAMPLE.COM
curl --negotiate -u : -v https://web01.apps.example.com/reports/
```

### 3. S4U without the gateway

You can exercise protocol transition with the gateway's own credentials, using MIT Kerberos tools, which is what most Linux-based gateways use under the hood. `kvno -U` does S4U2Self; adding `-P` does S4U2Proxy:

```bash
kinit -k -t svc-gateway.keytab svc-gateway@CORP.EXAMPLE.COM
kvno -U alice -P HTTP/web01.apps.example.com@APPS.EXAMPLE.COM
klist
```

If this works, AD is configured correctly and any remaining problem is in the gateway's configuration or the IIS side. If it fails, the error tells you which half: a failure on the S4U2Self step points at the user mapping or the gateway account; a `KDC_ERR_BADOPTION` on the proxy step points at delegation settings or a non-delegable user. (Penetration testers use Impacket's `getST.py` and Rubeus for the same thing, and you'll see them in a lot of write-ups.)

### 4. The domain controller's view

Every TGS request is logged on the issuing DC as **event 4769** ("A Kerberos service ticket was requested"). It includes the requested service, the encryption type, a failure code, and, for delegation, a **Transited Services** field that names the front end that requested the ticket on the user's behalf. Event **4768** logs TGT requests. In a cross-domain setup, remember that the S4U2Self and S4U2Proxy events can land on DCs in different domains.

### 5. The errors you'll actually see

| Error | Usually means |
|---|---|
| `KDC_ERR_S_PRINCIPAL_UNKNOWN` | No account has the requested SPN (typo, CNAME, missing SPN) |
| `KDC_ERR_PRINCIPAL_NOT_UNIQUE` | Duplicate SPN |
| `KDC_ERR_C_PRINCIPAL_UNKNOWN` | S4U2Self for a user name AD doesn't know: identity mapping |
| `KDC_ERR_BADOPTION` | Delegation not allowed: missing KCD/RBCD entry, "Kerberos only" with classic KCD, or a protected / sensitive user |
| `KDC_ERR_ETYPE_NOTSUPP` | No common encryption type, often an RC4-only service account |
| `KDC_ERR_PREAUTH_FAILED` | Wrong key: bad password or stale keytab |
| `KRB_AP_ERR_MODIFIED` | Service decrypted with the wrong account's key: SPN on one account, IIS using another |
| `KRB_AP_ERR_SKEW` | Clocks more than five minutes apart (gateway appliances drift) |

Wireshark with the `kerberos` filter shows all of these on the wire, and it's often faster than reading logs when you can capture on the gateway.

## What it all adds up to

Kerberos constrained delegation with protocol transition is a translation layer between two eras of identity. Modern authentication happens at the front: phishing-resistant credentials, device trust, risk policy, session controls. Kerberos does what it has always done at the back: a short-lived, KDC-signed ticket with the user's groups in it, validated offline by an app that doesn't need to change.

The parts worth remembering:

- **Kerberos is symmetric.** Every ticket is encrypted for one account's key. Nearly every failure in the last hop is a mismatch between the account the KDC used and the account IIS decrypts with.
- **Unconstrained delegation hands the front end the user's TGT.** Don't use it. Classic KCD and RBCD hand it only tickets to named targets.
- **RBCD is the one that crosses domains**, and it's configured on the resource, which makes the resource object's ACL part of your security boundary.
- **S4U2Self means AD trusts the gateway's word about who the user is.** The gateway's service account and its identity mapping are now as sensitive as anything in your IdP.
- **Protected Users and sensitive accounts can't be delegated**, by design. Test with a normal user.

Legacy apps aren't going anywhere soon. Done carefully, this is how they get the benefit of modern authentication without being rewritten, and without anyone's password leaving the IdP.
