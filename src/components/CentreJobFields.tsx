"use client";

import { AlertTriangle } from "lucide-react";
import { capacityText, type Capacity } from "@/src/lib/milling/capacity-view";

/** What GET design-assign / milling-assign says can be shared, and what is shared already. */
export type SharingInfo = {
	labNotes: string | null;
	images: { id: string; fileName: string; fileUrl: string }[];
	notes: boolean;
	fileIds: string[];
};
export type SharingChoice = Pick<SharingInfo, "notes" | "fileIds">;

export type CentreOption = {
	id: string;
	name: string;
	cost: number;
	turnaroundDays: number | null;
	capacity: Capacity;
};

const CHECKBOX = "mt-0.5 h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer";

/** The lab's notes and images stay hidden from the centre until ticked here. */
export function ShareWithCentre({
	info,
	value,
	onChange,
}: {
	info: SharingInfo | undefined;
	value: SharingChoice;
	onChange: (value: SharingChoice) => void;
}) {
	if (!info || (!info.labNotes && info.images.length === 0)) return null;
	return (
		<fieldset className="space-y-2 rounded-lg border border-border p-3 text-xs">
			<legend className="px-1 font-medium">Share with the centre</legend>
			<p className="text-muted-foreground">Hidden from the centre unless ticked. Check them for the lab&apos;s name first.</p>
			{info.labNotes && (
				<label className="flex items-start gap-2 cursor-pointer">
					<input type="checkbox" className={CHECKBOX} checked={value.notes} onChange={(e) => onChange({ ...value, notes: e.target.checked })} />
					<span className="min-w-0">
						<span className="font-medium">Lab notes</span>
						<span className="block text-muted-foreground whitespace-pre-wrap break-words max-h-24 overflow-y-auto">{info.labNotes}</span>
					</span>
				</label>
			)}
			{info.images.map((image) => (
				<label key={image.id} className="flex items-start gap-2 cursor-pointer">
					<input
						type="checkbox"
						className={CHECKBOX}
						checked={value.fileIds.includes(image.id)}
						onChange={(e) =>
							onChange({ ...value, fileIds: e.target.checked ? [...value.fileIds, image.id] : value.fileIds.filter((id) => id !== image.id) })
						}
					/>
					<span className="min-w-0 truncate">
						{image.fileName}{" "}
						<a href={image.fileUrl} target="_blank" rel="noreferrer" className="text-primary underline">
							View
						</a>
					</span>
				</label>
			))}
		</fieldset>
	);
}

/** Price, turnaround and capacity of the chosen centre, with a warning when it is full. */
export function CentreSummary({ centre }: { centre: CentreOption }) {
	return (
		<div className="space-y-2 text-xs">
			<p className="text-muted-foreground">
				Costs Iconic ${centre.cost.toFixed(2)}
				{centre.turnaroundDays ? ` · ${centre.turnaroundDays} day${centre.turnaroundDays === 1 ? "" : "s"} turnaround` : ""} · Capacity:{" "}
				{capacityText(centre.capacity)}
			</p>
			{centre.capacity.full && (
				<p role="alert" className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2 text-amber-900">
					<AlertTriangle className="h-4 w-4 shrink-0" aria-hidden />
					This centre has reached its monthly capacity. You can still assign the case, or pick another centre.
				</p>
			)}
		</div>
	);
}
