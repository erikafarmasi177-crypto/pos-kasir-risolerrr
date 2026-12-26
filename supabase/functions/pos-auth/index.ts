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

async function loadPosState() {
  const { data, error } = await admin
    .from("pos_state")
    .select("products, history, updated_at")
    .eq("id", 1)
    .single();
  if (error) throw error;
  return {
    products: Array.isArray(data?.products) ? data.products : [],
    history: Array.isArray(data?.history) ? data.history : [],
    updated_at: data?.updated_at ?? null
  };
}

async function savePosState(products: unknown[], history: unknown[], expectedUpdatedAt: string | null) {
  let attempt = 0;
  while (attempt < 3) {
    attempt++;
    const updatedAt = new Date().toISOString();
    let query = admin
      .from("pos_state")
      .update({
        products,
        history,
        updated_at: updatedAt
      })
      .eq("id", 1);
    if (expectedUpdatedAt) query = query.eq("updated_at", expectedUpdatedAt);
    const { data, error } = await query.select("products, history, updated_at").single();
    if (!error) return data;
    if (attempt >= 3) throw error;
  }
  throw new Error("Gagal menyimpan transaksi.");
}

function rupiahTime(value = new Date()) {
  const parts = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false
  }).formatToParts(value);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? "";
  return `${get("day")}/${get("month")}/${get("year")} ${get("hour")}:${get("minute")}:${get("second")}`;
}

async function processPosAction(action: string, payload: Record<string, unknown>, actorName: string, actorId: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const state = await loadPosState();
    let products = state.products.map((product: any) => ({ ...product }));
    let history = state.history.map((transaction: any) => ({
      ...transaction,
      items: Array.isArray(transaction.items) ? transaction.items : [],
      refunds: Array.isArray(transaction.refunds) ? transaction.refunds : [],
      refundAmount: Number(transaction.refundAmount || 0)
    }));

    if (action === "owner_reset_history") {
      const saved = await savePosState(products, [], state.updated_at);
      return { ...saved, transaction: null };
    }

    if (action === "owner_delete_transaction") {
      const transactionId = String(payload.transactionId ?? "");
      if (!transactionId) throw new Error("Transaksi tidak ditemukan.");
      history = history.filter((transaction: any) => String(transaction.id) !== transactionId);
      const saved = await savePosState(products, history, state.updated_at);
      return { ...saved, transaction: null };
    }

    if (action === "sale") {
      const inputItems = Array.isArray(payload.items) ? payload.items : [];
      if (!inputItems.length) throw new Error("Keranjang transaksi kosong.");
      const method = String(payload.metode ?? "");
      if (!["Tunai", "QRIS", "Transfer"].includes(method)) throw new Error("Metode pembayaran tidak valid.");
      const ids = inputItems.map((item: any) => String(item.id));
      if (new Set(ids).size !== ids.length) throw new Error("Menu yang sama tidak boleh muncul berulang.");

      const soldItems: any[] = [];
      let total = 0;
      for (const input of inputItems as any[]) {
        const qty = Number(input.qty);
        if (!Number.isInteger(qty) || qty < 1) throw new Error("Jumlah produk harus lebih dari nol.");
        const productIndex = products.findIndex((product: any) => String(product.id) === String(input.id));
        if (productIndex < 0) throw new Error("Menu pada keranjang tidak ditemukan.");
        const product = products[productIndex];
        const stock = Number(product.stok);
        const price = Number(product.harga);
        if (!Number.isFinite(stock) || !Number.isFinite(price) || price < 0) throw new Error("Data menu tidak valid.");
        if (stock < qty) throw new Error(`Stok menu ${product.nama} tidak mencukupi.`);
        products[productIndex] = { ...product, stok: stock - qty };
        total += price * qty;
        soldItems.push({
          id: product.id,
          nama: product.nama,
          harga: price,
          qty,
          returnedQty: 0
        });
      }

      const paid = method === "Tunai" ? Number(payload.bayar || 0) : total;
      if (!Number.isFinite(paid) || paid < total) throw new Error("Uang bayar kurang.");
      const cashierName = String(payload.cashierName ?? "").trim().slice(0, 80) || actorName;
      const buyerName = String(payload.buyerName ?? "").trim().slice(0, 120);
      const detail = soldItems.map(item => `${item.nama} (${item.qty}×)`).join(", ");
      const transaction = {
        id: crypto.randomUUID(),
        waktu: rupiahTime(),
        createdAt: new Date().toISOString(),
        total,
        metode: method,
        bayar: paid,
        cashierName,
        buyerName,
        detail,
        items: soldItems,
        status: "completed",
        refundAmount: 0,
        refunds: []
      };
      history.push(transaction);
      const saved = await savePosState(products, history, state.updated_at);
      return { ...saved, transaction };
    }

    if (action === "refund") {
      const transactionId = String(payload.transactionId ?? "");
      const inputItems = Array.isArray(payload.items) ? payload.items : [];
      if (!transactionId || !inputItems.length) throw new Error("Pilih transaksi dan barang retur.");
      const transactionIndex = history.findIndex((transaction: any) => String(transaction.id) === transactionId);
      if (transactionIndex < 0) throw new Error("Transaksi tidak ditemukan.");
      const transaction = history[transactionIndex];
      const transactionItems = Array.isArray(transaction.items) ? transaction.items : [];
      if (!transactionItems.length) throw new Error("Rincian barang transaksi lama tidak tersedia untuk retur.");
      if (transaction.status === "refunded") throw new Error("Transaksi sudah direfund penuh.");
      const ids = inputItems.map((item: any) => String(item.id));
      if (new Set(ids).size !== ids.length) throw new Error("Setiap menu hanya boleh dipilih satu kali untuk retur.");

      let refundAmount = 0;
      for (const input of inputItems as any[]) {
        const qty = Number(input.qty);
        if (!Number.isInteger(qty) || qty < 1) throw new Error("Jumlah retur harus lebih dari nol.");
        const lineIndex = transactionItems.findIndex((item: any) => String(item.id) === String(input.id));
        if (lineIndex < 0) throw new Error("Barang retur tidak ada di transaksi.");
        const line = transactionItems[lineIndex];
        const returnedQty = Number(line.returnedQty || 0);
        const soldQty = Number(line.qty);
        if (qty > soldQty - returnedQty) throw new Error("Jumlah retur melebihi sisa barang yang dapat diretur.");
        const price = Number(line.harga);
        if (!Number.isFinite(price) || price < 0) throw new Error("Harga barang pada transaksi tidak valid.");
        transactionItems[lineIndex] = { ...line, returnedQty: returnedQty + qty };
        refundAmount += price * qty;

        const productIndex = products.findIndex((product: any) => String(product.id) === String(input.id));
        if (productIndex >= 0) {
          const product = products[productIndex];
          products[productIndex] = { ...product, stok: Number(product.stok || 0) + qty };
        } else {
          products.push({
            id: line.id,
            nama: line.nama,
            harga: price,
            stok: qty
          });
        }
      }

      if (refundAmount <= 0) throw new Error("Nilai refund harus lebih dari nol.");
      const allReturned = transactionItems.every((item: any) =>
        Number(item.returnedQty || 0) >= Number(item.qty)
      );
      const refundRecord = {
        amount: refundAmount,
        waktu: rupiahTime(),
        reason: String(payload.reason ?? "").trim().slice(0, 300),
        actor: actorName
      };
      const updatedTransaction = {
        ...transaction,
        items: transactionItems,
        refundAmount: Number(transaction.refundAmount || 0) + refundAmount,
        status: allReturned ? "refunded" : "partially_refunded",
        refundedAt: new Date().toISOString(),
        refunds: [...transaction.refunds, refundRecord]
      };
      history[transactionIndex] = updatedTransaction;
      const saved = await savePosState(products, history, state.updated_at);
      return { ...saved, transaction: updatedTransaction };
    }

    throw new Error("Aksi transaksi tidak dikenal.");
  }
  throw new Error("Transaksi dibatalkan karena data berubah bersamaan.");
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
      const result = await processPosAction(
        body.action,
        actionPayload,
        cashierName || String(user.user_metadata?.pos_username || user.email?.split("@")[0] || "Kasir"),
        user.id
      );
      return jsonResponse(result, 200, origin);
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
