"use client";

import { useState } from "react";

/**
 * How much of the price to charge the lab for a case cancelled after milling started. `value` is a whole
 * percentage, or null until a valid choice is made.
 */
export function CancelChargeField({ value, onChange }: { value: number | null; onChange: (percent: number | null) => void }) {
	const [mode, setMode] = useState<"none" | "part" | "full" | null>(null);
	const pick = (next: "none" | "part" | "full") => {
		setMode(next);
		onChange(next === "none" ? 0 : next === "full" ? 100 : null);
	};
	return (
		<fieldset className="space-y-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-gray-900">
			<legend className="px-1 font-semibold">Milling has started: charge the lab? *</legend>
			{(
				[
					["none", "No charge"],
					["full", "Full price"],
					["part", "Part of the price"],
				] as const
			).map(([key, label]) => (
				<label key={key} className="flex items-center gap-2 cursor-pointer">
					<input type="radio" name="cancel-charge" checked={mode === key} onChange={() => pick(key)} className="h-4 w-4 cursor-pointer" />
					{label}
				</label>
			))}
			{mode === "part" && (
				<label className="flex items-center gap-2 pl-6">
					<input
						type="number"
						min={1}
						max={99}
						step={1}
						autoFocus
						defaultValue={value ?? ""}
						onChange={(e) => {
							const percent = Number(e.target.value);
							onChange(e.target.value !== "" && Number.isInteger(percent) && percent >= 1 && percent <= 99 ? percent : null);
						}}
						className="h-8 w-20 rounded-md border border-gray-300 bg-white px-2"
					/>
					% of the price (1 to 99)
				</label>
			)}
		</fieldset>
	);
}
