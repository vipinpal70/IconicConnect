"use client";

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/src/components/ui/dialog";
import { Button } from "@/src/components/ui/button";
import { Label } from "@/src/components/ui/label";
import { Textarea } from "@/src/components/ui/textarea";
import type { ServiceType } from "@/src/lib/case-status-mapping";

/** Admin makes a dispatched or delivered product again, as a new case linked to this one. */
export function RemakeCaseDialog({ caseId, caseNumber, serviceType, open, onOpenChange, onCreated }: {
	caseId: string;
	caseNumber: string | null;
	serviceType: ServiceType;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreated: (remakeId: string) => void;
}) {
	const [reason, setReason] = useState("");
	const [charge, setCharge] = useState<boolean | null>(null);
	const [startAt, setStartAt] = useState<"milling" | "beginning">("milling");

	const create = useMutation({
		mutationFn: async () => {
			const res = await fetch(`/api/cases/${caseId}/remake`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ reason: reason.trim(), charge, startAt }),
			});
			const payload = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(payload.error || "Failed to create the remake");
			return payload.data as { id: string; caseNumber: string };
		},
		onSuccess: (remake) => {
			toast.success(`Remake created as case ${remake.caseNumber}`);
			onOpenChange(false);
			onCreated(remake.id);
		},
		onError: (err: Error) => toast.error(err.message),
	});

	const option = (name: string, checked: boolean, onChange: () => void, label: string) => (
		<label className="flex items-center gap-2 cursor-pointer">
			<input type="radio" name={name} checked={checked} onChange={onChange} className="h-4 w-4 cursor-pointer" />
			{label}
		</label>
	);

	return (
		<Dialog open={open} onOpenChange={(next) => !create.isPending && onOpenChange(next)}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle className="text-sm">Remake case {caseNumber ?? ""}</DialogTitle>
				</DialogHeader>
				<div className="space-y-4 text-xs">
					<p className="text-muted-foreground">This creates a new case with the same files, linked to this one.</p>
					<div className="space-y-1.5">
						<Label htmlFor="remake-reason" className="text-xs">Reason *</Label>
						<Textarea id="remake-reason" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
						<p className="text-muted-foreground">Only Iconic staff see the reason.</p>
					</div>
					<fieldset className="space-y-2">
						<legend className="font-medium mb-1">Charge the lab? *</legend>
						{option("remake-charge", charge === false, () => setCharge(false), "Free of charge")}
						{option("remake-charge", charge === true, () => setCharge(true), "Charge the normal price")}
					</fieldset>
					<fieldset className="space-y-2">
						<legend className="font-medium mb-1">Start from</legend>
						{option("remake-start", startAt === "milling", () => setStartAt("milling"),
							serviceType === "design_milling" ? "Milling, with the approved design" : "Milling, with the same file")}
						{option("remake-start", startAt === "beginning", () => setStartAt("beginning"),
							serviceType === "design_milling" ? "The beginning, with a new design" : "The beginning, with file validation")}
					</fieldset>
					<Button className="w-full" disabled={!reason.trim() || charge === null || create.isPending} onClick={() => create.mutate()}>
						{create.isPending ? "Creating…" : "Create remake"}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
