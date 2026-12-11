---
title: "Cross-App Access, part 2: configuring Okta and Claude end to end"
description: "Every object you create in Okta and Claude to make Enterprise-Managed Authorization work, which field ends up in which token claim, and how Okta decides whether to issue an ID-JAG."
date: 2026-12-17
tags: [oauth, xaa, mcp, okta, ai-agents]
draft: true
---

## Where part 1 left off

[Part 1](/posts/cross-app-access-on-the-wire/) followed Enterprise-Managed Authorization (EMA) on the wire: Claude signs in with SAML, trades the assertion for an Okta refresh token, exchanges that for an ID-JAG, and redeems the ID-JAG at the MCP server's own authorization server for an access token. This post builds the same setup from the admin's side, in the order you'd actually do it, and ties every field you fill in back to the request or token claim it ends up in.

We'll keep part 1's example: a task tracker whose MCP server is `https://mcp.tracker.example/mcp`, protected by its own authorization server, `https://auth.tracker.example`. The Okta org is `https://acme.okta.com`.

## Before you start

You'll need:

- **Claude on a Team or Enterprise plan**, and an Owner or Primary Owner to set up auto-connect.
- **An Okta org with super admin access.**
- **An MCP server that supports Enterprise-Managed Authorization.** Its vendor's setup guide should tell you three things you'll need below: its authorization server's issuer URL, the scopes it offers, and the client ID it knows Claude by.

Two limits are worth knowing up front.

**This is for MCP servers outside Okta.** Everything here assumes the MCP server has its own authorization server, like Tracker's. An MCP server protected by an Okta custom authorization server is a different setup, where Okta issues the access token itself.

**Usage is metered.** Okta's documentation limits Cross App Access as part of SSO to 250 ID-JAGs per user, per resource app, per month, and each XAA user must be a licensed SSO user. If you expect more than that, it's a conversation with your Okta account team.

The objects we'll create, and how they relate:

| Where | Object | Purpose |
|---|---|---|
| Okta | Claude's SAML app | SSO into Claude. Produces the SAML assertion in step 1 of part 1 |
| Okta | Claude's AI agent identity | Claude as an OAuth client. Linked to the SAML app, holds Claude's public key |
| Okta | Tracker's app | Tells Okta that Tracker exists and how to address ID-JAGs to it |
| Okta | Resource connection | The policy: may this agent get ID-JAGs for Tracker, and with which scopes |
| Tracker | Trusted issuer | Tells Tracker to accept ID-JAGs signed by `https://acme.okta.com` |
| Claude | Auto-connect for the connector | Turns the flow on, for chosen roles and scopes |

## Step 1: Claude's SAML app

If your users already sign in to Claude through Okta, this exists and you can skip ahead. If not, there are two ways to create it:

- **Follow Claude's SSO setup.** In Claude's admin settings, the SSO setup walks you through creating a custom SAML app in Okta and connecting it to Claude.
- **Use the Claude app from the Okta Integration Network (OIN).** Okta's catalog has a prebuilt Claude integration you can add instead of building a custom app.

Assign the users and groups who should be able to sign in to Claude. Who can use Claude at all is decided here; which MCP servers they can reach through it is decided later, by the resource connection.

## Step 2: Register Claude as an AI agent

Plain SSO stops at the SAML assertion. To exchange that assertion for anything, Claude needs an OAuth client identity in Okta, and that's what the AI agent identity is.

1. Go to **Directory > AI Agents** and click **Register AI agent**. (You can also start from the Claude app itself: open it, go to its **Machine Assignments** tab, choose the **Resources** tile, and click **Register AI agent**.)
2. Under **Profile**, give it a name and description, such as "Claude".
3. Under **User access and authentication**, choose **Select an existing app** and pick Claude's SAML app from step 1.

Linking the two is what lets the agent and the SAML app share one client ID. That shared client ID is the value Okta expects to see in two places: as the SAML assertion's `Audience`, and as `iss` and `sub` in Claude's client assertion.

The agent shows up with a `STAGED` status until you activate it in the next step.

## Step 3: Give the agent Claude's public key

Claude authenticates to Okta's token endpoint with `private_key_jwt`: it signs a short client assertion with its private key, and Okta verifies it with the matching public key. Okta only ever holds the public half.

1. In Claude, start the auto-connect setup for the connector (step 6 below covers where). For an IdP-managed setup, Claude shows you the public key to register in Okta.
2. In Okta, open the agent's **Client registration** tab and configure **Public/private key**.
3. Click **Add public key** and paste Claude's public key. (Okta can also fetch keys from a JWKS URI instead.)
4. Copy the agent's **Client ID**, then **Activate** the registration.
5. Activate the agent itself: **Actions > Activate**.

Only one client registration method can be active at a time. If you later rotate Claude's key, add the new public key before the old one is retired, or Claude's requests will fail with `invalid_client` because the `kid` in its client assertion no longer matches a key Okta has on file.

## Step 4: Register Tracker and enable Cross App Access

Okta won't issue an ID-JAG for an audience it doesn't know. Tracker has to exist in Okta as an app, with Cross App Access enabled.

If Tracker is in the OIN with the **Cross App Access** functionality indicator, add it from the catalog: the vendor has already filled in the issuer and scopes. Otherwise, create a custom OIDC or SAML app to represent it. If your users also sign in to Tracker through Okta, use that same app.

Then enable XAA:

1. Open Tracker's app and go to its **Machine Access** tab (formerly **Resource Server**).
2. Click **Edit** next to **Cross App Access (XAA)** and select **Enable**.
3. Fill in the fields below and click **Save**.

| Field | Example | Where it ends up |
|---|---|---|
| Issuer URL | `https://auth.tracker.example` | The ID-JAG's `aud`. Must match the `audience` Claude sends in the token exchange, which Claude takes from Tracker's authorization server metadata |
| Scopes | `tasks.read`, `tasks.write` | The scopes any caller may request for Tracker. The ID-JAG's `scope` is always a subset |
| Audience/Tenant ID (optional) | `acme-prod` | The ID-JAG's `aud_tenant`. Only needed when Tracker's authorization server uses it to tell customer workspaces apart |

The Issuer URL has to match exactly, trailing slash included. If it's off by a character, the token exchange fails with `invalid_target` and nothing in Claude's error will tell you why.

## Step 5: The resource connection

Everything so far describes the parties. The resource connection is the authorization decision: it says that this agent may get ID-JAGs for this app, and with which scopes.

1. Go to **Directory > AI Agents**, open Claude's agent, and select the **Resource connections** tab.
2. Click **Add resource connection** and choose Tracker's app under **Application instance**. Only apps with XAA enabled appear here.
3. Fill in the fields below and click **Add**.

| Field | Example | Where it ends up |
|---|---|---|
| Claude client ID registered in Tracker | `https://claude.ai/oauth/mcp-oauth-client-metadata/confidential_client` | The ID-JAG's `client_id`. Tracker checks it against the client that presents the ID-JAG |
| Resource identifier | `https://mcp.tracker.example/mcp` | The ID-JAG's `resource`. Must match the `resource` Claude requests, exactly |
| Scopes | Allow specific scopes: `tasks.read` | Narrows what this agent may get, within the app's scope list |

The first field is the one that trips people up. It is *not* the agent's Okta client ID. It's the client ID that Tracker's authorization server knows Claude by, and Okta needs it because it writes that value into every ID-JAG it issues for Tracker. Tracker's setup guide should name it. For a server that registers Claude through a Client ID Metadata Document, it's a URL, and which URL depends on whether Claude authenticates to Tracker as a public client or with `private_key_jwt`.

The scopes field takes one of three forms: **Allow any scope**, **Allow specific scopes** (an allowlist), or **Disallow specific scopes** (a blocklist). An allowlist is the safer default, because a scope Tracker adds later isn't granted until someone decides it should be.

### How Okta decides

When Claude's token exchange arrives (step 3 in part 1), Okta works through roughly these checks. The first one that fails decides the error Claude gets back:

1. **Is the client who it says it is?** The client assertion must be signed with a key registered on the agent, for an active registration. Otherwise: `invalid_client`.
2. **Is the subject token good?** The refresh token must be Okta's own, issued to this client, unexpired and unrevoked. When Claude first trades the SAML assertion for that refresh token, the assertion's `Audience` must match the agent's client ID. Otherwise the subject token is rejected.
3. **Is the audience a known app?** The `audience` must match the Issuer URL of an app with XAA enabled, and the request must go to the org authorization server, `https://acme.okta.com/oauth2/v1/token`. A custom authorization server never issues ID-JAGs. Otherwise: `invalid_target`, or an error about `requested_token_type`.
4. **Does this agent have a resource connection to it?** No connection, no ID-JAG.
5. **Does the resource match?** The `resource` must match the connection's resource identifier exactly. Otherwise: `invalid_target`.
6. **Are the scopes allowed?** Requested scopes must be in the app's scope list and allowed by the connection's scope rule. Okta can grant a subset, and refuses outright if nothing is left (`unauthorized_client` in Okta's guide).
7. **Is the user allowed?** The user behind the refresh token must still be active and assigned to Claude's app.

If it all passes, Okta signs the ID-JAG with the org authorization server's keys and returns it with a five-minute lifetime.

## Step 6: Trust Okta in Tracker, then turn on auto-connect in Claude

Tracker has to accept ID-JAGs signed by your Okta org. That's done in Tracker's own admin settings, following its setup guide: turn on Enterprise-Managed Authorization for your workspace and register `https://acme.okta.com` as a trusted issuer. If Tracker gave you a tenant ID, it's the same value you entered as Audience/Tenant ID in step 4.

Then, in Claude:

1. Go to **Organization settings > Connectors**, open the connector, and on its **Configuration** tab click **Set up** next to **Auto-connect**.
2. On the **Connect** step, choose **IdP-managed** as the identity source and confirm your Okta connection. This is where Claude gives you the public key for step 3.
3. Click **Test connection**. Claude runs the whole flow and shows which step failed, what it sent and received, and the decoded claims of the ID-JAG.
4. On the **Roles** step, choose which Claude roles get the connector. To pilot with one team, pick only that team's custom role.
5. On the **Scopes** step, choose the scopes Claude will request. Keep them within what the resource connection allows, or the token exchange will come back with less than you asked for, or nothing.
6. Click **Save & turn on**.

Access is now decided in two places, and both have to say yes: Claude's role selection decides who sees the connector, and Okta's app assignment and resource connection decide who gets an ID-JAG for it.

## Step 7: Verify it in the System Log

Okta's System Log records each token request from Claude's agent, which makes it the best place to confirm the flow is doing what you expect. After a user signs in to Claude and uses the connector, you should see:

1. The SAML sign-in to Claude's app.
2. A token grant to Claude's agent, exchanging the SAML assertion for a refresh token.
3. A token grant issuing an ID-JAG for Tracker's app, each time Claude needs a new access token from Tracker.

The third one repeats on Tracker's access token lifetime, typically hourly, for as long as the user keeps using the connector. If it stops appearing after you remove a user from the right group, the policy is doing its job: the next exchange fails, and the user's access ends when Tracker's current access token expires.

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `invalid_client` at Okta | Claude's public key isn't registered on the agent, the registration isn't active, or the key was rotated |
| Subject token rejected | The SAML assertion's `Audience` doesn't map to the agent's client ID, or the refresh token expired and the user needs to sign in again |
| Error about `requested_token_type` | The request went to a custom authorization server. ID-JAGs come only from the org authorization server |
| `invalid_target` | The `audience` doesn't match the app's Issuer URL, or the `resource` doesn't match the connection's resource identifier |
| `unauthorized_client` | None of the requested scopes is allowed by the resource connection |
| `invalid_grant` at Tracker | Tracker doesn't trust `https://acme.okta.com` as an issuer, or the ID-JAG's `client_id` doesn't match the client Claude used at Tracker |
| `access_denied` at Tracker | The ID-JAG was valid, but the user has no account or seat in that Tracker workspace |

## References

- Okta: [Configure an AI agent-to-app connection with Cross App Access](https://developer.okta.com/docs/guides/xaa-agent-to-app/main/), [Request an ID-JAG for a SAML requesting app](https://developer.okta.com/docs/guides/xaa-request-token-ex/saml2/main/), [Validate an ID-JAG](https://developer.okta.com/docs/guides/xaa-validate-id-jag/main/)
- Claude: [Authorize MCP connectors for your entire organization](https://support.claude.com/en/articles/15537633-authorize-mcp-connectors-for-your-entire-organization) (admins) and [Enterprise Managed Auth for connectors](https://claude.com/docs/connectors/building/enterprise-managed-auth) (connector builders)
- [Part 1: Cross-App Access on the wire](/posts/cross-app-access-on-the-wire/)
