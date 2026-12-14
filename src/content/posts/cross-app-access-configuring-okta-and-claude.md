---
title: "Cross-App Access for MCP, part 2: configuring Okta and Claude end to end"
description: "Every object you create in Okta and Claude to make Enterprise-Managed Authorization work, for SAML or OIDC sign-in, and which field ends up in which request or token claim."
date: 2026-12-17
tags: [oauth, xaa, mcp, okta, ai-agents]
draft: true
---

## Where part 1 left off

[Part 1](/posts/cross-app-access-on-the-wire/) followed Enterprise-Managed Authorization (EMA) on the wire: the user signs in to Claude with SAML or OIDC, Claude exchanges the ID token (OIDC) or a refresh token traded for the SAML assertion (SAML) for an ID-JAG, and redeems the ID-JAG at the MCP server's own authorization server for an access token. This post builds the same setup from the admin's side, in the order you'd actually do it, and ties every field you fill in back to the request or token claim it ends up in.

We'll keep part 1's example: a task tracker whose MCP server is `https://mcp.tracker.example/mcp`, protected by its own authorization server, `https://auth.tracker.example`. The Okta org is `https://acme.okta.com`.

## Before you start

You'll need:

- **Claude on a Team or Enterprise plan**, and an Owner or Primary Owner to set up auto-connect.
- **An Okta org with super admin access.**
- **An MCP server that supports Enterprise-Managed Authorization.** Its vendor's setup guide should tell you three things you'll need below: its authorization server's issuer URL, the scopes it offers, and the client ID it knows Claude by.

Two limits are worth knowing up front.

**This is for MCP servers outside Okta.** Everything here assumes the MCP server has its own authorization server, like Tracker's. An MCP server protected by an Okta custom authorization server in the same tenant is a different setup, and it's out of scope. So is express admin setup, where Claude registers the trusted issuer with the app for you; see [Claude's documentation](https://claude.com/docs/connectors/building/enterprise-managed-auth#support-express-admin-setup) for that.

**Usage is metered.** Okta includes this pattern with standard SSO licensing as [Agent SSO](https://www.okta.com/resources/datasheets/agent-sso/), up to 250 ID-JAGs per user, per app, per month. [Okta for AI Agents](https://www.okta.com/products/govern-ai-agent-identity/) removes this limit and adds many more features.

The objects we'll create, and how they relate:

| Where | Object | Purpose |
|---|---|---|
| Okta | Claude's SSO app (SAML or OIDC) | SSO into Claude. Produces the SAML assertion or ID token in step 1 of part 1 |
| Okta | Claude's AI agent | Claude as an OAuth client. Linked to the SSO app. Authenticates with the OIDC app's client secret, or with SAML, its own client ID and Claude's public key |
| Okta | Tracker's app | Tells Okta that Tracker exists and how to address ID-JAGs to it |
| Okta | Resource connection | The policy: may this agent get ID-JAGs for Tracker, and with which scopes |
| Tracker | Trusted issuer | Tells Tracker to accept ID-JAGs signed by `https://acme.okta.com` |
| Claude | Auto-connect for the connector | Turns the flow on, for chosen roles and scopes |

## Step 1: Claude's SSO app

If your users already sign in to Claude through Okta, this exists and you can skip ahead. Claude supports Okta SSO with either SAML or OIDC, and the choice shapes steps 2 and 3. If you're setting it up now, there are two ways:

- **Follow Claude's SSO setup.** In Claude's admin settings, the SSO setup walks you through creating a custom SAML or OIDC app in Okta and connecting it to Claude. For SAML, Claude provides the SP Entity ID, which becomes the `Audience` of every SAML assertion. For OIDC, Okta generates a client ID and client secret that you enter in Claude.
- **Use the Claude app from the Okta Integration Network (OIN).** Okta's catalog has a prebuilt Claude integration you can add instead of building a custom app.

Assign the app to any users and groups who should be able to sign in to Claude via SSO. This is the same for any SSO-capable app using Okta. Which MCP servers the users can reach through Claude is controlled separately, by the resource connection in step 5.

## Step 2: Register Claude as an AI agent

SSO alone isn't enough to get an ID-JAG. Okta issues one only when there's a delegation relationship between the Okta client and the resource, and that relationship, the "resource connection" in step 5, uses the AI agent identity as its principal, not the SSO app. So Claude needs to be registered as an AI agent, linked to its SSO app.

1. Go to **Directory > AI Agents** and click **Register AI agent**. (You can also start from the Claude app itself: open it, go to its **Machine Assignments** tab, choose the **Resources** tile, and click **Register AI agent**.)
2. Under **Profile**, give it a name and description, such as "Claude".
3. Under **User access and authentication**, choose **Select an existing app** and pick Claude's SSO app from step 1.

What the link means depends on the SSO protocol:

- **OIDC:** the agent shares the client ID with the SSO app and authenticates with the same client secret set up for OIDC SSO. Claude already has both, so there's nothing new to give it. Skip step 3.
- **SAML:** a SAML app has no OAuth client ID, so the agent gets a client ID of its own, and it authenticates with a key pair instead of a secret. Step 3 sets that up.

The agent shows up with a `STAGED` status until you activate it.

## Step 3 (SAML only): Give the agent Claude's public key

With SAML, Claude authenticates to Okta's token endpoint with `private_key_jwt`: it signs a short client assertion with its private key, and Okta verifies it with the matching public key. Okta only ever holds the public half, and the agent's client ID becomes `iss` and `sub` in that client assertion.

1. In Claude, start the auto-connect setup for the first connector (step 6 below covers where). For an IdP-managed setup with SAML, Claude shows you the public key to register in Okta and asks for the agent's client ID.
2. In Okta, open the agent's **Client registration** tab and configure **Public/private key**.
3. Click **Add public key** and paste Claude's public key. (Okta can also fetch keys from a JWKS URI instead.)
4. Copy the agent's **Client ID** into Claude's setup, then **Activate** the registration.
5. Activate the agent itself: **Actions > Activate**.

With OIDC, activate the agent (**Actions > Activate**) and move on.

## Step 4: Register Tracker and enable Cross App Access

Okta won't issue an ID-JAG for an audience it doesn't know. Tracker has to exist in Okta as an app, with Cross App Access enabled.

If Tracker is in the OIN with the **Cross App Access** functionality indicator, add it from the catalog: the vendor has already filled in the issuer and scopes. Otherwise, create a custom OIDC or SAML app to represent it. If your users also sign in to Tracker through Okta, use that same app.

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

## Step 5: The resource connection

Everything so far describes the parties. The resource connection is the authorization decision: it says that this agent may get ID-JAGs for this app, and with which scopes.

1. Go to **Directory > AI Agents**, open Claude's agent, and select the **Resource connections** tab.
2. Click **Add resource connection** and choose Tracker's app under **Application instance**. Only apps with XAA enabled appear here.
3. Fill in the fields below and click **Add**.

| Field | Example | Where it ends up |
|---|---|---|
| Claude client ID registered in Tracker | `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client` | The ID-JAG's `client_id` |
| Resource identifier | `https://mcp.tracker.example/mcp` | The ID-JAG's `resource` |
| Scopes | Allow specific scopes: `tasks.read` | Narrows what this agent may get, within the app's scope list |

The first field is the one that trips people up. It is *not* the agent's Okta client ID. It's the client ID that Tracker's authorization server knows Claude by, and Okta needs it because it writes that value into every ID-JAG it issues for Tracker. Tracker's setup guide should name it. For a server that registers Claude through a Client ID Metadata Document, it's a URL, and which URL depends on whether Claude authenticates to Tracker as a public client or with `private_key_jwt`.

The scopes field takes one of three forms: **Allow any scope**, **Allow specific scopes** (an allowlist), or **Disallow specific scopes** (a blocklist). An allowlist is the safer default, because a scope Tracker adds later isn't granted until someone decides it should be.

Together, Tracker's app and the resource connection are Okta's policy for this flow: Okta issues an ID-JAG only if the `audience` matches an app with XAA enabled, the agent has an authorized resource connection to it, the scopes are allowed, and the user is still assigned to Claude's SSO app. Every ID-JAG request goes to the org authorization server, `https://acme.okta.com/oauth2/v1/token`; a custom authorization server never issues one.

## Step 6: Trust Okta in Tracker, then turn on auto-connect in Claude

Tracker has to accept ID-JAGs signed by your Okta org. That's done in Tracker's own admin settings, following its setup guide (or through express admin setup, if Tracker supports it): turn on Enterprise-Managed Authorization for your workspace and register `https://acme.okta.com` as a trusted issuer. If Tracker gave you a tenant ID, it's the same value you entered as Audience/Tenant ID in step 4.

Then, in Claude:

1. Go to **Organization settings > Connectors**, open the connector, and on its **Configuration** tab click **Set up** next to **Auto-connect**.
2. On the **Connect** step, choose **IdP-managed** as the identity source and confirm your Okta connection. With SAML, the first time you do this, Claude gives you the public key for step 3 and asks for the agent's client ID. With OIDC, there's nothing extra to enter.
3. Click **Test connection**. Claude runs the whole flow and shows which step failed, what it sent and received, and the decoded claims of the ID-JAG.
4. On the **Roles** step, choose which Claude roles get the connector. To pilot with one team, pick only that team's custom role.
5. On the **Scopes** step, choose the scopes Claude will request. Keep them within what the resource connection allows.
6. Click **Save & turn on**.

Access is now decided in two places, and both have to say yes: Claude's role selection decides who sees the connector, and Okta's app assignment and resource connection decide who gets an ID-JAG for it.

## Step 7: Verify it in the System Log

Okta's System Log records each token request from Claude's agent, which makes it the best place to confirm the flow is doing what you expect. After a user signs in to Claude and uses the connector, you should see:

1. The sign-in to Claude's SSO app, SAML or OIDC.
2. With SAML only, a token grant to Claude's agent, exchanging the SAML assertion for a refresh token.
3. A token grant issuing an ID-JAG for Tracker's app, each time Claude needs a new access token from Tracker.

The last one repeats on Tracker's access token lifetime, typically hourly, for as long as the user keeps using the connector. If it stops appearing after you remove a user from the right group, the policy is doing its job: the next exchange fails, and the user's access ends when Tracker's current access token expires.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `invalid_client` at Okta | With SAML, Claude's public key isn't registered on the agent, the registration isn't active, or Claude has the wrong agent client ID. With OIDC, the SSO app's client secret was rotated without updating Claude |
| Subject token rejected | The refresh token (SAML) or ID token (OIDC) expired, and the user needs to sign in again |
| Error about `requested_token_type` | The request went to a custom authorization server. ID-JAGs come only from the org authorization server |
| `invalid_target` | The `audience` doesn't match the app's Issuer URL, or the `resource` doesn't match the connection's resource identifier |
| `invalid_grant` at Tracker | Tracker doesn't trust `https://acme.okta.com` as an issuer, or the ID-JAG's `client_id` doesn't match the client Claude used at Tracker |
| `access_denied` at Tracker | The ID-JAG was valid, but the user has no account or seat in that Tracker workspace |

## References

- Okta: [Configure an AI agent-to-app connection with Cross App Access](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/), [Request an ID-JAG with token exchange](https://developer.okta.com/docs/guides/xaa-request-token-ex/openidconnect/main/) (OIDC) and [for a SAML requesting app](https://developer.okta.com/docs/guides/xaa-request-token-ex/saml2/main/)
- Claude: [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins) and [Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders)
- [Part 1: Cross-App Access for MCP](/posts/cross-app-access-on-the-wire/)
