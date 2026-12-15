-- The page's preview image (og:image / twitter:image), as an absolute http(s) URL.
-- Sent to clients as content.imageUrl: the mobile app's bookmark thumbnail. Only the URL
-- is stored; the image itself is not downloaded (no assets, spec §4.2).
ALTER TABLE bookmark_links ADD COLUMN image_url TEXT;
