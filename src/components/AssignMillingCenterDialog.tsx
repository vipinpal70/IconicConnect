"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/src/components/ui/dialog";
import { Button } from "@/src/components/ui/button";
import { Label } from "@/src/components/ui/label";
import { Textarea } from "@/src/components/ui/textarea";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/src/components/ui/select";
import { Factory } from "lucide-react";
import { toast } from "sonner";
import type { RoutingResult } from "@/src/lib/milling/routing-engine";
import { CentreSummary, ShareWithCentre, type CentreOption, type SharingChoice, type SharingInfo } from "@/src/components/CentreJobFields";

interface MillingAssignmentView {
	productionCenterId: string;
	productionCenterName: string | null;
}

export function AssignMillingCenterDialog({
	caseId,
	caseNumber,
	open,
	onOpenChange,
	onAssigned,
}: {
	caseId: string;
	caseNumber?: string | null;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onAssigned?: () => void;
}) {
	const queryClient = useQueryClient();
	const [selectedCenterId, setSelectedCenterId] = useState("");
	const [notes, setNotes] = useState("");
	const [reason, setReason] = useState("");
	const [shareEdit, setShareEdit] = useState<SharingChoice | null>(null);

	const { data, isLoading, error } = useQuery<{
		assignment: MillingAssignmentView | null;
		recommendation: RoutingResult | null;
		eligibleCenters: CentreOption[];
		blocked: string | null;
		reasonRequired: boolean;
		sharing: SharingInfo;
	}>({
		queryKey: ["case-milling-assign", caseId],
		enabled: open,
		queryFn: async () => {
			const res = await fetch(`/api/cases/${caseId}/milling-assign`);
			if (!res.ok)
				throw new Error(
					(await res.json().catch(() => ({}))).error ||
						"Failed to load milling assignment",
				);
			return (await res.json()).data;
		},
	});

	const assignMutation = useMutation({
		mutationFn: async () => {
			const res = await fetch(`/api/cases/${caseId}/milling-assign`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					millingCenterId: selectedCenterId,
					notes: notes || undefined,
					reason: reason.trim() || undefined,
					// The warning is on screen when the centre is full, so assigning is the confirmation
					overrideCapacity: selected?.capacity.full ?? false,
					shareNotes: share.notes,
					shareReferenceFileIds: share.fileIds,
				}),
			});
			if (!res.ok)
				throw new Error(
					(await res.json().catch(() => ({}))).error || "Failed to assign",
				);
			return res.json();
		},
		onSuccess: () => {
			toast.success("Case assigned to milling centre");
			queryClient.invalidateQueries({ queryKey: ["case-milling-assign", caseId] });
			queryClient.invalidateQueries({ queryKey: ["case", caseId] });
			queryClient.invalidateQueries({ queryKey: ["admin-cases"] });
			queryClient.invalidateQueries({ queryKey: ["admin-milling-cases-list"] });
			onAssigned?.();
			handleClose(false);
		},
		onError: (err: Error) => {
			toast.error(err.message);
			// The centre may have become full, or the case may have moved on, since this dialog opened
			queryClient.invalidateQueries({ queryKey: ["case-milling-assign", caseId] });
		},
	});

	const handleClose = (v: boolean) => {
		if (!v) {
			setSelectedCenterId("");
			setNotes("");
			setReason("");
			setShareEdit(null);
		}
		onOpenChange(v);
	};

	// Only centres that have "Design + Milling"/"Milling Only" enabled AND
	// have actively priced this case's exact restoration under that flow —
	// case-flow-update-plan.md §9. Replaces the old "every active centre"
	// list, which didn't check enablement/pricing at all.
	const currentCenterId = data?.assignment?.productionCenterId;
	const eligibleCenters = (data?.eligibleCenters ?? []).filter((c) => c.id !== currentCenterId);
	const selected = eligibleCenters.find((c) => c.id === selectedCenterId);
	const recommendation = data?.recommendation ?? null;
	const recommendedId = recommendation?.primary?.center.id;
	const canPickRecommended = eligibleCenters.some((c) => c.id === recommendedId);
	const share = shareEdit ?? { notes: data?.sharing.notes ?? false, fileIds: data?.sharing.fileIds ?? [] };

	return (
		<Dialog open={open} onOpenChange={handleClose}>
			<DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2 text-sm">
						<Factory className="h-4 w-4" />
						{currentCenterId ? "Move to another milling centre" : "Select milling centre"}{caseNumber ? ` · ${caseNumber}` : ""}
					</DialogTitle>
				</DialogHeader>

				{isLoading ? (
					<p className="text-xs text-muted-foreground py-6 text-center">Loading…</p>
				) : error || data?.blocked ? (
					<p role="alert" className="text-xs text-muted-foreground py-6 text-center">{error?.message ?? data?.blocked}</p>
				) : (
					<div className="space-y-4 mt-1">
						{currentCenterId && (
							<p className="text-xs text-muted-foreground">
								Now with {data?.assignment?.productionCenterName ?? "another centre"}. It loses access to the case when you move it.
							</p>
						)}
						{recommendation?.primary && canPickRecommended && (
							<div className="rounded-lg border border-primary/20 bg-primary/5 p-3 text-xs">
								<p className="font-semibold text-foreground">
									Recommended: {recommendation.primary.center.name}
								</p>
								<p className="text-muted-foreground mt-0.5">
									Current load: {recommendation.primary.currentLoad} active case
									{recommendation.primary.currentLoad === 1 ? "" : "s"}
									{recommendation.matchedRule
										? ` · matched rule "${recommendation.matchedRule.name}"`
										: ""}
								</p>
								{recommendation.fallback && (
									<p className="text-muted-foreground mt-0.5">
										Fallback: {recommendation.fallback.center.name}
									</p>
								)}
								<Button
									size="sm"
									className="mt-2"
									variant="outline"
									disabled={assignMutation.isPending || selectedCenterId === recommendedId}
									onClick={() => setSelectedCenterId(recommendedId!)}
								>
									Use this centre
								</Button>
							</div>
						)}

						<div className="space-y-1.5">
							<Label className="text-xs">
								{canPickRecommended ? "Or pick a different centre" : "Pick a milling centre"}
							</Label>
							<Select value={selectedCenterId} onValueChange={setSelectedCenterId}>
								<SelectTrigger className="h-9">
									<SelectValue placeholder="Select an eligible centre" />
								</SelectTrigger>
								<SelectContent>
									{eligibleCenters.map((c) => (
										<SelectItem key={c.id} value={c.id}>
											{c.name} · ${c.cost.toFixed(2)}{c.capacity.full ? " · full" : ""}
										</SelectItem>
									))}
									{eligibleCenters.length === 0 && (
										<p className="text-xs p-2 text-muted-foreground">
											No centre has this restoration enabled and priced under this flow yet.
										</p>
									)}
								</SelectContent>
							</Select>
							{selected && <CentreSummary centre={selected} />}
						</div>

						{data?.reasonRequired && (
							<div className="space-y-1.5">
								<Label htmlFor="move-reason" className="text-xs">Reason for moving (milling has started) *</Label>
								<Textarea id="move-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
							</div>
						)}

						<ShareWithCentre info={data?.sharing} value={share} onChange={setShareEdit} />

						<div className="space-y-1.5">
							<Label className="text-xs">Design notes for the milling centre (no client info)</Label>
							<Textarea
								rows={3}
								value={notes}
								onChange={(e) => setNotes(e.target.value)}
								placeholder="Manufacturing instructions, material, shade, etc."
							/>
						</div>

						<Button
							className="w-full"
							disabled={!selected || (data?.reasonRequired && !reason.trim()) || assignMutation.isPending}
							onClick={() => assignMutation.mutate()}
						>
							{assignMutation.isPending ? "Assigning…" : selected?.capacity.full ? "Assign anyway" : "Assign"}
						</Button>
					</div>
				)}
			</DialogContent>
		</Dialog>
	);
}
