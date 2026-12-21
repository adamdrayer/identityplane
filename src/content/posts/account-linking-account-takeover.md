---
title: "When account linking turns into account takeover"
description: "A critical Keycloak flaw let a user with a brokered account log in as someone else - a look at why account linking is the riskiest decision in federation, and what safe linking looks like."
date: 2026-12-22
tags: [federation, account-linking, keycloak, oidc, saml]
---

## A brokered login, and someone else's session

On December 15, Red Hat published [CVE-2026-127227](https://hol.org/blog/keycloak-127227-brokered-login-takeover) (CVSS 9.6) and the Keycloak project shipped 26.8.3 to fix it. The short version: someone with a valid account at an identity provider your Keycloak realm trusts, who also knows a target's username, could finish a login in the target's session. They never needed the target's password or MFA.

A public proof of concept appeared the next day. On December 20, BleepingComputer reported that responders suspect the flaw in some intrusions. Red Hat hasn't confirmed exploitation, and the CVE isn't in CISA's Known Exploited Vulnerabilities catalog.

The bug itself is one implementation slip, and the fix is an upgrade. The step it lives in deserves a longer look. Account linking is where a federated login decides *whose account you get*, and most of us configured that decision once and never looked at it again.

## The familiar flow: what a brokered login does

You've seen brokered login from both sides. As a user, it's "Sign in with Google" on a SaaS app. As an admin, it's a partner's SAML identity provider added to your Okta org, or a customer's Entra tenant federated into your Keycloak realm.

Under the hood, the steps are much the same everywhere:

1. The user picks an external identity provider and signs in there.
2. The external IdP sends back an assertion: an OIDC ID token or a SAML response that says who the user is.
3. The broker validates it and looks for an existing **link**: a stored record that says "this external identity belongs to that local account."
4. If a link exists, the broker signs the user in to the linked account. Done.
5. If there is no link, the broker runs a **first-login** step. It either matches the external identity to an existing local account, creates a new account, or asks the user what to do.

Step 3 is a lookup. Step 5 is a policy decision, and it's the one that matters. Whatever rule you set there decides which local account a stranger's assertion can land in.

## What broke in Keycloak

The Keycloak flaw sits right after step 4. When a brokered login completes, Keycloak marks the authentication session as complete. On affected versions, it recorded *that* the login completed, but not *which user* completed it.

That gap was reachable. According to the [public write-ups](https://hol.org/blog/keycloak-127227-brokered-login-takeover), a password-reset step could clear the user selected in the session while the completion flag survived. The attacker signs in through the trusted IdP with their own linked account, then steers the same session toward the target's username. The completion endpoint sees a completed login and finishes it for whichever user is now selected.

The tested preconditions were:

- An identity provider the realm trusts, with a post-login flow that completes.
- An attacker account at that IdP that is linked to a local Keycloak user.
- The target's username.
- "Forgot password" (reset credentials) enabled on the realm.

Red Hat says the first-login path, for an external identity with no local account yet, has the same flaw. The fixed versions are Keycloak 26.8.3, Red Hat build of Keycloak 26.4.19 and Red Hat Single Sign-On 7.6.15. There is no workaround. If you've deployed custom `AuthenticationSessionModel` code, the 26.8.3 upgrade notes add a `resetAuthentication()` method you need to implement.

For hunting, look for a password-reset event for a user that doesn't exist, close in time to a brokered login that ends in a different account from the one it started with.

## Linking is a decision, and decisions fail two ways

Every link boils down to the sentence "this external identity is that local account." There are two ways that sentence ends up false.

**The evidence is weak.** The broker links on something an attacker can influence, like an email address or a username. That's a *key* problem.

**The decision isn't bound to the user it was made for.** The broker gets the evidence right, but the result floats free of the session or the user, so it can be applied to someone else. That's a *binding* problem, and it's what happened in Keycloak.

Binding failures are bugs. They get CVEs, and vendors patch them. Key failures are usually *settings*. Nobody files a CVE when an admin turns on "link accounts with matching email," so they last much longer.

## The key problem: auto-linking on email

Email is the most common linking key because it's the one thing every IdP sends and every local account already has. It's also weak evidence:

- **The external IdP asserts it.** Your broker is trusting another organization's directory to say who owns an address.
- **It can often be changed.** Depending on the IdP, users or that IdP's admins can edit it.
- **It may never have been verified.** Some IdPs will put any address in the email claim.
- **Addresses and domains get recycled.** People leave, mailboxes are reassigned, and companies fold and their domains go up for sale.

None of this is theoretical. In [nOAuth](https://www.semperis.com/blog/noauth-abuse-alert-full-account-takeover/), apps that trusted the email claim from multi-tenant Entra sign-ins could be taken over by an attacker who set the victim's address on an account in their own tenant. Semperis still found 9 of 104 tested apps vulnerable in June 2025. Separately, [Truffle Security](https://trufflesecurity.com/blog/millions-at-risk-due-to-google-s-oauth-flaw) bought a failed startup's domain, recreated its Google Workspace addresses, and showed they could sign in to former employees' SaaS accounts.

Both are cases of apps keying users on email. Account linking is the same mistake one layer up, in the broker. Next week's post goes deeper on which claims you can actually key on.

## How the major platforms handle linking

Each major platform answers the first-login question differently. Here's what each one matches on, and the guardrails it gives you.

| Platform | How a new external identity finds a local account | Guardrails |
| --- | --- | --- |
| **Keycloak** | The default first-login flow looks for a local account with the same email or username. If one exists, the user must confirm the link and prove they own the account, either through an email link or by signing in to it again. Admins can build flows that link automatically. | [Keycloak's own docs](https://docs.redhat.com/en/documentation/red_hat_build_of_keycloak/26.2/html/server_administration_guide/identity_broker) call automatic linking of an existing account a potential security vulnerability, because information from an external IdP can't always be trusted. Re-authentication can require OTP. |
| **Okta** (inbound federation) | With automatic linking enabled, Okta maps an IdP username (an expression over the assertion) and matches it against a field you pick, such as the Okta username or email. If nothing matches, it can create the user with JIT provisioning. | [Auto-link filters](https://help.okta.com/en-us/Content/Topics/Security/idp-add-saml.htm): include specific groups, exclude specific users, and exclude admins. A regex filter limits which usernames are considered. Okta recommends matching on a persistent Name ID, and reviewing `user.authentication.auth_via_IDP` events that target privileged users. |
| **Auth0** | Auth0 doesn't link accounts automatically. Linking happens in an Action or through the Management API. | The [docs](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/link-user-accounts) say every link should authenticate both accounts first, and the sample Action skips users with unverified email. |
| **Entra ID** (B2B guests) | A guest starts as an invitation to an email address. At [redemption](https://learn.microsoft.com/entra/external-id/redemption-experience), Entra routes by that address: an existing Entra tenant, a SAML/WS-Fed IdP that owns the domain, Google, a Microsoft account, or a one-time passcode sent to the address. Whatever identity redeems is bound to the guest, and the [Identities](https://learn.microsoft.com/entra/external-id/user-properties) property records its issuer. | SAML [direct federation](https://learn.microsoft.com/entra/external-id/direct-federation) requires a persistent NameID. Cross-tenant access settings can change the redemption order. |

Two rows deserve a closer look.

Okta's admin exclusion is the single most useful checkbox on this list. An attacker who can get a matching username out of a partner IdP shouldn't be able to land in a super admin account, and with "exclude admins" they can't. Okta's docs point out that if you exclude privileged users with a regex filter instead, nobody updates that regex when you create new admins.

Entra's model is safer than it looks at first, and riskier in one place. Once a guest redeems, the guest is tied to an issuer and an identity, not to an email, and Microsoft notes that a later email change at the guest's home organization doesn't even sync to the guest object. But the link can be moved on purpose. [Resetting redemption status](https://learn.microsoft.com/en-us/entra/external-id/reset-redemption-status) sends a fresh invitation, keeps the guest's object ID, group memberships and app assignments, and binds the guest to whoever redeems it next, possibly at a new email address and identity provider. The least privileged role that can do it is Helpdesk Administrator. In other words, it's a relinking button. A help desk that can be talked into "my email changed, can you resend my invite?" can hand an attacker every app a partner account has.

## What safe linking looks like

Pulling it together, safe linking has six properties.

**Link on an identifier the IdP can't reassign.** In OIDC that's the `iss` and `sub` pair. In SAML it's a persistent NameID together with the IdP's entity ID. Store that pair on the link and look it up on every login. Email and username are for display and routing, not for deciding who someone is.

**Make the first link prove control of the local account.** A matching email is a hint, not proof. The user should sign in to the existing account, with MFA, before the external identity is attached to it. Keycloak's default flow and Auth0's guidance both work this way. Automatic linking skips this step.

**Never auto-link privileged accounts.** Admins, break-glass accounts and service owners should link by hand or not at all. In Okta that's the "exclude admins" filter. In Keycloak, keep automatic flows away from realms that hold admin users.

**Scope each IdP to what it may assert.** A partner IdP should only be able to sign in users from the partner's domain or a defined group. Entra's domain-based federation and Okta's include-groups and regex filters both do this.

**Bind the linking state to the session and the user.** This is the Keycloak lesson, and it applies to anyone building a broker, including the custom login flows teams build on top of one. Any "this step is complete" flag has to name the user it completed for, and the next step has to check that it still matches.

**Treat link changes as security events.** Log every new link, every relink and every reset of a guest's redemption. Alert when one touches a privileged account. Review links on a schedule, just as you review group memberships.

## What to do this week

If you run Keycloak or the Red Hat build of Keycloak, upgrade to a fixed version. Check the version you're running with `bin/kc.sh --version`.

Then spend half an hour on your inbound federation, whatever platform it's on:

1. List every external IdP and its link policy. Note which ones link automatically, and on which attribute.
2. Turn on admin exclusion (or its equivalent) on every IdP that links automatically.
3. Pull the links created in the last 30 days and check any that landed on a privileged account.
4. Find out who can reset a guest's redemption status, and make sure your help desk process for "resend my invite" verifies the person first.

Next week: why `sub` and `email` aren't interchangeable, and the family of takeovers that comes from treating them as if they were.

## References

- HOL, [Keycloak CVE-2026-127227 (GHSA-rhfc-r2wr-85hh) brokered-login bypass](https://hol.org/blog/keycloak-127227-brokered-login-takeover)
- Red Hat build of Keycloak, [Integrating identity providers](https://docs.redhat.com/en/documentation/red_hat_build_of_keycloak/26.2/html/server_administration_guide/identity_broker)
- Okta, [Add a SAML Identity Provider](https://help.okta.com/en-us/Content/Topics/Security/idp-add-saml.htm)
- Auth0, [Link user accounts](https://auth0.com/docs/manage-users/user-accounts/user-account-linking/link-user-accounts)
- Microsoft Learn, [B2B collaboration invitation redemption](https://learn.microsoft.com/entra/external-id/redemption-experience)
- Microsoft Learn, [Properties of a B2B collaboration user](https://learn.microsoft.com/entra/external-id/user-properties)
- Microsoft Learn, [Federation with SAML/WS-Fed identity providers for guest users](https://learn.microsoft.com/entra/external-id/direct-federation)
- Microsoft Learn, [Reset redemption status for a guest user](https://learn.microsoft.com/en-us/entra/external-id/reset-redemption-status)
- Semperis, [nOAuth abuse alert: full account takeover](https://www.semperis.com/blog/noauth-abuse-alert-full-account-takeover/)
- Truffle Security, [Millions at risk due to Google's OAuth flaw](https://trufflesecurity.com/blog/millions-at-risk-due-to-google-s-oauth-flaw)
