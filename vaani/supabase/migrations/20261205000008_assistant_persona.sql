-- Per-salon assistant persona: the assistant can be presented as "<owner>'s AI assistant".
-- Only the person's name is stored. The "AI assistant" wording is added by the code and cannot be
-- removed by a salon, so customers are always told they are talking to an AI.
alter table public.salon_settings
  add column assistant_owner_name_en text
    check (assistant_owner_name_en ~ '^[^\r\n{}<>"`]{2,40}$'),
  add column assistant_owner_name_ta text
    check (assistant_owner_name_ta ~ '^[^\r\n{}<>"`]{2,40}$');

comment on column public.salon_settings.assistant_owner_name_en is
  'Name of the person the assistant speaks for, in English letters (e.g. Gopinath). Null = default VAANI persona.';
comment on column public.salon_settings.assistant_owner_name_ta is
  'Same name in Tamil script (e.g. கோபிநாத்). Falls back to the English name in Tamil replies.';

-- Expose the persona on the public catalogue (only the names; they are shown to every customer anyway).
create or replace function public.get_public_salon(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'name', s.name, 'slug', s.slug, 'timezone', s.timezone, 'currency', s.currency,
    'phone', s.phone, 'address', s.address,
    'default_language', ss.default_language,
    'assistant', jsonb_build_object('owner_name_en', ss.assistant_owner_name_en, 'owner_name_ta', ss.assistant_owner_name_ta),
    'services', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', sv.id, 'name_en', sv.name_en, 'name_ta', sv.name_ta,
        'description_en', sv.description_en, 'description_ta', sv.description_ta,
        'price', sv.price, 'promo_price',
          case when sv.promo_price is not null and (sv.promo_valid_until is null or sv.promo_valid_until >= current_date)
               then sv.promo_price end,
        'duration_minutes', sv.duration_minutes
      ) order by sv.name_en)
      from public.services sv where sv.salon_id = s.id and sv.is_active and sv.deleted_at is null
    ), '[]'::jsonb),
    'hours', coalesce((
      select jsonb_agg(jsonb_build_object('weekday', wh.weekday, 'opens_at', wh.opens_at, 'closes_at', wh.closes_at)
        order by wh.weekday, wh.opens_at)
      from public.salon_working_hours wh where wh.salon_id = s.id
    ), '[]'::jsonb)
  )
  from public.salons s join public.salon_settings ss on ss.salon_id = s.id
  where s.slug = p_slug and s.is_active and s.deleted_at is null
$$;
