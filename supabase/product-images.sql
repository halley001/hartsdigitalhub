-- H@rts — shop photos: Supabase Storage bucket `product-images`
--
-- WHAT THIS POWERS
-- The shop admin page (admin.html on shop.hartsdigitalhub.com) uploads one
-- photo per product here, through /api/services?only=admin. The server
-- uploads with the service_role key after checking the signed-in user is on
-- SHOP_ADMIN_EMAILS; the browser never writes to Storage itself.
--
-- The bucket is PUBLIC for reading, so shop.html can show the photos by URL.
-- There are no insert/update/delete policies for anyone, so only the
-- service_role key (server-side) can change what is in it.
--
-- HOW TO RUN
-- Paste into the Supabase SQL editor for the same project and run it.
-- Safe to re-run.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-images', 'product-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = true,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'product-images';
