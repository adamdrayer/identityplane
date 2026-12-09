# One-time setup (about 15 minutes)

The site deploys from GitHub Actions to Cloudflare Pages. GitHub needs two values from Cloudflare: an API token
(secret) and your account ID (variable). Then you attach identityplane.dev to the Pages project.

Menu names are from Cloudflare's dashboard as of December 2026. If a label differs, the dashboard's search box finds
the page by name.

## 1. Create a Cloudflare API token for this repo

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com).
2. Top right, click the person icon, then **My Profile** > **API Tokens** (left side).
3. **Create Token**, then at the bottom **Custom token > Get started**.
4. Token name: `identityplane deploy`.
5. Permissions: one row, **Account** | **Cloudflare Pages** | **Edit**.
6. Account Resources: **Include** | your account.
7. **Continue to summary** > **Create Token**. Copy the token now; Cloudflare shows it once.

## 2. Find your account ID

Easiest: it's the same value as the `CLOUDFLARE_ACCOUNT_ID` variable in the labs repo
(github.com/adamdrayer/labs > Settings > Secrets and variables > Actions > **Variables** tab; variables are readable).
Or in Cloudflare: **Workers & Pages**, the **Account ID** is on the right-hand side, with a copy button.

## 3. Add both to this repo

1. Open github.com/adamdrayer/identityplane > **Settings** (top tab) > left side **Secrets and variables** > **Actions**.
2. **Secrets** tab > **New repository secret**. Name `CLOUDFLARE_API_TOKEN`, value = the token from step 1. **Add secret**.
3. **Variables** tab > **New repository variable**. Name `CLOUDFLARE_ACCOUNT_ID`, value = the ID from step 2.
   **Add variable**.

## 4. First deploy

1. Open the first pull request (Pull requests tab). If its **deploy** check ran before step 3, click the check,
   then **Re-run all jobs**. With the values in place it creates the Cloudflare Pages project `identityplane` and
   publishes a preview. The preview link is on the run's **Summary** page.
2. Read the preview. If it looks right, **Merge pull request** > **Confirm merge**.
3. The merge triggers another run (Actions tab) that publishes to production: `https://identityplane.pages.dev`.

## 5. Attach identityplane.dev

Because the domain is registered with Cloudflare, its DNS is already on your account and this is all clicks.

1. Cloudflare dashboard > **Workers & Pages** > **identityplane** > **Custom domains** tab.
2. **Set up a custom domain** > enter `identityplane.dev` > **Continue** > **Activate domain**. Cloudflare adds the
   DNS record itself.
3. Optional: repeat with `www.identityplane.dev` so the www address works too.
4. Status goes from *Initializing* to *Active*, usually within a few minutes (certificate issuance). `.dev` is
   HTTPS-only by design, so the site won't load until the certificate is ready.

## After setup

Every post arrives as a pull request with a preview link. Merging publishes it. Nothing else to do.
