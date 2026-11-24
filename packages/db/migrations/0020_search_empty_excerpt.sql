-- Hand-written (FTS5 triggers). An item saved with an empty excerpt ('') hid its SEO
-- description from search: COALESCE only skips NULL. The triggers now treat a blank
-- excerpt as missing. Safe to run again: the triggers are dropped before being made, and
-- the last statement only touches rows whose body is still empty.
DROP TRIGGER IF EXISTS search_index_ai;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS search_index_ai AFTER INSERT ON content_items
WHEN NEW.status = 'published' AND NEW.visibility = 'public'
BEGIN
  INSERT INTO search_index (content_item_id, site_id, title, body)
  VALUES (NEW.id, NEW.site_id, NEW.title, COALESCE(NULLIF(TRIM(NEW.excerpt), ''), NEW.seo_description, ''));
END;
--> statement-breakpoint
DROP TRIGGER IF EXISTS search_index_au;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS search_index_au AFTER UPDATE ON content_items
WHEN NEW.title IS NOT OLD.title
  OR NEW.excerpt IS NOT OLD.excerpt
  OR NEW.seo_description IS NOT OLD.seo_description
  OR NEW.status IS NOT OLD.status
  OR NEW.visibility IS NOT OLD.visibility
BEGIN
  DELETE FROM search_index WHERE content_item_id = NEW.id;
  INSERT INTO search_index (content_item_id, site_id, title, body)
  SELECT NEW.id, NEW.site_id, NEW.title, COALESCE(NULLIF(TRIM(NEW.excerpt), ''), NEW.seo_description, '')
  WHERE NEW.status = 'published' AND NEW.visibility = 'public';
END;
--> statement-breakpoint
-- Items already indexed with an empty body pick up their SEO description now.
UPDATE search_index
SET body = COALESCE((SELECT ci.seo_description FROM content_items ci WHERE ci.id = search_index.content_item_id), '')
WHERE body = '';
