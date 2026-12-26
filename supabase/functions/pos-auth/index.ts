import { createClient } from "npm:@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
const publishableKey = Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ??
  Deno.env.get("SUPABASE_ANON_KEY") ?? "";
const ownerEmail = (Deno.env.get("POS_OWNER_EMAIL") ?? "").trim().toLowerCase();
const siteUrl = Deno.env.get("POS_SITE_URL") ?? "https://erikafarmasi177-crypto.github.io/pos-kasir-risolerrr/";
const allowedOrigins = new Set([
  "https://erikafarmasi177-crypto.github.io",
  "http://localhost:4173",
  "http://127.0.0.1:4173"
]);

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});

function jsonResponse(body: unknown, status: number, origin: string | null) {
  const allowedOrigin = origin && allowedOrigins.has(origin)
    ? origin
    : "https://erikafarmasi177-crypto.github.io";
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": allowedOrigin,
      "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Vary": "Origin"
    }
  });
}

function normalizedUsername(value: unknown): string {
  const username = String(value ?? "").trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,32}$/.test(username)) {
    throw new Error("Username harus 3–32 karakter: huruf, angka, titik, garis bawah, atau tanda hubung.");
  }
  return username;
}

async function findAccount(username: string) {
  const { data: mapping, error: mappingError } = await admin
    .from("pos_usernames")
    .select("user_id")
    .eq("username", username)
    .maybeSingle();
  if (mappingError) throw mappingError;
  if (mapping?.user_id) {
    const { data, error } = await admin.auth.admin.getUserById(mapping.user_id);
    if (error) throw error;
    return data.user;
  }

  const legacyEmail = `${username}@users.risolerrr.id`;
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const user = data.users.find(candidate =>
      candidate.email?.toLowerCase() === legacyEmail ||
      candidate.user_metadata?.pos_username?.toLowerCase() === username
    );
    if (user) return user;
    if (data.users.length < 1000) break;
  }
  return null;
}

async function saveUsername(username: string, userId: string) {
  const { error } = await admin.from("pos_usernames").upsert(
    { username, user_id: userId },
    { onConflict: "user_id" }
  );
  if (error) throw error;
}

async function sendRecovery(email: string) {
  const redirectUrl = new URL(siteUrl);
  if (redirectUrl.origin !== "https://erikafarmasi177-crypto.github.io" ||
      redirectUrl.pathname !== "/pos-kasir-risolerrr/") {
    throw new Error("URL tujuan pemulihan tidak diizinkan.");
  }
  const response = await fetch(
    `${supabaseUrl}/auth/v1/recover?redirect_to=${encodeURIComponent(redirectUrl.toString())}`,
    {
      method: "POST",
      headers: {
        apikey: publishableKey,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ email })
    }
  );
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.msg || body.message || "Gagal mengirim tautan pemulihan.");
  }
}

async function authenticatedUser(request: Request) {
  const token = (request.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  return data.user;
}

Deno.serve(async request => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return jsonResponse({}, 200, origin);
  if (request.method !== "POST") return jsonResponse({ error: "Metode tidak didukung." }, 405, origin);
  if (!supabaseUrl || !serviceRoleKey || !publishableKey) {
    return jsonResponse({ error: "Konfigurasi fungsi POS belum lengkap." }, 500, origin);
  }
  if (origin && !allowedOrigins.has(origin)) {
    return jsonResponse({ error: "Origin tidak diizinkan." }, 403, origin);
  }

  try {
    const body = await request.json();
    if (body.action === "sign_in") {
      const username = normalizedUsername(body.username);
      const password = String(body.password ?? "");
      const account = await findAccount(username);
      if (!account?.email || !password) {
        return jsonResponse({ error: "Invalid login credentials." }, 400, origin);
      }
      const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: {
          apikey: publishableKey,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ email: account.email, password })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        return jsonResponse({
          error: result.msg || result.message || "Invalid login credentials."
        }, response.status, origin);
      }
      await saveUsername(username, result.user.id);
      return jsonResponse(result, 200, origin);
    }

    if (body.action === "recover") {
      const username = normalizedUsername(body.username);
      const account = await findAccount(username);
      if (account?.email && !account.email.endsWith("@users.risolerrr.id")) {
        await sendRecovery(account.email);
      }
      return jsonResponse({
        message: "Jika akun dan email pemulihan terdaftar, tautan reset akan dikirim."
      }, 200, origin);
    }

    if (["sale", "refund", "owner_delete_transaction", "owner_reset_history"].includes(body.action)) {
      const user = await authenticatedUser(request);
      if (!user) return jsonResponse({ error: "Sesi login tidak valid; silakan masuk kembali." }, 401, origin);
      const ownerAction = body.action.startsWith("owner_");
      if (ownerAction && !ownerEmail) {
        return jsonResponse({ error: "Email owner belum dikonfigurasi pada fungsi POS." }, 500, origin);
      }
      if (ownerAction && user.email?.toLowerCase() !== ownerEmail) {
        return jsonResponse({ error: "Aksi ini hanya tersedia untuk akun owner." }, 403, origin);
      }
      let cashierName = "";
      if (body.action === "sale" || body.action === "refund") {
        const { data: usernameRow, error: usernameError } = await admin
          .from("pos_usernames")
          .select("username")
          .eq("user_id", user.id)
          .maybeSingle();
        if (usernameError) throw usernameError;
        const defaultCashierName = usernameRow?.username ||
          user.user_metadata?.pos_username ||
          user.email?.split("@")[0] ||
          "Kasir";
        cashierName = body.action === "sale"
          ? String(body.cashierName ?? "").trim().slice(0, 80) || defaultCashierName
          : defaultCashierName;
      }
      const actionPayload = body.action === "sale"
        ? {
          items: body.items,
          metode: body.metode,
          bayar: body.bayar,
          cashierName,
          buyerName: String(body.buyerName ?? "").trim().slice(0, 120)
        }
        : body.action === "refund"
          ? { transactionId: body.transactionId, items: body.items, reason: body.reason, cashierName }
          : body.action === "owner_delete_transaction"
            ? { transactionId: body.transactionId }
            : {};
      const { data, error } = await admin.rpc("pos_apply", {
        p_action: body.action,
        p_payload: actionPayload,
        p_actor: user.id
      });
      if (error) throw error;
      return jsonResponse(data, 200, origin);
    }

    if (body.action === "update_account") {
      const authenticated = await authenticatedUser(request);
      if (!authenticated) return jsonResponse({ error: "Sesi tidak valid; silakan login ulang." }, 401, origin);

      const username = normalizedUsername(body.username);
      const email = String(body.email ?? "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.endsWith("@users.risolerrr.id")) {
        return jsonResponse({ error: "Masukkan email pemulihan yang benar-benar bisa menerima email." }, 400, origin);
      }
      if (ownerEmail && authenticated.email?.toLowerCase() === ownerEmail && email !== ownerEmail) {
        return jsonResponse({ error: "Email utama akun owner tidak dapat diubah dari POS." }, 403, origin);
      }
      const { data: existing, error: existingError } = await admin
        .from("pos_usernames")
        .select("user_id")
        .eq("username", username)
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing?.user_id && existing.user_id !== authenticated.id) {
        return jsonResponse({ error: "Username sudah digunakan akun lain." }, 409, origin);
      }

      const { data: updated, error: updateError } = await admin.auth.admin.updateUserById(
        authenticated.id,
        {
          email,
          email_confirm: true,
          user_metadata: {
            ...authenticated.user_metadata,
            pos_username: String(body.username).trim()
          }
        }
      );
      if (updateError) throw updateError;
      await saveUsername(username, authenticated.id);
      return jsonResponse({ user: updated.user }, 200, origin);
    }

    return jsonResponse({ error: "Aksi tidak dikenal." }, 400, origin);
  } catch (error) {
    return jsonResponse({ error: error instanceof Error ? error.message : "Permintaan gagal." }, 400, origin);
  }
});
