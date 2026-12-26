# POS Toko Mbaer - Risolerrr

The POS uses Supabase Auth for login and a row-protected Supabase table for shared inventory and sales history. Never put a Supabase `service_role` key in this browser app.

## Supabase setup

1. Create a Supabase project.
2. In **SQL Editor**, run `supabase-setup.sql`.
3. In **Authentication → Providers → Email**, turn off email confirmations. The cashier username account does not have a mailbox.
4. In **Authentication → Users**, create the POS users with the email addresses and passwords you chose. The cashier username `Tokombaer77` maps to `tokombaer77@users.risolerrr.id` (an internal sign-in alias, not a real mailbox).
5. Copy the project URL and the publishable/anon key from **Project Settings → API** into `supabase-config.js`.
6. Host the entire folder as a static site over HTTPS. Open it from each device and sign in.

The username alias is only a sign-in name; Supabase stores and verifies the passwords. The SQL enables row-level security so anonymous visitors cannot read or change POS data. Every authenticated POS account can access the same store state.

## Local preview

Serve this folder over HTTP (for example, `python3 -m http.server 4173`) and open `http://localhost:4173`. Supabase credentials are required for login.
