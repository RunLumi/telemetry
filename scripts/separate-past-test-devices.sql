-- One-off: move automated Android test devices stored before they were recognized on arrival out of the
-- real numbers of every app. Run it after the version with TEST_BUILDS (src/factory-bots.ts) is deployed,
-- or new ones keep arriving. Running it again is safe.
-- It moves an installation only if every one of its production events came from a listed build in the US.
-- A real person in the US on one of these exact builds matches too.
-- undo-separate-past-test-devices.sql reverses it while the events are kept (90 days).
--
-- To see first how many installations it would move, run this. It changes nothing:
--   SELECT count(*) installs,count(DISTINCT app) apps FROM (SELECT app,uid FROM factory_events WHERE env='production'
--   GROUP BY app,uid HAVING sum(platform<>'android' OR country<>'US' OR os NOT IN ('30.2006701342','36.13894323'))=0);
UPDATE OR IGNORE factory_events SET env='production:bot',props=json_set(props,'$._bot','past_test_device')
WHERE env='production' AND (app,uid) IN (
	SELECT app,uid FROM factory_events WHERE env='production'
	GROUP BY app,uid HAVING sum(platform<>'android' OR country<>'US' OR os NOT IN ('30.2006701342','36.13894323'))=0
);
-- From here on, "moved" means: has events marked above and no production event left.
-- A device that came back after the deploy already has rows on the other side, so the days are merged.
INSERT INTO factory_installs SELECT app,'production:bot',uid,first_day,last_day FROM factory_installs i
WHERE env='production'
	AND EXISTS (SELECT 1 FROM factory_events e WHERE e.app=i.app AND e.env='production:bot' AND e.uid=i.uid AND json_extract(e.props,'$._bot')='past_test_device')
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=i.app AND e.env='production' AND e.uid=i.uid)
ON CONFLICT(app,env,uid) DO UPDATE SET first_day=min(first_day,excluded.first_day),last_day=max(last_day,excluded.last_day);
INSERT OR IGNORE INTO factory_active SELECT app,'production:bot',day,uid FROM factory_active a
WHERE env='production'
	AND EXISTS (SELECT 1 FROM factory_events e WHERE e.app=a.app AND e.env='production:bot' AND e.uid=a.uid AND json_extract(e.props,'$._bot')='past_test_device')
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=a.app AND e.env='production' AND e.uid=a.uid);
DELETE FROM factory_active WHERE env='production'
	AND EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_active.app AND e.env='production:bot' AND e.uid=factory_active.uid AND json_extract(e.props,'$._bot')='past_test_device')
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_active.app AND e.env='production' AND e.uid=factory_active.uid);
DELETE FROM factory_installs WHERE env='production'
	AND EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_installs.app AND e.env='production:bot' AND e.uid=factory_installs.uid AND json_extract(e.props,'$._bot')='past_test_device')
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_installs.app AND e.env='production' AND e.uid=factory_installs.uid);
-- Keeps the day the app was first seen, so the cleanup does not use up today's limit for new apps.
INSERT OR IGNORE INTO factory_apps SELECT app,'production:bot',created_day FROM factory_apps p
WHERE env='production' AND EXISTS (SELECT 1 FROM factory_installs i WHERE i.app=p.app AND i.env='production:bot');
