---
title: "Cross-App Access for MCP, part 2: configuring Okta and Claude end to end"
description: "Every object you create in Okta and Claude to make Enterprise-Managed Authorization work, for SAML or OIDC sign-in, and which field ends up in which request or token claim."
date: 2026-12-17
tags: [oauth, xaa, mcp, okta, ai-agents]
---

## Where part 1 left off

[Part 1](/posts/cross-app-access-on-the-wire/) followed Enterprise-Managed Authorization (EMA) on the wire: the user signs in to Claude with SAML or OIDC, Claude exchanges the ID token (OIDC) or a refresh token (from SAML assertion) for an ID-JAG, and redeems the ID-JAG at the MCP server's own authorization server for an access token. This post builds the same setup from the admin's side, in the order you'd actually do it, and ties every field you fill in back to the request or token claim it ends up in.

We'll keep part 1's example: a task tracker whose MCP server is `https://mcp.tracker.example/mcp`, protected by its own authorization server, `https://auth.tracker.example`. The Okta org is `https://acme.okta.com`.

## Before you start

You'll need:

- **Claude on a Team or Enterprise plan**, and an Owner or Primary Owner to set up auto-connect.
- **An Okta org with super admin access.**
- **An MCP server that supports Enterprise-Managed Authorization.** Its authorization server should support CIMD (preferred), or you pre-register an OAuth client for Claude and know its client ID and secret. DCR also works but isn't covered here, since it's being phased out. You'll also need the authorization server's issuer URL and the scopes it offers.

Two limits are worth knowing up front.

**This is for MCP servers outside Okta.** Everything here assumes the MCP server has its own authorization server, like Tracker's. An MCP server protected by an Okta custom authorization server in the same tenant is a different setup, and it's out of scope. Express admin setup, where Claude registers the trusted issuer with the app for you, is also out of scope; see [Claude's documentation](https://claude.com/docs/connectors/building/enterprise-managed-auth#support-express-admin-setup) for that.

**Usage is metered.** Okta includes this pattern with standard SSO licensing as [Agent SSO](https://www.okta.com/resources/datasheets/agent-sso/), up to 250 ID-JAGs per user, per app, per month. [Okta for AI Agents](https://www.okta.com/products/govern-ai-agent-identity/) removes this limit and adds many more features.

The objects we'll create, and how they relate:

| Object | Where | Purpose |
|---|---|---|
| Claude's SSO app (SAML or OIDC) | Okta | SSO into Claude. Produces the SAML assertion or ID token in step 1 |
| Claude's AI agent | Okta | Claude as an AI Agent identity and OAuth client. This identity is linked to the SSO app and authenticates with the OIDC app's client secret, or in the case of SAML, its own client ID and Claude's private key |
| Tracker's app | Okta | Tells Okta that Tracker exists and what its issuer URL is |
| Resource connection | Okta | The policy: authorize this AI Agent to get ID-JAGs for Tracker, what the Tracker client ID is for Claude, and which scopes are allowed |
| Trusted issuer | Tracker | Tells Tracker to accept ID-JAGs signed by `https://acme.okta.com` |
| Auto-connect for the connector | Claude | Turns the flow on, for chosen roles and scopes |

## Step 1: Claude's SSO app

If your users already sign in to Claude through Okta, this exists and you can skip ahead. Claude supports Okta SSO with either SAML or OIDC, and the choice shapes steps 2 and 3. If you're setting it up now, there are two ways:

- **Follow Claude's SSO setup.** In Claude's admin settings, the SSO setup walks you through creating a custom SAML or OIDC app in Okta and connecting it to Claude. For SAML, Claude provides the SP Entity ID, which becomes the `Audience` of every SAML assertion. For OIDC, Okta generates a client ID and client secret that you enter in Claude.
- **Use the Claude app from the Okta Integration Network (OIN).** Okta's catalog has a prebuilt Claude integration you can add instead of building a custom app. This uses SAML.

Assign the app to any users and groups who should be able to sign in to Claude via SSO. This is the same for any SSO-capable app using Okta. Which MCP servers the users can reach through Claude is controlled separately, by the resource connection in step 4.

## Step 2: Register Claude as an AI agent

SSO alone isn't enough to get an ID-JAG. Okta issues one only when there's a delegation relationship between the Okta client and the resource, and that relationship, the "resource connection" in step 4, uses the AI agent identity as its principal, not the SSO app. So Claude needs to be registered as an AI agent, linked to its SSO app.

1. Go to **Directory > AI Agents** and click **Register AI agent**.
2. Under **Profile**, give it a name and description, such as "Claude".
3. Under **User access and authentication**, choose **Select an existing app** and pick Claude's SSO app from step 1.

How the agent authenticates to Okta depends on the SSO protocol:

- **OIDC:** the agent shares the client ID with the SSO app and authenticates with the same client secret (`client_secret_basic`). Claude already knows both from the SSO setup, so there's nothing more to configure. Activate the agent now: **Actions > Activate**.
- **SAML:** a SAML app has no OAuth client ID, so the agent gets a client ID of its own and authenticates with `private_key_jwt`, using a key pair. Leave this be for now. You'll set that up and activate the agent in step 5, when you add the first MCP server for auto-connect.

## Step 3: Register Tracker and enable Cross App Access

Okta won't issue an ID-JAG for an audience it doesn't know. Tracker has to exist in Okta as an app, with Cross App Access enabled.

In this example, we add Tracker as a custom OIDC or SAML app to configure Cross-App Access to the MCP server. In your own setup, you would use the app instance already configured for SSO, assuming you have one. If the app is in the Okta Integration Network (OIN) with the **Cross App Access** functionality indicator, the issuer and scopes for the MCP server will already be filled in. If you don't have an app set up in Okta, then add one from the OIN or create one from scratch.

Then enable XAA:

1. Open Tracker's app and go to its **Machine Access** tab (formerly **Resource Server**).
2. Click **Edit** next to **Cross App Access (XAA)** and select **Enable**.
3. Fill in the fields below and click **Save**.

| Field | Example | Where it ends up |
|---|---|---|
| Issuer URL | `https://auth.tracker.example` | The ID-JAG's `aud`. Must match the `audience` in the ID-JAG request, which Claude takes from Tracker's authorization server metadata |
| Scopes | `tasks.read`, `tasks.write` | The scopes any caller may request for Tracker |
| Audience/Tenant ID (optional) | `acme-prod` | The ID-JAG's `aud_tenant`. Only needed when Tracker's authorization server uses it to tell customer workspaces apart |

The Issuer URL has to match exactly, trailing slash included.

## Step 4: The resource connection

Everything so far describes the parties. The resource connection is the authorization decision: it says that this agent may get ID-JAGs for this app, and with which scopes.

1. Go to **Directory > AI Agents**, open Claude's agent, and select the **Resource connections** tab.
2. Click **Add resource connection** and choose Tracker's app under **Application instance**. Only apps with XAA enabled appear here.
3. Fill in the fields below and click **Add**.

| Field | Example | Where it ends up |
|---|---|---|
| Claude client ID registered in Tracker | `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client` | The ID-JAG's `client_id` |
| Resource identifier | `https://mcp.tracker.example/mcp` | The ID-JAG's `resource` |
| Scopes | Allow specific scopes: `tasks.read` | Narrows what this agent may get, within the app's scope list |

The first field is the one that trips people up. It is *not* the agent's Okta client ID. It's the client ID that Tracker's authorization server knows Claude by, and Okta needs it because it writes that value into every ID-JAG it issues for Tracker. Which one you use depends on what Tracker's authorization server supports: the client ID of a client pre-registered in Tracker, a predetermined CIMD URL, or a dynamically created client registration (DCR, which is out of scope here). This tutorial uses CIMD, so the client ID is one of these URLs:

- `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client`, when Tracker's authorization server lists `private_key_jwt` in its metadata. Claude then authenticates to Tracker with `private_key_jwt`, and Tracker verifies it with the public keys at the `jwks_uri` in that document. This is the recommended setup. This isn't the authentication method configured for the AI Agent in Okta. When Tracker supports a confidential client, Claude always authenticates to Tracker with a client assertion signed with its own private key.
- `https://claude.ai/oauth/mcp-oauth-client-metadata`, when `private_key_jwt` is not supported, and Claude acts as a public client

If Tracker adds or removes `private_key_jwt` later, Claude's client ID changes, so update the resource connection to match.

In step 5, Claude has to be configured to use the same client ID.

No secret or private key goes in the resource connection: Claude authenticates to Tracker's authorization server itself when it sends the ID-JAG. Okta only needs the client ID to put it in the ID-JAGs it issues.

The scopes field takes one of three forms: **Allow any scope**, **Allow specific scopes** (an allowlist), or **Disallow specific scopes** (a blocklist). An allowlist is the safer default, because a scope Tracker adds later isn't granted until someone decides it should be.

Together, Tracker's app and the resource connection are Okta's policy for this flow: Okta issues an ID-JAG only if the `audience` matches an app with XAA enabled, the agent has an authorized resource connection to it, the scopes are allowed, and the user is still assigned to Claude's SSO app. Every ID-JAG request goes to the org authorization server, `https://acme.okta.com/oauth2/v1/token`; a custom authorization server never issues one.

## Step 5: Trust Okta in Tracker, then turn on auto-connect in Claude

Tracker has to accept ID-JAGs signed by your Okta org. That's done in Tracker's own admin settings, following its setup guide (or through express admin setup, if Tracker supports it): turn on Enterprise-Managed Authorization for your workspace and register `https://acme.okta.com` as a trusted issuer. If Tracker doesn't support CIMD, also create an OAuth client for Claude in Tracker with the redirect URI `https://claude.ai/api/mcp/auth_callback`. Enter its client ID and secret when you add the connector below, and use that client ID in the resource connection. If Tracker gave you a tenant ID, it's the same value you entered as Audience/Tenant ID in step 3.

Then, in Claude:

1. Go to **Organization settings > Connectors** and add Tracker as a custom connector with its MCP server URL. For client registration, choose **CIMD** if supported by Tracker. Claude also offers a pre-registered client ID and secret, or DCR, but this tutorial uses CIMD.
2. Open the connector, and on its **Configuration** tab click **Set up** next to **Auto-connect**.
3. On the **Connect** step, choose **IdP-managed** as the identity source and confirm your Okta connection. With OIDC, there's nothing extra to enter. With SAML, the first time you do this, Claude's setup instructions show you a public key and ask for the agent's client ID. In Okta:
    - Open the agent's **Client registration** tab and configure **Public/private key**.
    - Click **Add public key** and paste Claude's public key. (Okta can also fetch keys from a JWKS URI instead.)
    - Copy the agent's **Client ID** into Claude, then **Activate** the registration and the agent itself (**Actions > Activate**).

    Claude signs its client assertions with the private key, which never leaves Claude, and Okta verifies them with the public key.
4. Click **Test connection**. Claude runs the whole flow and shows which step failed, what it sent and received, and the decoded claims of the ID-JAG.
5. On the **Roles** step, choose which Claude roles get the connector. To pilot with one team, pick only that team's custom role.
6. On the **Scopes** step, choose the scopes Claude will request. Keep them within what the resource connection allows.
7. Click **Save & turn on**.

Access is now decided in two places, and both have to say yes: Claude's role selection decides who sees the connector, and Okta's app assignment and resource connection decide who gets an ID-JAG for it.

## Step 6: Verify it in the System Log

Okta's System Log records each token request from Claude's agent, which makes it the best place to confirm the flow is doing what you expect. After a user signs in to Claude and uses the connector, you should see:

1. The sign-in to Claude's SSO app, SAML or OIDC.
2. With SAML only, a token grant to Claude's agent, exchanging the SAML assertion for a refresh token.
3. A token grant issuing an ID-JAG for Tracker's app, each time Claude needs a new access token from Tracker.

The last one repeats on Tracker's access token lifetime, typically hourly, for as long as the user keeps using the connector. If it stops appearing after you remove a user from the right group, the policy is doing its job: the next exchange fails, and the user's access ends when Tracker's current access token expires.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `invalid_client` at Okta | Claude's public key isn't registered on the agent (SAML), the AI Agent isn't active, Claude has the wrong client ID for the AI Agent in Okta, or the SSO app's client secret was rotated without updating Claude (OIDC) |
| Subject token rejected | The refresh token (SAML) or ID token (OIDC) expired, and the user needs to sign in again |
| Error about `requested_token_type` | The request went to a custom authorization server. ID-JAGs come only from the org authorization server |
| `invalid_target` | The `audience` doesn't match the app's Issuer URL, or the `resource` doesn't match the connection's resource identifier |
| `invalid_grant` at Tracker | Tracker doesn't trust `https://acme.okta.com` as an issuer, or the ID-JAG's `client_id` doesn't match the client Claude uses at Tracker |
| `access_denied` at Tracker | The ID-JAG was valid, but the user has no account or seat in that Tracker workspace |

## References

- Okta: [Configure an AI agent-to-app connection with Cross App Access](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/), [Request an ID-JAG with token exchange](https://developer.okta.com/docs/guides/xaa-request-token-ex/openidconnect/main/) (OIDC) and [for a SAML requesting app](https://developer.okta.com/docs/guides/xaa-request-token-ex/saml2/main/)
- Claude: [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins) and [Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders)
- [Part 1: Cross-App Access for MCP](/posts/cross-app-access-on-the-wire/)
