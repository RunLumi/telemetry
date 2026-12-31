-- Reverses separate-past-test-devices.sql: every installation it moved counts as real again.
-- Devices that came back since then have rows on both sides, so the days are merged.
-- Bots and test devices that were recognized on arrival stay separate.
-- The (app, 'production:bot') rows in factory_apps stay. They change no number.
INSERT INTO factory_installs SELECT app,'production',uid,min(day),max(day) FROM factory_events
WHERE env='production:bot' AND json_extract(props,'$._bot')='past_test_device' GROUP BY app,uid
ON CONFLICT(app,env,uid) DO UPDATE SET first_day=min(first_day,excluded.first_day),last_day=max(last_day,excluded.last_day);
INSERT OR IGNORE INTO factory_active SELECT DISTINCT app,'production',day,uid FROM factory_events
WHERE env='production:bot' AND json_extract(props,'$._bot')='past_test_device';
UPDATE OR IGNORE factory_events SET env='production',props=json_remove(props,'$._bot')
WHERE env='production:bot' AND json_extract(props,'$._bot')='past_test_device';
-- Only installations that now have production rows are touched, so other bots keep theirs.
DELETE FROM factory_active WHERE env='production:bot'
	AND EXISTS (SELECT 1 FROM factory_active p WHERE p.app=factory_active.app AND p.env='production' AND p.day=factory_active.day AND p.uid=factory_active.uid)
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_active.app AND e.env='production:bot' AND e.uid=factory_active.uid AND e.day=factory_active.day);
DELETE FROM factory_installs WHERE env='production:bot'
	AND EXISTS (SELECT 1 FROM factory_installs p WHERE p.app=factory_installs.app AND p.env='production' AND p.uid=factory_installs.uid)
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_installs.app AND e.env='production:bot' AND e.uid=factory_installs.uid);
