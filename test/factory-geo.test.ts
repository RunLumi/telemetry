import { expect, test } from "bun:test";
import { countryName, languageName, regionOf, REGIONS } from "../src/factory-geo.ts";

test("every country belongs to exactly one region, so region counts never double count",()=>{
	const seen=new Map<string,string>();
	for(const [region,codes] of Object.entries(REGIONS))for(const code of codes.split(" ")){
		expect(code).toMatch(/^[A-Z]{2}$/);
		expect(seen.get(code)).toBeUndefined();
		seen.set(code,region);
	}
	expect(seen.size).toBeGreaterThan(240);
});

test("region comes from the country code and falls back to Unknown",()=>{
	expect(regionOf("VN")).toBe("Asia");
	expect(regionOf("DE")).toBe("Europe");
	expect(regionOf("US")).toBe("North America");
	expect(regionOf("BR")).toBe("South America");
	expect(regionOf("AU")).toBe("Oceania");
	expect(regionOf("ZA")).toBe("Africa");
	for(const code of ["","XX","ZZ","vn"])expect(regionOf(code)).toBe("Unknown");
});

test("people read names, not codes, and a bad code never breaks the page",()=>{
	expect(countryName("VN")).toBe("Vietnam");
	expect(countryName("DE")).toBe("Germany");
	expect(countryName("")).toBe("Unknown");
	expect(countryName("XX")).toBe("Unknown");
	expect(languageName("en")).toBe("English");
	expect(languageName("zh")).toBe("Chinese");
	expect(languageName("")).toBe("Unknown");
	expect(languageName("!!")).toBe("!!");
});
