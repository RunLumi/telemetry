// Region, country and language helpers. The database stores only the two-letter country
// Cloudflare reports and the locale the app reports. Regions and languages are derived here,
// so no schema change is needed and a region count is an exact distinct count in SQL.

// ISO 3166-1 alpha-2 codes by continent. Every code appears once.
export const REGIONS: Record<string, string> = {
	Africa: "DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW",
	Antarctica: "AQ BV GS HM TF",
	Asia: "AF AM AZ BH BD BT BN KH CN CX CC GE HK IN ID IR IQ IL JP JO KZ KW KG LA LB MO MY MV MN MM NP KP OM PK PS PH QA SA SG KR LK SY TW TJ TH TL TR TM AE UZ VN YE IO",
	Europe: "AX AL AD AT BY BE BA BG HR CY CZ DK EE FO FI FR DE GI GR GG VA HU IS IE IM IT JE XK LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SJ SE CH UA GB",
	"North America": "AI AG AW BS BB BZ BM BQ VG CA KY CR CU CW DM DO SV GL GD GP GT HT HN JM MQ MX MS NI PA PR BL KN LC MF PM VC SX TT TC US VI",
	Oceania: "AS AU CK FJ PF GU KI MH FM NR NC NZ NU NF MP PW PG PN WS SB TK TO TV UM VU WF",
	"South America": "AR BO BR CL CO EC FK GF GY PY PE SR UY VE",
};

const UNKNOWN = "Unknown";
const byCountry = new Map<string, string>();
for (const [region, codes] of Object.entries(REGIONS)) for (const code of codes.split(" ")) byCountry.set(code, region);

export const regionOf = (country: string): string => byCountry.get(country) ?? UNKNOWN;

// SQL for a column holding a country code. The text comes from the constants above, never from input.
export function regionSql(column: string): string {
	const branches = [...byCountry].map(([code, region]) => `WHEN '${code}' THEN '${region}'`).join(" ");
	return `CASE ${column} ${branches} ELSE '${UNKNOWN}' END`;
}

// SQL for the language part of a locale such as en-US or zh-Hans-CN: the text before the first hyphen.
export function languageSql(column: string): string {
	return `lower(CASE WHEN ${column}='' THEN '' ELSE substr(${column}||'-',1,instr(${column}||'-','-')-1) END)`;
}

const countries = new Intl.DisplayNames(["en"], { type: "region" });
const languages = new Intl.DisplayNames(["en"], { type: "language" });

function named(names: Intl.DisplayNames, code: string): string {
	if (!code) return UNKNOWN;
	try {
		const name = names.of(code);
		return name && name !== code ? name : "";
	} catch {
		return "";
	}
}

export const countryName = (code: string): string => (code === "XX" ? UNKNOWN : named(countries, code) || UNKNOWN);
export const languageName = (code: string): string => named(languages, code) || code || UNKNOWN;
