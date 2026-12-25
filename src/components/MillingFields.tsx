"use client";

import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/src/components/ui/dialog";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { Label } from "@/src/components/ui/label";
import { MILLING_DETAIL_FIELDS, SHIP_TO_FIELDS, cleanMillingDetails, type MillingDetails } from "@/src/lib/milling/details";
import type { ShipTo } from "@/src/db/schema/case";

/** What a lab can add to a milled case. `shipTo` null means the address in the lab's profile. */
export type MillingFieldsValue = { details: MillingDetails; neededBy: string; shipTo: ShipTo | null };

export const EMPTY_MILLING_FIELDS: MillingFieldsValue = { details: {}, neededBy: "", shipTo: null };

/** The part of POST /api/cases that carries these fields. */
export const millingPayload = (value: MillingFieldsValue) => ({ neededBy: value.neededBy || null, shipTo: value.shipTo });

type AddressParts = Partial<Record<"address" | "city" | "state" | "postalCode" | "country", string | null>>;
export const addressLine = (a: AddressParts | null | undefined) =>
	a ? [a.address, a.city, a.state, a.postalCode, a.country].filter(Boolean).join(", ") : "";

export function MillingFields({
	value,
	onChange,
	labAddress,
	idPrefix = "milling",
}: {
	value: MillingFieldsValue;
	onChange: (value: MillingFieldsValue) => void;
	/** The address in the lab's profile; undefined when it isn't known here. */
	labAddress?: string;
	idPrefix?: string;
}) {
	const elsewhere = value.shipTo !== null;
	return (
		<fieldset className="space-y-4 rounded-lg border border-border p-4">
			<legend className="px-1 text-sm font-medium">Milling</legend>

			<div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
				{MILLING_DETAIL_FIELDS.map(({ key, label, placeholder }) => (
					<div key={key} className="space-y-1.5">
						<Label htmlFor={`${idPrefix}-${key}`} className="text-xs">{label} (optional)</Label>
						<Input
							id={`${idPrefix}-${key}`}
							maxLength={200}
							placeholder={placeholder}
							value={value.details[key] ?? ""}
							onChange={(e) => onChange({ ...value, details: { ...value.details, [key]: e.target.value } })}
						/>
					</div>
				))}
				<div className="space-y-1.5">
					<Label htmlFor={`${idPrefix}-needed`} className="text-xs">Needed by (optional)</Label>
					<Input id={`${idPrefix}-needed`} type="date" value={value.neededBy} onChange={(e) => onChange({ ...value, neededBy: e.target.value })} />
				</div>
			</div>

			<fieldset className="space-y-2 text-xs">
				<legend className="font-medium mb-1">Ship to</legend>
				<label className="flex items-start gap-2 cursor-pointer">
					<input type="radio" name={`${idPrefix}-ship`} checked={!elsewhere} onChange={() => onChange({ ...value, shipTo: null })} className="mt-0.5 h-4 w-4 cursor-pointer" />
					<span>
						The lab&apos;s own address
						{labAddress && <span className="block text-muted-foreground">{labAddress}</span>}
						{labAddress === "" && <span className="block text-amber-700">There is no address in the profile yet. Add it there, or enter one here.</span>}
					</span>
				</label>
				<label className="flex items-center gap-2 cursor-pointer">
					<input type="radio" name={`${idPrefix}-ship`} checked={elsewhere} onChange={() => onChange({ ...value, shipTo: {} })} className="h-4 w-4 cursor-pointer" />
					Another address, for this case only
				</label>
				{elsewhere && (
					<div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
						{SHIP_TO_FIELDS.map(({ key, label, max }) => (
							<div key={key} className={`space-y-1.5 ${key === "address" ? "sm:col-span-2" : ""}`}>
								<Label htmlFor={`${idPrefix}-ship-${key}`} className="text-xs">{label}</Label>
								<Input
									id={`${idPrefix}-ship-${key}`}
									maxLength={max}
									value={value.shipTo?.[key] ?? ""}
									onChange={(e) => onChange({ ...value, shipTo: { ...value.shipTo, [key]: e.target.value } })}
								/>
							</div>
						))}
					</div>
				)}
			</fieldset>
		</fieldset>
	);
}

type EditableCase = {
	id: string;
	subTypeData: Record<string, unknown> | null;
	neededBy?: string | null;
	shipTo?: ShipTo | null;
};

/** Changes these fields on a case that already exists. Mounted only while open, so it starts from the case. */
export function EditMillingFieldsDialog({ record, labAddress, onClose }: { record: EditableCase; labAddress?: string; onClose: () => void }) {
	const queryClient = useQueryClient();
	const [value, setValue] = useState<MillingFieldsValue>(() => ({
		details: cleanMillingDetails(record.subTypeData?.milling) ?? {},
		neededBy: record.neededBy ?? "",
		shipTo: record.shipTo ?? null,
	}));

	const save = useMutation({
		mutationFn: async () => {
			const res = await fetch(`/api/cases/${record.id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...millingPayload(value), subTypeData: { ...record.subTypeData, milling: value.details } }),
			});
			if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Failed to save");
		},
		onSuccess: () => {
			toast.success("Milling details saved");
			queryClient.invalidateQueries({ queryKey: ["case", record.id] });
			onClose();
		},
		onError: (err: Error) => toast.error(err.message),
	});

	return (
		<Dialog open onOpenChange={(open) => !open && !save.isPending && onClose()}>
			<DialogContent className="sm:max-w-xl max-h-[90vh] overflow-y-auto">
				<DialogHeader>
					<DialogTitle className="text-sm">Edit milling details</DialogTitle>
				</DialogHeader>
				<MillingFields value={value} onChange={setValue} labAddress={labAddress} idPrefix="edit-milling" />
				<div className="flex justify-end gap-2">
					<Button variant="outline" disabled={save.isPending} onClick={onClose}>Cancel</Button>
					<Button disabled={save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save"}</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
