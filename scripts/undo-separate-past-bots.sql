-- Reverses separate-past-bots.sql: every installation it moved counts as real again.
-- Visitors who came back since then have rows on both sides, so the days are merged.
-- Bots that were recognized on arrival stay separate.
INSERT INTO factory_installs SELECT app,'production',uid,min(day),max(day) FROM factory_events
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot' AND json_extract(props,'$._bot')='past_guess' GROUP BY app,uid
ON CONFLICT(app,env,uid) DO UPDATE SET first_day=min(first_day,excluded.first_day),last_day=max(last_day,excluded.last_day);
INSERT OR IGNORE INTO factory_active SELECT DISTINCT app,'production',day,uid FROM factory_events
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot' AND json_extract(props,'$._bot')='past_guess';
UPDATE OR IGNORE factory_events SET env='production',props=json_remove(props,'$._bot')
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot' AND json_extract(props,'$._bot')='past_guess';
DELETE FROM factory_active WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot'
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_active.app AND e.env=factory_active.env AND e.uid=factory_active.uid AND e.day=factory_active.day);
DELETE FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot'
	AND NOT EXISTS (SELECT 1 FROM factory_events e WHERE e.app=factory_installs.app AND e.env=factory_installs.env AND e.uid=factory_installs.uid);
