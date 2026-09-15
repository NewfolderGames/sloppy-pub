/**
 * Injectable seeded PRNG (Mulberry32).
 * Why: Turn reduction, Approach Card draws, and tests must reproduce identical
 * outputs when replaying a message tree branch without relying on Math.random().
 */
export interface SeededRng {
	/** Returns a deterministic float in [0, 1). */
	next(): number;

	/** Returns a deterministic integer in [min, max] inclusive. */
	int(min: number, max: number): number;

	/** Picks one item from a non-empty array. */
	pick<T>(items: readonly T[]): T | undefined;

	/** Returns the current internal 32-bit state for serialization. */
	state(): number;
}

export function hashSeed(input: string | number): number {
	if (typeof input === "number") return input >>> 0;
	let hash = 2166136261;
	for (let i = 0; i < input.length; i++) {
		hash ^= input.charCodeAt(i);
		hash = Math.imul(hash, 16777619);
	}
	return hash >>> 0;
}

export function createRng(seed: string | number): SeededRng {
	let current = hashSeed(seed);

	function next(): number {
		current = (current + 0x6D2B79F5) >>> 0;
		let t = current;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	}

	return {
		next,
		int(min: number, max: number): number {
			if (max <= min) return min;
			return min + Math.floor(next() * (max - min + 1));
		},
		pick<T>(items: readonly T[]): T | undefined {
			if (items.length === 0) return undefined;
			return items[Math.floor(next() * items.length)];
		},
		state: () => current,
	};
}
