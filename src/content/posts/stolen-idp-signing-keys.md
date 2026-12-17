---
title: "What an attacker gets from stolen IdP signing keys"
description: "An intruder on an Apereo CAS server took SAML and OAuth signing keys and 9,000 TOTP seeds. What each artifact lets them forge, why your logs won't show it, and what rotation really involves."
date: 2026-12-22
tags: [saml, oidc, mfa, incident-response]
---

## Three SSO servers in six days

On December 7, CrowdStrike published an account of three intrusions in October against organizations running [Apereo CAS](https://apereo.github.io/cas/), the open-source single sign-on server that is common in universities and shows up more often than you'd expect in enterprises. A U.S. logistics company was hit on October 4, a multinational insurer on October 5 and a U.S. insurer on October 9.

The initial access was most likely an unauthenticated Spring Expression Language (SpEL) injection in the CAS login page: a crafted `theme` header on the public login endpoint ended up evaluated as an expression, which ran commands as the CAS service account. Apereo was told on September 4 and shipped the fix in 7.3.8.3 with an advisory on September 8. The advisory had no CVE, because the CAS project doesn't request them, so scanners keyed on CVE IDs had nothing to flag. The first intrusion came four weeks later.

The operator worked in short bursts with 5 to 20 minute pauses, wrote commands that looked machine-generated, and got noticeably more efficient from one victim to the next. CrowdStrike assessed it as a human driving an LLM-based agent. In the third intrusion, the operator found a proprietary encryption class inside the CAS WAR file, loaded it in memory through `jshell`, and used it to decrypt stored credentials, in under six minutes and using only tools already on the host.

What they took is the subject of this post. From the insurer on October 5, in about an hour:

- about **9,000 TOTP seeds**, pulled from the MFA database with Groovy SQL scripts
- the **SAML IdP private keys**
- **OAuth/OIDC signing material** and every OIDC service registration
- **Kerberos keytabs**

The other two victims lost LDAP bind credentials, a LAPS password, a wildcard TLS private key and, in the first case, real SSO tickets for six downstream applications. CrowdStrike's own summary of the signing material is blunt: these are "all materials needed to forge authentication tokens and bypass MFA across every system that CAS federates."

Patching CAS closes the door they came in through. It does nothing about what they carried out. The rest of this post is about why, artifact by artifact.

## An IdP is a signature that other systems believe

It helps to be precise about what an identity provider actually is to the applications behind it.

A SAML service provider or an OIDC relying party never talks to your password database or your MFA server. It receives a document (a SAML assertion, an ID token, a JWT access token) and checks one thing above all: that the document is signed by a key it was told to trust. The trust relationship is configured once, at onboarding, by pasting in a certificate or pointing at a JWKS URL. After that, "the user authenticated at the IdP" and "this document carries a valid signature from the IdP's key" are the same statement.

That has three consequences, and they shape everything below:

1. **Forging is offline.** The attacker doesn't need your IdP to be up, reachable or still compromised. They need a laptop, the key and the relying party's entity ID or client ID.
2. **The IdP never sees it.** A forged assertion goes straight from the attacker to the application. Your IdP's audit log, the place you'd naturally look, has no record of it.
3. **Every policy you enforce at the IdP is skipped.** MFA, device trust, conditional access, risk scoring and session limits all run before the IdP signs. A forged document claims they passed, and the application has no way to tell.

So the blast radius of a signing key is not "the IdP". It's every relying party that validates that key locally.

## What each stolen artifact buys

### SAML signing key: any user, any app, any attributes

A SAML assertion is an XML document wrapped in an XML signature. Here is the part that matters, trimmed:

```xml
<saml2:Assertion ID="_8f1c2e…" IssueInstant="2026-10-05T04:12:09Z" Version="2.0">
  <saml2:Issuer>https://sso.insurer.example/cas/idp</saml2:Issuer>
  <ds:Signature> … RSA-SHA256 over this Assertion, by the IdP signing key … </ds:Signature>
  <saml2:Subject>
    <saml2:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">
      cfo@insurer.example
    </saml2:NameID>
    <saml2:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
      <saml2:SubjectConfirmationData NotOnOrAfter="2026-10-05T04:17:09Z"
          Recipient="https://payroll.example.com/saml/acs"/>
    </saml2:SubjectConfirmation>
  </saml2:Subject>
  <saml2:Conditions NotBefore="2026-10-05T04:12:09Z" NotOnOrAfter="2026-10-05T04:17:09Z">
    <saml2:AudienceRestriction>
      <saml2:Audience>https://payroll.example.com</saml2:Audience>
    </saml2:AudienceRestriction>
  </saml2:Conditions>
  <saml2:AuthnStatement AuthnInstant="2026-10-05T04:12:08Z">
    <saml2:AuthnContext>
      <saml2:AuthnContextClassRef>
        urn:oasis:names:tc:SAML:2.0:ac:classes:MultiFactorContract
      </saml2:AuthnContextClassRef>
    </saml2:AuthnContext>
  </saml2:AuthnStatement>
  <saml2:AttributeStatement>
    <saml2:Attribute Name="groups"><saml2:AttributeValue>payroll-admins</saml2:AttributeValue></saml2:Attribute>
  </saml2:AttributeStatement>
</saml2:Assertion>
```

Every field in that document is the attacker's choice once they hold the key:

- **`NameID`**: any user, including ones who never log in through SSO and accounts whose passwords you reset during the incident. The service provider doesn't check with the IdP whether the user exists or is active.
- **`AuthnContextClassRef`**: the assertion can claim MFA happened. Applications that step up for sensitive actions based on this value will accept it.
- **`AttributeStatement`**: group and role attributes are how most SaaS apps map users to permissions. The attacker can write `payroll-admins` into anyone's assertion. With just-in-time provisioning on, they can even create users who don't exist.
- **`Audience` and `Recipient`**: one key typically signs for every SP. The attacker repeats the exercise for each application in your metadata.
- **Timestamps**: set to "now" every time, so the assertion is always fresh.

There is one more SAML wrinkle. If the IdP also used a separate **encryption** key, or the same key pair for both purposes, the attacker can decrypt any encrypted assertions or `NameID`s they captured in transit or in logs. Most deployments only sign, but check.

This is the attack CyberArk named **Golden SAML** in 2017, by analogy with Kerberos golden tickets. It became famous in 2020, when the SolarWinds intruders extracted AD FS token-signing certificates and used them to sign their way into Microsoft 365 tenants as whoever they liked.

### OIDC and JWT signing keys: ID tokens and, sometimes, access tokens

The OIDC equivalent is a JWT. A relying party fetches the IdP's JWKS (its published public keys), picks the key whose `kid` matches the token header, and verifies the signature:

```json
// header
{ "alg": "RS256", "kid": "cas-oidc-2025", "typ": "JWT" }

// claims
{
  "iss": "https://sso.insurer.example/cas/oidc",
  "aud": "claims-portal",
  "sub": "jsmith",
  "email": "jsmith@insurer.example",
  "amr": ["pwd", "otp"],
  "acr": "mfa",
  "auth_time": 1791173529,
  "iat": 1791173529,
  "exp": 1791177129,
  "nonce": "n-0S6_WzA2Mj"
}
```

With the private key behind `cas-oidc-2025`, producing this is one function call in any JWT library. The same reasoning as SAML applies: any `sub`, any `amr`/`acr`, any custom claims such as roles or tenant IDs.

What's different is that OIDC splits into two kinds of token, and they fail differently.

**ID tokens** go to the client application during a login flow, alongside a `state` and a `nonce` the client generated. A forged ID token is most useful against clients that accept tokens without a real redirect flow (native apps and backends that take an ID token as proof of login, or "sign in with" endpoints that just verify a posted JWT). Against a well-built web client using the authorization code flow, the attacker has more work to do: the client fetches the token from the IdP's token endpoint itself, so the attacker has to either be in that path or find an entry point that accepts a token directly. Plenty of real applications have one.

**Access tokens** are where the bigger exposure usually is. If the IdP issues JWT access tokens and your APIs validate them locally against the JWKS, the attacker can mint tokens for any API, any scope, any audience, and call those APIs directly. No browser, no login page, no client involved. CAS can issue JWT access tokens, and most IdPs, Okta included, issue them by default.

There is a useful contrast hiding here. A relying party that **calls back to the IdP** to validate a credential is not exposed to a stolen signing key at all:

- The CAS protocol's own service tickets are random strings that the application sends to CAS's `/serviceValidate` endpoint. A stolen key doesn't help forge one.
- Opaque OAuth access tokens checked through token introspection ([RFC 7662](https://datatracker.ietf.org/doc/html/rfc7662)) are only as valid as the IdP says they are.

Self-contained signed tokens trade that round trip for performance and availability. That's usually the right trade, but it means the private key *is* the IdP, as far as those relying parties are concerned. When you inventory blast radius, sort relying parties by how they validate, not by which protocol they speak.

The stolen **OIDC service registrations** matter too. They hold client IDs, redirect URIs, and in many deployments client secrets. With a confidential client's secret the attacker can redeem authorization codes, refresh tokens or client credentials grants as that client, and the registration tells them exactly which audiences and scopes each client is allowed.

### TOTP seeds: the second factor, copied

TOTP ([RFC 6238](https://datatracker.ietf.org/doc/html/rfc6238)) is a shared secret, a timestamp and HMAC. The code on your phone is:

```text
T     = floor(unix_time / 30)
HMAC  = HMAC-SHA1(seed, T as 8-byte big-endian)
off   = HMAC[19] & 0x0f
code  = (HMAC[off..off+3] & 0x7fffffff) mod 10^6
```

The server stores the same seed so it can compute the same code. That's the whole design: there is no public key and nothing the phone proves that the server couldn't also produce. Whoever holds the seed *is* the authenticator, for as long as the user stays enrolled with it. The few lines of Python it takes to print the current code for any of the 9,000 accounts are in every TOTP tutorial.

On their own, seeds are only half a login: the attacker still needs the password. But this was an IdP, so they also had LDAP bind credentials and the directory itself, and in the first intrusion they overwrote four users' passwords outright. Password plus seed is a complete, policy-compliant login *through your real IdP*, which makes it look entirely legitimate.

Two details make seed theft worse than it sounds:

- **It survives the patch and the key rotation.** Seeds keep working until each user re-enrolls, and re-enrolling 9,000 people is an organizational project, not a config change.
- **Encryption at rest rarely saves you.** CAS can encrypt and sign stored MFA registrations, but the keys for that live in the same configuration the attacker could read as the CAS process. The third intrusion showed an operator happy to load the victim's own decryption class to recover secrets.

The precedent is 2011, when attackers took data related to RSA SecurID seeds and later used it against Lockheed Martin, and RSA ended up offering to replace tokens for its customers. Fifteen years on, it's the same lesson: a factor that the server can compute is a factor the server can leak.

### Session keys, keytabs and the rest

The signing keys get the headlines, but an IdP holds other keys that are worth understanding:

- **SSO session cookie keys.** CAS signs and encrypts its ticket-granting cookie (TGC) with keys in its configuration. An attacker who can mint a valid TGC can walk up to CAS itself with a session for any user and have CAS issue *genuine* service tickets and assertions. This is the inverse of signing-key forgery: the activity does appear in IdP logs, but it looks like ordinary SSO from a user who logged in earlier.
- **Kerberos keytabs.** CAS uses them for SPNEGO desktop SSO. A keytab holds the service account's long-term key, which is enough to forge Kerberos service tickets to that service (a silver ticket) or to decrypt tickets sent to it. Combined with the Kerberoasting of six service accounts in the third intrusion, this is a path from the IdP into Active Directory.
- **The wildcard TLS key.** With it, an attacker who can get on the network path, or poison DNS, can impersonate the IdP's login page itself and collect passwords and live codes from users.
- **LDAP bind and LAPS credentials.** These are ordinary credentials, but they turn "we own the SSO server" into "we can read and change the directory it trusts".

Put together, the October 5 haul covers every way someone can prove who they are to that organization: forged assertions for the federated apps, forged tokens for the APIs, working MFA codes for the IdP itself, and Kerberos for the Windows estate.

## We've seen this before, twice

Two earlier incidents are worth a closer look, because each one teaches something the CAS case alone doesn't.

**SolarWinds and Golden SAML (2020).** The attackers had to extract AD FS token-signing certificates (which AD FS protects with a key stored in Active Directory), so they needed domain-level access first. Once they had them, their access to Microsoft 365 went through forged assertions that AD FS never logged. CISA's guidance afterwards ([AA21-008A](https://www.cisa.gov/news-events/cybersecurity-advisories/aa21-008a)) is largely about the detection problem this creates: looking for cloud sign-ins with no matching AD FS issuance event. Lesson: **you find forged assertions by correlation, not by looking at the IdP.**

**Storm-0558 and the Microsoft consumer key (2023).** An attacker obtained a 2016 Microsoft account (consumer) signing key that should have been retired years earlier. A validation flaw let tokens signed with that consumer key be accepted for enterprise Exchange Online mailboxes, and the attacker read mail at about two dozen organizations, including the U.S. State Department, which spotted it through a custom alert on unusual mailbox access. The [Cyber Safety Review Board](https://www.cisa.gov/resources-tools/resources/CSRB-Review-Summer-2023-MEO-Intrusion) called it "a cascade of security failures", and Microsoft could not establish how the key was stolen. Lessons: **old keys don't die unless you kill them**, **relying parties must check the issuer and audience the key is meant for, not just the signature**, and **the relying party's logs, not the IdP's, caught it.**

The CAS campaign adds a third lesson: when the IdP is self-hosted software on a Linux box, getting the keys can take ten minutes and a header, not a nation-state's patience.

## Why your logs won't show it

It's worth stating the detection problem plainly, because it's the part teams most often get wrong during response.

| What the attacker uses | Appears in IdP logs? | Where it does appear |
|---|---|---|
| Forged SAML assertion | No | Service provider sign-in logs |
| Forged ID token | No | Client application logs |
| Forged JWT access token | No | API gateway or API access logs |
| Stolen TOTP seed (with password) | Yes, as a normal successful MFA login | IdP logs, indistinguishable without context |
| Forged SSO session cookie | Yes, as normal SSO | IdP logs, as tickets with no preceding login |
| Kerberos silver ticket | No (KDC not involved) | Target service, if it logs at all |

The left column is what you'll be asked about in the incident bridge. The right column is where you need to look, and those logs usually belong to different teams, with different retention, in different tools.

## Detection that does work

There's no single signature for a forged token, but there are good tests. Most of them compare what a relying party saw against what the IdP actually issued.

**Correlate relying-party sign-ins with IdP issuance.** Every legitimate SAML assertion and ID token has a corresponding event in the IdP's audit log: an assertion ID, a token ID, a session. Join service provider and API logs back to IdP issuance by user and time (or by assertion ID or `jti` where both sides record it), and flag sign-ins with no matching issuance. This is the Golden SAML detection, and it generalizes to any IdP.

**Check identifiers the attacker had to invent.** A forger has to make up assertion IDs, `jti` values, session IDs (`sid`) and `auth_time`. They will usually be well-formed but won't exist in your IdP's records. If your applications log those fields, this is the cheapest check you have.

**Watch for tokens that are too good.** Forgers tend to get small things wrong: a lifetime different from your policy, a claim set from an older version of your configuration, an `amr` value your IdP never emits, a `kid` that is valid but no longer the active signing key, or a user who is disabled or doesn't exist in the directory.

**For TOTP, look at behavior rather than the code.** A correct code proves nothing now. Look for MFA successes from new devices and networks clustered across many accounts, logins for users who were asleep or on leave, and the same code accepted twice (many TOTP servers keep a short record of used codes to block replay, and attempts to reuse one are worth alerting on).

**Watch the IdP host as if it were a domain controller.** The CAS intrusions were loud at the host level: shells and `jshell` spawned by the Java process, unusual `theme` header values in access logs, new `authorized_keys` entries, outbound connections from a server that should only talk to the directory and the database. None of that needed a signature for the vulnerability.

## Rotation: the part that takes weeks

If compromise of the key material can't be ruled out, the response is rotation, and rotation for an IdP is a coordination problem much more than a cryptographic one.

**1. Rebuild before you rotate.** New keys generated on a host the attacker still controls are stolen keys too. Rebuild the IdP from a known-good image on patched software, and diff the service registry (new services, changed redirect URIs, widened attribute release, edited scripts) against a backup from before the intrusion.

**2. Inventory relying parties by how they trust you.** You need, per relying party: which key it trusts, how it learns about key changes, who owns it and how fast they can act. That list is the rotation plan. It tends to fall into three groups:

- **JWKS consumers** that fetch keys dynamically. These are easy: publish the new key, make it the signing key, and *remove the old key from the JWKS*. Then wait out, or force, their key caches. Leaving the old key published "for compatibility" leaves the attacker's forgeries valid, and Storm-0558 is the case study in how long that can last.
- **SAML service providers that refresh metadata** automatically from a URL. Same pattern: new certificate in metadata, then remove the old one once you've confirmed each SP picked it up.
- **SAML service providers with a pinned certificate.** This is usually most of them. Someone has to log in to each SaaS admin console and paste the new certificate. Until that happens for a given SP, the stolen key works there, and you'll find SPs that nobody remembers owning.

**3. Rotate everything the host could read, not only the signing keys.** Client secrets in the service registry, session cookie keys (then clear the ticket registry so all SSO sessions end), Kerberos keytabs and the passwords of Kerberoastable accounts, LDAP bind and database credentials, and the TLS private key, with the old certificate revoked.

**4. Kill the downstream sessions.** Rotating the key stops *new* forgeries. It doesn't log out sessions the attacker already established in each application, and many SaaS apps keep sessions for days. Revoke sessions and refresh tokens in the applications themselves where you can.

**5. Re-enroll MFA, carefully.** Delete all TOTP registrations and scratch codes, and require re-enrollment. There's a catch: the obvious re-enrollment flow ("log in with your password, scan a new QR code") is exactly what an attacker holding passwords would do first. Use a stronger proof for re-enrollment (an existing phishing-resistant authenticator, a helpdesk check with real identity verification, or a time-limited enrollment code sent out of band), and take the opportunity to move people onto passkeys or FIDO2 keys instead.

## Making the next one smaller

Nobody can promise the next IdP won't be breached. You can make the haul a lot less valuable.

**Make signing keys non-exportable.** Put the signing keys in an HSM or a cloud KMS that signs on the IdP's behalf. An attacker with code execution can still ask for signatures while they're on the box, which is bad, but that is an online attack that ends when you evict them, rather than an offline capability they keep. This single change would have turned the worst part of the October 5 intrusion into a recoverable incident.

**Prefer authenticators with no server-side secret.** WebAuthn credentials store a public key on the server. A database of public keys is worth nothing to a thief. TOTP seeds, SMS numbers and push secrets are all reusable after theft, to differing degrees.

**Rehearse rotation before you need it.** Rotate signing keys on a schedule, even yearly, so that the relying-party inventory exists, pinned SPs are known and someone has done it once under no pressure. A rotation you've never done will take weeks during an incident.

**Use back-channel validation where it counts.** For the most sensitive APIs, an introspected opaque token or a short-lived token bound to a key the client holds (DPoP or mutual TLS, a topic for a later post) changes what a stolen signing key is worth.

**Treat the IdP as tier zero.** That means the same treatment as domain controllers: tight egress allowlists, no interpreters or debugging tools in the runtime image, no credential files on shares it can reach, alerts on any child process of the IdP's JVM, and a subscription to the vendor's security announcements that doesn't depend on a CVE ever appearing. In June, the CAS project shortened its own window before public disclosure of fixed issues from four weeks to two, on the reasoning that AI-assisted analysis turns a published fix into an exploit faster than before. The October intrusions came about four weeks after the September fix.

**A note on managed IdPs.** With a hosted IdP such as Okta, Entra ID or Ping, the signing keys live inside the provider's service, and customers can't export them (in Okta, for example, the org authorization server's keys are rotated by Okta; custom authorization servers and SAML apps let admins rotate on demand). That removes this exact attack from the customer's side and moves the key-protection problem to the vendor, which is where Storm-0558 happened. But there's a customer-side equivalent that's easy to miss: an attacker with enough admin rights doesn't need to steal your key, because they can **add a key you trust**. Registering an attacker-controlled identity provider and routing users to it, or uploading a new signing certificate to a federation trust, produces the same result as a stolen key. Okta's [cross-tenant impersonation](https://sec.okta.com/articles/2023/08/cross-tenant-impersonation-prevention-and-detection) write-up from 2023 describes exactly that pattern after a helpdesk social-engineering attack. Alert on any change to identity providers, federation settings and signing certificates as if it were a key theft, because functionally it is.

## The short version

- A stolen IdP signing key lets an attacker sign in to every relying party that validates that key locally, as anyone, with any attributes, having "passed" any policy, without touching the IdP or its logs.
- Stolen TOTP seeds turn passwords into complete, legitimate-looking logins until every affected user re-enrolls.
- Patching closes the hole. It doesn't revoke what was taken.
- Detection lives in the relying parties' logs, by correlating what they accepted with what the IdP issued.
- Rotation is a relying-party inventory problem, and the pinned SAML certificates are the long tail.
- Non-exportable keys, phishing-resistant authenticators and practiced rotation shrink the next breach, whoever your IdP vendor is.

## Further reading

**The CAS campaign:**

- [CrowdStrike: LLM-assisted campaign against Apereo CAS](https://www.crowdstrike.com/en-us/blog/crowdstrike-observed-llm-assisted-campaign-against-apereo-cas/) (December 7, 2026)
- [Cloud Security Alliance research note on the campaign](https://labs.cloudsecurityalliance.org/research/csa-research-note-llm-assisted-apereo-cas-sso-compromise-202/), with a timeline and rotation checklist
- [Apereo: changes to CAS security vulnerability response](https://apereo.github.io/2026/06/23/sec-grace-window/) (the shorter disclosure window)

**Precedents:**

- [Golden SAML](https://www.cyberark.com/threat-research-blog/golden-saml-newly-discovered-attack-technique-forges-authentication-cloud-apps/) (CyberArk, 2017) and [Golden SAML revisited: the Solorigate connection](https://www.cyberark.com/resources/threat-research-blog/golden-saml-revisited-the-solorigate-connection)
- [CISA AA21-008A](https://www.cisa.gov/news-events/cybersecurity-advisories/aa21-008a): detecting post-compromise activity in Microsoft cloud environments
- [CSRB review of the Summer 2023 Microsoft Exchange Online intrusion](https://www.cisa.gov/resources-tools/resources/CSRB-Review-Summer-2023-MEO-Intrusion) (Storm-0558)
- [Okta: cross-tenant impersonation, prevention and detection](https://sec.okta.com/articles/2023/08/cross-tenant-impersonation-prevention-and-detection)

**Standards:**

- [RFC 6238](https://datatracker.ietf.org/doc/html/rfc6238) (TOTP), [RFC 7517](https://datatracker.ietf.org/doc/html/rfc7517) (JWK and JWKS) and [RFC 7662](https://datatracker.ietf.org/doc/html/rfc7662) (token introspection)
