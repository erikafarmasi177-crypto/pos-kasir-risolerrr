# POS Toko Mbaer - Risolerrr

POS Kasir is a static web app hosted on GitHub Pages. Supabase Auth handles accounts; a protected Supabase table stores shared products, stock, sales, and store settings. The Edge Function privately maps cashier usernames to Auth emails. Never put a Supabase `service_role` key in this static site.

## Existing Supabase project setup

1. In **SQL Editor**, run the updated `supabase-settings-migration.sql`. It adds synchronized store settings and private username mapping, secures direct history writes, assigns IDs to existing transactions, and installs the atomic sale/return RPC. Existing transactions are retained; older records do not have item details and cannot be returned.
2. Deploy `supabase/functions/pos-auth/index.ts` as the Edge Function named `pos-auth`.
   - Using Supabase CLI: deploy with JWT verification disabled because login and recovery are unauthenticated actions. The function itself verifies the access token for account changes. `supabase/config.toml` contains this setting.
   - If using the Dashboard editor, create `pos-auth`, paste the function source, and turn off **Verify JWT**.
3. In **Edge Functions → Secrets**, set `SUPABASE_PUBLISHABLE_KEY` to the project's publishable/anon key and `POS_OWNER_EMAIL` to `erikasafitri177@gmail.com`. Supabase provides `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions automatically. Never share or place the service-role key in this repository or the website.
4. In **Authentication → URL Configuration**, add this redirect URL:
   `https://erikafarmasi177-crypto.github.io/pos-kasir-risolerrr/`
5. Configure a custom SMTP provider in **Authentication → SMTP Settings** if Supabase's built-in mailer will not deliver to the recovery Gmail. Test a reset link before relying on it.
6. Sign in to the POS with the current `Tokombaer77` username. In **Pengaturan → Akun**, set the username and the real email address that should receive recovery links. The authenticated Edge Function changes the Auth email and privately stores the username mapping.

After linking the real email, the cashier continues to log in with the username. Password recovery sends a link to the linked email. Username mappings are available only to the Edge Function using its service-role credentials.

Sales and refunds require the updated migration and Edge Function. The cashier name is prefilled from the logged-in username and can be edited for each transaction; buyer name is optional. Full or partial refunds are logged, returned quantities are restocked, and net omzet is reduced by the refund value; the actual money is returned manually outside the POS. The history screen can export an Excel-compatible CSV or open a print view that can be saved as PDF.

## Deploying the static site

Push changes to `main`; `.github/workflows/pages.yml` publishes the site with GitHub Pages. The Supabase Edge Function must be deployed separately. Run the app over HTTPS for production.
