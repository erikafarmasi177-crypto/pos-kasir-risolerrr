alter table public.pos_state
  add column if not exists settings jsonb not null default '{}'::jsonb;

create table if not exists public.pos_usernames (
  username text primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table public.pos_usernames enable row level security;
revoke all on public.pos_usernames from anon, authenticated, public;
grant all on public.pos_usernames to service_role;

revoke insert, update, delete on public.pos_state from anon, authenticated, public;
grant select on public.pos_state to authenticated;
grant update (products, settings) on public.pos_state to authenticated;

create or replace function public.pos_touch_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := greatest(now(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

drop trigger if exists pos_state_touch_updated_at on public.pos_state;
create trigger pos_state_touch_updated_at
before update on public.pos_state
for each row execute function public.pos_touch_updated_at();

update public.pos_state
set history = (
  select coalesce(jsonb_agg(
    item || jsonb_build_object(
      'id', coalesce(item->>'id', gen_random_uuid()::text),
      'items', coalesce(item->'items', '[]'::jsonb),
      'refundAmount', coalesce(item->'refundAmount', '0'::jsonb),
      'refunds', coalesce(item->'refunds', '[]'::jsonb),
      'status', coalesce(item->>'status', 'completed'),
      'cashierName', coalesce(item->>'cashierName', 'Kasir lama'),
      'buyerName', coalesce(item->>'buyerName', '')
    )
    order by ordinal
  ), '[]'::jsonb)
  from jsonb_array_elements(history) with ordinality as entries(item, ordinal)
)
where id = 1;

create or replace function public.pos_apply(
  p_action text,
  p_payload jsonb default '{}'::jsonb,
  p_actor uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_state public.pos_state%rowtype;
  v_products jsonb;
  v_history jsonb;
  v_items jsonb;
  v_tx jsonb;
  v_input jsonb;
  v_line jsonb;
  v_product jsonb;
  v_tx_id text;
  v_method text;
  v_qty integer;
  v_stock integer;
  v_returned integer;
  v_available integer;
  v_price numeric;
  v_total numeric;
  v_paid numeric;
  v_refund numeric;
  v_returned_items integer;
  v_reason text;
  v_all_returned boolean;
  v_now timestamptz := now();
  v_waktu text;
  v_updated_at timestamptz;
begin
  if p_actor is null then raise exception 'Pengguna POS tidak valid.'; end if;
  if p_action is null or p_action not in ('sale', 'refund', 'owner_delete_transaction', 'owner_reset_history') then
    raise exception 'Aksi transaksi tidak dikenal.';
  end if;

  select * into v_state from public.pos_state where id = 1 for update;
  if not found then raise exception 'Data POS belum tersedia.'; end if;
  v_products := v_state.products;
  v_history := coalesce(v_state.history, '[]'::jsonb);

  if p_action = 'sale' then
    if coalesce(jsonb_typeof(p_payload->'items'), 'null') <> 'array' then
      raise exception 'Format keranjang transaksi tidak valid.';
    end if;
    if jsonb_array_length(p_payload->'items') = 0 then
      raise exception 'Keranjang transaksi kosong.';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(p_payload->'items') as entries(item)
      group by item->>'id'
      having count(*) > 1
    ) then raise exception 'Menu yang sama tidak boleh muncul berulang di keranjang.'; end if;
    v_method := p_payload->>'metode';
    if v_method is null or v_method not in ('Tunai', 'QRIS', 'Transfer') then raise exception 'Metode pembayaran tidak valid.'; end if;
    v_total := 0;
    v_items := '[]'::jsonb;

    for v_input in select value from jsonb_array_elements(p_payload->'items') loop
      v_qty := (v_input->>'qty')::integer;
      if v_qty < 1 then raise exception 'Jumlah produk harus lebih dari nol.'; end if;
      select elem into v_product
      from jsonb_array_elements(v_products) as products(elem)
      where elem->>'id' = v_input->>'id';
      if v_product is null then raise exception 'Menu pada keranjang tidak ditemukan.'; end if;
      v_stock := (v_product->>'stok')::integer;
      if v_stock < 0 or v_stock < v_qty then raise exception 'Stok menu % tidak mencukupi.', v_product->>'nama'; end if;
      v_price := (v_product->>'harga')::numeric;
      if v_price < 0 then raise exception 'Harga menu tidak valid.'; end if;
      v_total := v_total + v_price * v_qty;
      v_line := jsonb_build_object(
        'id', v_product->'id',
        'nama', v_product->>'nama',
        'harga', v_price,
        'qty', v_qty,
        'returnedQty', 0
      );
      v_items := v_items || jsonb_build_array(v_line);
      select jsonb_agg(
        case when elem->>'id' = v_input->>'id'
          then jsonb_set(elem, '{stok}', to_jsonb(v_stock - v_qty), true)
          else elem end
        order by ordinal
      ) into v_products
      from jsonb_array_elements(v_products) with ordinality as products(elem, ordinal);
    end loop;

    v_paid := case when v_method = 'Tunai' then coalesce((p_payload->>'bayar')::numeric, 0) else v_total end;
    if v_paid < v_total then raise exception 'Uang bayar kurang.'; end if;
    v_waktu := to_char(v_now at time zone 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI:SS');
    v_tx_id := gen_random_uuid()::text;
    select string_agg(item->>'nama' || ' (' || (item->>'qty') || '×)', ', ')
      into v_reason from jsonb_array_elements(v_items) as lines(item);
    v_tx := jsonb_build_object(
      'id', v_tx_id,
      'waktu', v_waktu,
      'createdAt', v_now,
      'total', v_total,
      'metode', v_method,
      'bayar', v_paid,
      'cashierName', left(coalesce(p_payload->>'cashierName', 'Kasir'), 80),
      'buyerName', left(coalesce(p_payload->>'buyerName', ''), 120),
      'detail', v_reason,
      'items', v_items,
      'status', 'completed',
      'refundAmount', 0,
      'refunds', '[]'::jsonb
    );
    v_history := v_history || jsonb_build_array(v_tx);

  elsif p_action = 'refund' then
    v_tx_id := p_payload->>'transactionId';
    if v_tx_id is null or coalesce(jsonb_typeof(p_payload->'items'), 'null') <> 'array' then
      raise exception 'Format data retur tidak valid.';
    end if;
    if jsonb_array_length(p_payload->'items') = 0 then
      raise exception 'Pilih transaksi dan barang retur.';
    end if;
    if exists (
      select 1
      from jsonb_array_elements(p_payload->'items') as entries(item)
      group by item->>'id'
      having count(*) > 1
    ) then raise exception 'Setiap menu hanya boleh dipilih satu kali untuk retur.'; end if;
    select elem into v_tx
    from jsonb_array_elements(v_history) as transactions(elem)
    where elem->>'id' = v_tx_id;
    if v_tx is null then raise exception 'Transaksi tidak ditemukan.'; end if;
    if jsonb_typeof(v_tx->'items') <> 'array' or jsonb_array_length(v_tx->'items') = 0 then
      raise exception 'Rincian barang transaksi lama tidak tersedia untuk retur.';
    end if;
    if v_tx->>'status' = 'refunded' then raise exception 'Transaksi sudah direfund penuh.'; end if;
    v_items := v_tx->'items';
    v_refund := 0;
    v_returned_items := 0;

    for v_input in select value from jsonb_array_elements(p_payload->'items') loop
      v_qty := (v_input->>'qty')::integer;
      if v_qty < 1 then raise exception 'Jumlah retur harus lebih dari nol.'; end if;
      select elem into v_line
      from jsonb_array_elements(v_items) as lines(elem)
      where elem->>'id' = v_input->>'id';
      if v_line is null then raise exception 'Barang retur tidak ada di transaksi.'; end if;
      v_returned := coalesce((v_line->>'returnedQty')::integer, 0);
      v_available := (v_line->>'qty')::integer - v_returned;
      if v_qty > v_available then raise exception 'Jumlah retur melebihi sisa barang yang dapat diretur.'; end if;
      v_price := (v_line->>'harga')::numeric;
      if v_price < 0 then raise exception 'Harga barang pada transaksi tidak valid.'; end if;
      v_refund := v_refund + v_price * v_qty;
      v_returned_items := v_returned_items + v_qty;
      select jsonb_agg(
        case when elem->>'id' = v_input->>'id'
          then jsonb_set(elem, '{returnedQty}', to_jsonb(v_returned + v_qty), true)
          else elem end
        order by ordinal
      ) into v_items
      from jsonb_array_elements(v_items) with ordinality as lines(elem, ordinal);

      select elem into v_product
      from jsonb_array_elements(v_products) as products(elem)
      where elem->>'id' = v_input->>'id';
      if v_product is null then
        v_products := v_products || jsonb_build_array(jsonb_build_object(
          'id', v_line->'id',
          'nama', v_line->>'nama',
          'harga', v_line->'harga',
          'stok', v_qty
        ));
      else
        v_stock := (v_product->>'stok')::integer;
        select jsonb_agg(
          case when elem->>'id' = v_input->>'id'
            then jsonb_set(elem, '{stok}', to_jsonb(v_stock + v_qty), true)
            else elem end
          order by ordinal
        ) into v_products
        from jsonb_array_elements(v_products) with ordinality as products(elem, ordinal);
      end if;
    end loop;

    if v_returned_items <= 0 then raise exception 'Jumlah barang retur harus lebih dari nol.'; end if;
    v_reason := left(coalesce(p_payload->>'reason', ''), 300);
    select bool_and((item->>'returnedQty')::integer >= (item->>'qty')::integer)
      into v_all_returned from jsonb_array_elements(v_items) as lines(item);
    v_tx := jsonb_set(v_tx, '{items}', v_items, true);
    v_tx := jsonb_set(v_tx, '{refundAmount}', to_jsonb(coalesce((v_tx->>'refundAmount')::numeric, 0) + v_refund), true);
    v_tx := jsonb_set(v_tx, '{status}', to_jsonb(case when v_all_returned then 'refunded' else 'partially_refunded' end), true);
    v_tx := jsonb_set(v_tx, '{refundedAt}', to_jsonb(v_now), true);
    v_tx := jsonb_set(v_tx, '{refunds}', coalesce(v_tx->'refunds', '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
      'amount', v_refund,
      'waktu', to_char(v_now at time zone 'Asia/Jakarta', 'DD/MM/YYYY HH24:MI:SS'),
      'reason', v_reason,
      'actor', left(coalesce(p_payload->>'cashierName', 'Kasir'), 80)
    )), true);
    select jsonb_agg(
      case when elem->>'id' = v_tx_id then v_tx else elem end
      order by ordinal
    ) into v_history
    from jsonb_array_elements(v_history) with ordinality as transactions(elem, ordinal);

  elsif p_action = 'owner_delete_transaction' then
    v_tx_id := p_payload->>'transactionId';
    if v_tx_id is null or not exists (
      select 1 from jsonb_array_elements(v_history) as transactions(elem)
      where elem->>'id' = v_tx_id
    ) then raise exception 'Transaksi tidak ditemukan.'; end if;
    select coalesce(jsonb_agg(elem order by ordinal), '[]'::jsonb) into v_history
    from jsonb_array_elements(v_history) with ordinality as transactions(elem, ordinal)
    where elem->>'id' <> v_tx_id;
  else
    v_history := '[]'::jsonb;
  end if;

  update public.pos_state
  set products = v_products, history = v_history, updated_at = v_now
  where id = 1
  returning updated_at into v_updated_at;
  return jsonb_build_object(
    'products', v_products,
    'history', v_history,
    'updated_at', v_updated_at,
    'transaction', case when p_action in ('sale', 'refund') then v_tx else null end
  );
end;
$$;

revoke all on function public.pos_apply(text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.pos_apply(text, jsonb, uuid) to service_role;
