import type { KvStateDef, RangeStateDef } from "./state";

export interface CalendarMonth {
	name: string;
	days: number;
}

export interface WorldCalendar {
	name: string;
	eraLabel?: string;
	months: CalendarMonth[];
}

export interface WorldTime {
	year: number;
	/** 1-indexed month. */
	month: number;
	/** 1-indexed day. */
	day: number;
	hour: number;
	minute: number;
}

export type PartOfDay = "dawn" | "morning" | "noon" | "afternoon" | "dusk" | "evening" | "night" | "midnight";

export interface PoiConnection {
	poiId: string;
	travelTime: string;
	note?: string;
}

export interface PoiNode {
	id: string;
	name: string;
	description: string;
	atmosphere: string;
	states: Record<string, string>;
	connectedPois: PoiConnection[];
	presentItems: string[];
	residentNpcs: string[];
}

export interface WorldTemplate {
	kind: "world";
	id: string;
	namespace: string;
	name: string;
	tags: string[];
	setting: string;
	operatingRules: string;
	openingScene: string;
	calendar: WorldCalendar;
	initialTime: WorldTime;
	initialPoiId: string;
	pois: PoiNode[];
	kvStates: KvStateDef[];
	rangeStates: RangeStateDef[];
	/** LoreBook IDs automatically pre-selected when starting a session in this world. */
	defaultLoreBookIds?: string[];
}

export const GREGORIAN_CALENDAR: WorldCalendar = {
	name: "Gregorian",
	months: [
		{ name: "January", days: 31 },
		{ name: "February", days: 28 },
		{ name: "March", days: 31 },
		{ name: "April", days: 30 },
		{ name: "May", days: 31 },
		{ name: "June", days: 30 },
		{ name: "July", days: 31 },
		{ name: "August", days: 31 },
		{ name: "September", days: 30 },
		{ name: "October", days: 31 },
		{ name: "November", days: 30 },
		{ name: "December", days: 31 },
	],
};

/** Parses duration expressions like "30m", "2h30m", "1d4h" into total minutes. */
export function parseDurationMinutes(expr: string): number {
	const cleaned = expr.trim().toLowerCase();
	let total = 0;
	for (const match of cleaned.matchAll(/(\d+)\s*(d|h|m)/g)) {
		const amount = Number(match[1]);
		const unit = match[2];
		if (!Number.isFinite(amount)) continue;
		if (unit === "d") total += amount * 1440;
		else if (unit === "h") total += amount * 60;
		else if (unit === "m") total += amount;
	}
	if (total === 0 && /^\d+$/.test(cleaned)) {
		total = Number(cleaned);
	}
	return total;
}

export function advanceWorldTime(
	current: WorldTime,
	duration: string | number,
	calendar: WorldCalendar = GREGORIAN_CALENDAR,
): { time: WorldTime; minutesAdded: number } {
	const minutesAdded = typeof duration === "number" ? Math.max(0, Math.round(duration)) : parseDurationMinutes(duration);
	if (minutesAdded <= 0) return { time: { ...current }, minutesAdded: 0 };

	const months = calendar.months.length > 0 ? calendar.months : GREGORIAN_CALENDAR.months;
	let year = current.year;
	let month = Math.min(months.length, Math.max(1, current.month));
	let day = Math.max(1, current.day);
	let totalMinutes = current.hour * 60 + current.minute + minutesAdded;

	let extraDays = Math.floor(totalMinutes / 1440);
	totalMinutes = totalMinutes % 1440;
	const hour = Math.floor(totalMinutes / 60);
	const minute = totalMinutes % 60;

	while (extraDays > 0) {
		const monthDef = months[month - 1] ?? { name: "Month", days: 30 };
		const remainingInMonth = monthDef.days - day;
		if (extraDays <= remainingInMonth) {
			day += extraDays;
			extraDays = 0;
		} else {
			extraDays -= remainingInMonth + 1;
			day = 1;
			month += 1;
			if (month > months.length) {
				month = 1;
				year += 1;
			}
		}
	}

	return { time: { year, month, day, hour, minute }, minutesAdded };
}

export function setWorldTime(current: WorldTime, spec: string): WorldTime {
	const match = spec.trim().match(/^(\d{1,5})-(\d{1,2})-(\d{1,2})(?:[\sT]+(\d{1,2}):(\d{2}))?$/);
	if (!match) return { ...current };
	return {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
		hour: match[4] !== undefined ? Number(match[4]) : current.hour,
		minute: match[5] !== undefined ? Number(match[5]) : current.minute,
	};
}

export function partOfDay(time: WorldTime): PartOfDay {
	const h = time.hour;
	if (h === 0) return "midnight";
	if (h < 5) return "night";
	if (h < 7) return "dawn";
	if (h < 12) return "morning";
	if (h === 12) return "noon";
	if (h < 17) return "afternoon";
	if (h < 19) return "dusk";
	if (h < 22) return "evening";
	return "night";
}

export function formatWorldTime(time: WorldTime, calendar: WorldCalendar = GREGORIAN_CALENDAR): string {
	const monthName = calendar.months[time.month - 1]?.name ?? `Month ${time.month}`;
	const hh = String(time.hour).padStart(2, "0");
	const mm = String(time.minute).padStart(2, "0");
	const era = calendar.eraLabel ? ` ${calendar.eraLabel}` : "";
	return `${monthName} ${time.day}, ${time.year}${era} · ${hh}:${mm} (${partOfDay(time)})`;
}

/**
 * Formats only the active POI in full alongside 1-line summaries of immediately
 * connected POIs so Zone 3 stays compact.
 */
export function formatScopedPoiContext(
	pois: Record<string, PoiNode>,
	activePoiId: string,
): { active?: PoiNode; adjacent: Array<{ poi: PoiNode; travelTime: string }> } {
	const active = pois[activePoiId];
	if (!active) return { adjacent: [] };

	const adjacent: Array<{ poi: PoiNode; travelTime: string }> = [];
	for (const conn of active.connectedPois) {
		const target = pois[conn.poiId];
		if (target) {
			adjacent.push({ poi: target, travelTime: conn.travelTime });
		}
	}
	return { active, adjacent };
}

export function upsertPoi(
	pois: Record<string, PoiNode>,
	patch: {
		id: string;
		name?: string;
		description?: string;
		atmosphere?: string;
		connectedId?: string;
		travelTime?: string;
		stateKey?: string;
		stateVal?: string;
	},
): Record<string, PoiNode> {
	const next: Record<string, PoiNode> = { ...pois };
	const existing = next[patch.id];

	const updated: PoiNode = existing
		? {
				...existing,
				name: patch.name || existing.name,
				description: patch.description || existing.description,
				atmosphere: patch.atmosphere || existing.atmosphere,
				states: { ...existing.states },
				connectedPois: [...existing.connectedPois],
				presentItems: [...existing.presentItems],
				residentNpcs: [...existing.residentNpcs],
			}
		: {
				id: patch.id,
				name: patch.name || patch.id.replace(/_/g, " "),
				description: patch.description || "",
				atmosphere: patch.atmosphere || "quiet",
				states: {},
				connectedPois: [],
				presentItems: [],
				residentNpcs: [],
			};

	if (patch.stateKey && patch.stateVal !== undefined) {
		updated.states[patch.stateKey] = patch.stateVal;
	}

	if (patch.connectedId && !updated.connectedPois.some(c => c.poiId === patch.connectedId)) {
		updated.connectedPois.push({
			poiId: patch.connectedId,
			travelTime: patch.travelTime || "5m",
		});
		const peer = next[patch.connectedId];
		if (peer && !peer.connectedPois.some(c => c.poiId === updated.id)) {
			next[patch.connectedId] = {
				...peer,
				connectedPois: [...peer.connectedPois, {
					poiId: updated.id,
					travelTime: patch.travelTime || "5m",
				}],
			};
		}
	}

	next[updated.id] = updated;
	return next;
}
