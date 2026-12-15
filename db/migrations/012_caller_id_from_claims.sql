-- Read the caller's ID straight from the request's JWT claims.
--
-- On a new connection, the first auth.user_id() call loads Neon's
-- pg_session_jwt library. If that first call happens inside a SECURITY DEFINER
-- function (every helper in app_private is one), the caller's ID comes back
-- null, so the request looks signed out. Found by the database tests on
-- 2026-12-15; also reported in github.com/neondatabase/neon/issues/12988.
--
-- The Data API sets request.jwt.claims on every request, and with no JWK
-- configured auth.user_id() reads its "sub" from there anyway
-- (neon.com/docs/extensions/pg_session_jwt). Reading it directly gives the
-- same answer without loading the library. Only when the setting is empty
-- does this fall back to auth.user_id(), so a request that identifies the
-- caller some other way still behaves as before.
--
-- Same signatures, so grants and the policies that call these stay as they are.

create or replace function app_private.current_user_id()
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    claims text := current_setting('request.jwt.claims', true);
begin
    if claims is not null and claims <> '' then
        -- Null for a token with no "sub", such as an anonymous one.
        return (claims::jsonb) ->> 'sub';
    end if;
    return auth.user_id();
end;
$$;

-- Same as 002, with the caller's ID from current_user_id(). The (select ...)
-- makes Postgres look it up once per query, not once per membership row.

create or replace function app_private.my_org_ids()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(array_agg(m."organizationId"::text), '{}')
    from neon_auth.member m
    where m."userId"::text = (select app_private.current_user_id());
$$;

create or replace function app_private.my_managed_org_ids()
returns text[]
language sql
stable
security definer
set search_path = ''
as $$
    select coalesce(array_agg(m."organizationId"::text), '{}')
    from neon_auth.member m
    where m."userId"::text = (select app_private.current_user_id())
      and m.role in ('owner', 'admin');
$$;
