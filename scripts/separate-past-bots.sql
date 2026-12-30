-- One-off: move visits stored before bot detection existed out of the real numbers of one website.
-- The user agent was never stored, so this is a guess from behavior. It moves an installation only if
-- it came from the web on a large screen, outside Vietnam, on a single day before 2026-12-30 (when detection
-- was deployed), and did nothing but open the page. Some real people who left at once match too.
-- undo-separate-past-bots.sql reverses it while the events are kept (90 days).
UPDATE OR IGNORE factory_installs SET env='production:bot'
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production' AND first_day=last_day AND last_day<'2026-12-30' AND uid IN (
	SELECT uid FROM factory_events WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production'
	GROUP BY uid HAVING sum(name NOT IN ('first_open','session_start'))=0 AND sum(platform<>'web')=0 AND max(received_day)<'2026-12-30'
		AND sum(country='VN')=0 AND sum(coalesce(json_extract(props,'$._screen'),'')<>'large')=0
);
UPDATE OR IGNORE factory_active SET env='production:bot'
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production'
	AND uid IN (SELECT uid FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot')
	AND uid NOT IN (SELECT uid FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production');
UPDATE OR IGNORE factory_events SET env='production:bot',props=json_set(props,'$._bot','past_guess')
WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production'
	AND uid IN (SELECT uid FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot')
	AND uid NOT IN (SELECT uid FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production');
INSERT OR IGNORE INTO factory_apps SELECT 'io.github.streamentry.kinhtangpali.web','production:bot',date('now')
WHERE EXISTS (SELECT 1 FROM factory_installs WHERE app='io.github.streamentry.kinhtangpali.web' AND env='production:bot');
