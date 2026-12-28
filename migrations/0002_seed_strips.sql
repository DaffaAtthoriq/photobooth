-- Seed metadata. The matching PNG bytes are uploaded to KV by
-- scripts/seed-kv.sh; D1 migrations cannot store binary image data.

INSERT OR IGNORE INTO strips
    (name, category_id, layout_type, storage_key, width, height, slots_json)
SELECT
    'Christmas Velvet', id, '3-vertical', 'seed-seasonal-1.png', 900, 2380,
    '[{"x":72,"y":226,"w":756,"h":656},{"x":72,"y":930,"w":756,"h":586},{"x":72,"y":1564,"w":756,"h":656}]'
FROM categories WHERE slug = 'seasonal';

INSERT OR IGNORE INTO strips
    (name, category_id, layout_type, storage_key, width, height, slots_json)
SELECT
    'Cute Scrapbook', id, '3-vertical', 'seed-cute-love-2.png', 900, 2380,
    '[{"x":72,"y":226,"w":756,"h":656},{"x":72,"y":930,"w":756,"h":586},{"x":72,"y":1564,"w":756,"h":656}]'
FROM categories WHERE slug = 'cute-love';

INSERT OR IGNORE INTO strips
    (name, category_id, layout_type, storage_key, width, height, slots_json)
SELECT
    'Picute Tag Vol. 1', id, '3-vertical', 'seed-playful-3.png', 900, 2380,
    '[{"x":96,"y":442,"w":710,"h":524},{"x":96,"y":1050,"w":710,"h":542},{"x":100,"y":1678,"w":702,"h":534}]'
FROM categories WHERE slug = 'playful';

INSERT OR IGNORE INTO strips
    (name, category_id, layout_type, storage_key, width, height, slots_json)
SELECT
    'Blue Ocean Stamp', id, '3-vertical', 'seed-aesthetic-4.png', 900, 2380,
    '[{"x":70,"y":82,"w":760,"h":570},{"x":70,"y":752,"w":760,"h":570},{"x":70,"y":1422,"w":760,"h":570}]'
FROM categories WHERE slug = 'aesthetic';
