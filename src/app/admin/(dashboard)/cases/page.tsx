"use client";

import { useCaseChatBadges } from "@/src/hooks/useCaseChatBadges";
import { useLiveCases } from "@/src/hooks/useLiveCases";
import { UpdatesAvailable } from "@/src/components/UpdatesAvailable";
import Link from "next/link";
import React, { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/src/components/ui/card";
import { Input } from "@/src/components/ui/input";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
} from "@/src/components/ui/select";
import { Button } from "@/src/components/ui/button";
import { StatusBadge } from "@/src/components/StatusBadge";
import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
} from "@/src/components/ui/dialog";
import {
	Tabs,
	TabsContent,
	TabsList,
	TabsTrigger,
} from "@/src/components/ui/tabs";
import { Label } from "@/src/components/ui/label";
import { Textarea } from "@/src/components/ui/textarea";
import { CaseChat } from "@/src/components/CaseChat";
import { HOLD_REASONS, canAdminCancelCase } from "@/src/lib/case-utils";
import type {
	PreferenceFormRecord,
	PreferenceFormPayload,
} from "@/src/lib/preference-forms";
import { CASE_APPROVAL_CHECKLIST as QC_CHECKLIST } from "@/src/lib/case-approval";
import { STAFF_STATUS_FILTERS, describeSince, findStatusFilter, readCaseListLink, rowMatchesSince, type CaseListSince } from "@/src/lib/case-status-groups";
import { toast } from "sonner";
import { AddCaseDialog } from "@/src/components/AddCaseDialog";
import { CancelChargeField } from "@/src/components/CancelChargeField";
import { hasMillingStarted } from "@/src/lib/case-rules";
import { AssignMillingCenterDialog } from "@/src/components/AssignMillingCenterDialog";
import { AssignDesignPartnerDialog } from "@/src/components/AssignDesignPartnerDialog";
import { HoldImagesField, type PendingHoldImage } from "@/src/components/HoldImagesField";
import { BulkDownloadDialog } from "@/src/components/bulk-download/BulkDownloadDialog";
import { useBulkSelection } from "@/src/components/bulk-download/useBulkSelection";
import {
	FileArchive,
	Search,
	ShieldCheck,
	UserPlus,
	ClipboardCheck,
	MessageSquare,
	FileText,
	RefreshCw,
	Upload,
	Plus,
	Download,
	Trash2,
	Factory,
	PauseCircle,
	Undo2,
	Ban,
	X,
} from "lucide-react";
import { downloadCSV, extractCaseTeethInfo } from "@/src/lib/export-csv";
import { formatModelSummary, getModelDetailRows, getOrderedTeeth, hasImplantTeeth, isModelCategory } from "@/src/lib/case-hierarchy";

type CaseRecord = {
	id: string;
	caseNumber: string | null;
	clientId: string;
	subuserId: string | null;
	category: string | null;
	subTypeData: Record<string, unknown> | null;
	status: string;
	serviceType?: "design_only" | "design_milling" | "milling_only";
	designSource?: "internal" | "partner";
	designerId: string | null;
	qcId: string | null;
	accountManagerId: string | null;
	dueDate: string | null;
	createdAt: string;
	updatedAt: string;
	deliveredTime?: string | null;
	todayMessagesCount?: number;
	hasUnreadChat?: boolean;
	outputFile?: string | null;
	internalFilesDownloadedAt?: string | null;
	internalFilesDownloadedBy?: string | null;
	clientOutputDownloadedAt?: string | null;
	clientOutputDownloadedBy?: string | null;
	previewFile?: string | null;
	outputNote?: string | null;
	scanFileName?: string | null;
};

type ChatIndicatorUser =
	| {
			id: string;
			role: string;
			createdBy?: string | null;
	  }
	| null
	| undefined;

function shouldShowChatIcon(
	caseItem: CaseRecord,
	currentUser: ChatIndicatorUser,
) {
	if (!currentUser) return false;
	if (currentUser.role === "admin") return true;
	if (currentUser.role === "client" && caseItem.clientId === currentUser.id)
		return true;
	if (
		currentUser.role === "subuser" &&
		(caseItem.subuserId === currentUser.id ||
			caseItem.clientId === currentUser.createdBy)
	)
		return true;
	if (
		caseItem.designerId === currentUser.id ||
		caseItem.qcId === currentUser.id ||
		caseItem.accountManagerId === currentUser.id
	)
		return true;
	return false;
}

type ClientRecord = {
	id: string;
	fullName: string | null;
	labName: string | null;
	email: string;
	status: string;
};

type MemberRecord = {
	id: string;
	fullName: string | null;
	role: string;
	email: string;
	status: string;
};

type CaseActionType = "approve" | "reject" | "feedback" | "hold" | "cancel";

type CaseActionDialogState = {
	caseId: string;
	action: CaseActionType;
	caseNumber?: string | null;
	clientId?: string;
} | null;

const CASE_ACTIONS: Record<
	CaseActionType,
	{
		title: string;
		description: string;
		status: string;
		successMessage: string;
		reasonKey?: string;
		reasonLabel?: string;
		/** Reason is captured but not required before confirming. */
		optionalReason?: boolean;
		confirmLabel: string;
	}
> = {
	approve: {
		title: "Approve Case",
		description:
			"Complete the QC checklist before approving and sending to the client.",
		status: "submitted_to_client",
		successMessage: "Approved QC and sent design to client",
		confirmLabel: "Confirm",
	},
	reject: {
		title: "Reject Case",
		description: "Add the reason before sending the case back to the designer.",
		status: "in_progress",
		successMessage: "Rejected design; sent back to designer",
		reasonKey: "rejectReason",
		reasonLabel: "Reject reason",
		confirmLabel: "Confirm",
	},
	feedback: {
		title: "Add Feedback",
		description:
			"Add the feedback reason before sending the case back to the designer.",
		status: "in_progress",
		successMessage: "Feedback logged; sent back to designer",
		reasonKey: "feedbackReason",
		reasonLabel: "Feedback reason",
		confirmLabel: "Send",
	},
	hold: {
		title: "Hold Case",
		description: "Add the hold reason before putting this case on hold.",
		status: "on_hold",
		successMessage: "Case put on hold by QC Lead",
		reasonKey: "holdReason",
		reasonLabel: "Hold reason",
		confirmLabel: "Confirm",
	},
	cancel: {
		title: "Cancel Case",
		description:
			"This stops all work on the case and cannot be undone. Are you sure you want to cancel it?",
		status: "cancelled",
		successMessage: "Case cancelled",
		reasonKey: "cancelReason",
		reasonLabel: "Cancellation reason (optional)",
		optionalReason: true,
		confirmLabel: "Yes, Cancel Case",
	},
};

const statusFilters = [
	"All",
	"scan_received",
	"allocated_to_designer",
	"scan_verified",
	"scan_not_verified",
	"in_progress",
	"internal_qc",
	"submitted_to_client",
	"on_hold",
	"client_feedback",
	"approved",
	"ready_for_milling",
	"milling_in_progress",
	"milling_qc",
	"packaging",
	"dispatched",
	"delivered",
	"change_requested",
	"cancelled",
	"client_reject",
];

// Group options ("group:<key>") come first: the same groups and names as the dashboard cards
// (src/lib/case-status-groups.ts). A card link's ?status=<key> selects its group.
const GROUP_PREFIX = "group:";
const statusesForFilter = (value: string): string[] => {
	if (value === "All") return [];
	if (value.startsWith(GROUP_PREFIX)) {
		return [...(findStatusFilter(STAFF_STATUS_FILTERS, value.slice(GROUP_PREFIX.length))?.statuses ?? [])];
	}
	return [value];
};

const STATUS_LABELS: Record<string, string> = {
	scan_received: "Submitted",
	scan_verified: "Scan Verified",
	scan_not_verified: "Scan Not Verified",
	allocated_to_designer: "Allocated to Designer",
	in_progress: "In Design",
	internal_qc: "Internal QC",
	submitted_to_client: "Pending Client Approval",
	on_hold: "On Hold",
	client_feedback: "Client Feedback",
	approved: "Approved",
	ready_for_milling: "Ready for Milling",
	milling_in_progress: "Milling in Progress",
	milling_qc: "Milling QC",
	packaging: "Packaging",
	dispatched: "Dispatched",
	delivered: "Delivered",
	change_requested: "Change Requested",
	cancelled: "Cancelled",
	client_reject: "Rejected",
};

function renderSubTypeSummary(subTypeData: Record<string, unknown> | null) {
	if (!subTypeData) return "—";

	const values = Object.entries(subTypeData)
		.filter(
			([key, value]) =>
				key !== "teeth" &&
				key !== "toothSystem" &&
				key !== "notes" &&
				key !== "modelRequired" &&
				typeof value === "string" &&
				value,
		)
		.map(([, value]) => value as string);

	return values.length ? values.join(" - ") : "—";
}

function caseTypeSummary(c: { category: string | null; subTypeData: Record<string, unknown> | null }) {
	return isModelCategory(c.category)
		? formatModelSummary(c.subTypeData)
		: renderSubTypeSummary(c.subTypeData);
}

// Helper function to remove the extension from file name
const removeExtensionFromString = (str: string) => {
	if (str.lastIndexOf(".") > 0) {
		return str.substring(0, str.lastIndexOf("."));
	}
	return str;
};

// Snapshot of the filter bar last sent to the server. The inputs only update
// local state; "Fetch" copies them here and the query key change makes React
// Query re-run the list from page 1 with every filter applied server-side.
type AppliedCaseFilters = {
	search: string;
	statuses: string[];
	serviceType: string;
	clientId: string;
	assignedTo: string; // "", "mine", or a user id
	from: string;
	to: string;
	since: CaseListSince | null; // from a dashboard card: received / approved / closed since the period start
};
const EMPTY_CASE_FILTERS: AppliedCaseFilters = {
	search: "", statuses: [], serviceType: "", clientId: "", assignedTo: "", from: "", to: "", since: null,
};

function buildCasesQuery(f: AppliedCaseFilters, limit: number, page: number): string {
	const p = new URLSearchParams({ limit: String(limit), page: String(page) });
	if (f.search) p.set("search", f.search);
	if (f.statuses.length) p.set("statuses", f.statuses.join(","));
	if (f.serviceType) p.set("serviceType", f.serviceType);
	if (f.clientId) p.set("clientId", f.clientId);
	if (f.assignedTo) p.set("assignedTo", f.assignedTo);
	if (f.from) p.set("from", f.from);
	if (f.to) p.set("to", f.to);
	if (f.since) {
		p.set("since", f.since.at);
		p.set("sinceBy", f.since.by);
	}
	return `/api/cases?${p.toString()}`;
}

export default function AdminCasesPage() {
	// Bulk download of the client/lab's case files (internal side).
	const dl = useBulkSelection();
	const [dlDialogOpen, setDlDialogOpen] = useState(false);
	const [hideDownloaded, setHideDownloaded] = useState(true);
	const [isAddOpen, setIsAddOpen] = useState(false);
	const [search, setSearch] = useState("");
	const [statusFilter, setStatusFilter] = useState("All");
	const [serviceTypeFilter, setServiceTypeFilter] = useState("All");
	const [clientFilter, setClientFilter] = useState("All");
	const [assignedFilter, setAssignedFilter] = useState("All");
	const [from, setFrom] = useState("");
	const [to, setTo] = useState("");
	const [since, setSince] = useState<CaseListSince | null>(null);
	// The list waits for the URL to be read, so a dashboard card link doesn't load the unfiltered list first.
	const [linkRead, setLinkRead] = useState(false);
	const [openCase, setOpenCase] = useState<CaseRecord | null>(null);
	const [updatingId, setUpdatingId] = useState<string | null>(null);
	const [assignQcCaseId, setAssignQcCaseId] = useState<string | null>(null);
	const [assignMillingCase, setAssignMillingCase] = useState<CaseRecord | null>(null);
	const [assignDesignPartnerCase, setAssignDesignPartnerCase] = useState<CaseRecord | null>(null);
	const [selectedQcId, setSelectedQcId] = useState<string>("");
	const [pendingCaseAction, setPendingCaseAction] =
		useState<CaseActionDialogState>(null);
	const [caseActionReason, setCaseActionReason] = useState("");
	// Set when milling had started, so cancelling needs a charge; `percent` is null until chosen
	const [cancelCharge, setCancelCharge] = useState<{ percent: number | null } | null>(null);
	const [holdReasonSelect, setHoldReasonSelect] = useState("");
	const [holdImagesPending, setHoldImagesPending] = useState<PendingHoldImage[]>([]);
	const [isUploadingHoldImages, setIsUploadingHoldImages] = useState(false);
	const [approveChecklist, setApproveChecklist] = useState<
		Record<string, boolean>
	>({});
	// Cases load 100 per page, newest first; "Load more" keeps appending pages with no overall cap.
	const CASES_PAGE_SIZE = 100;

	// Two snapshots of the filter bar:
	//   appliedFilters — narrows the rows already loaded in the browser ("Apply")
	//   fetchFilters   — part of the query key, so it drives the server query
	//                    ("Fetch"). "Clear" resets both; a plain "Apply" only
	//                    touches appliedFilters, so it costs no request.
	const [appliedFilters, setAppliedFilters] = useState<AppliedCaseFilters>(EMPTY_CASE_FILTERS);
	const [fetchFilters, setFetchFilters] = useState<AppliedCaseFilters>(EMPTY_CASE_FILTERS);
	const fetchFiltersKey = JSON.stringify(fetchFilters);
	const filtersActive = useMemo(
		() =>
			Boolean(
				fetchFilters.search ||
					fetchFilters.statuses.length ||
					fetchFilters.serviceType ||
					fetchFilters.clientId ||
					fetchFilters.assignedTo ||
					fetchFilters.from ||
					fetchFilters.to ||
					fetchFilters.since,
			),
		[fetchFilters],
	);

	// The server's count is for fetchFilters; an "Apply" that narrowed the rows differently makes it the wrong
	// number, so it is shown only while both agree.
	const filtersInSync =
		buildCasesQuery(appliedFilters, CASES_PAGE_SIZE, 1) === buildCasesQuery(fetchFilters, CASES_PAGE_SIZE, 1);

	const snapshotFilters = (): AppliedCaseFilters => ({
		search: search.trim(),
		statuses: statusesForFilter(statusFilter),
		serviceType: serviceTypeFilter === "All" ? "" : serviceTypeFilter,
		clientId: clientFilter === "All" ? "" : clientFilter,
		assignedTo: assignedFilter === "All" ? "" : assignedFilter,
		from,
		to,
		since,
	});

	// Apply — narrow the loaded rows; no request.
	const applyFilters = (override?: AppliedCaseFilters) => {
		setAppliedFilters(override ?? snapshotFilters());
	};

	// Fetch — send the filters to the server (query key change re-runs the list
	// from page 1) and keep the loaded-row filter in sync.
	const runFetch = (override?: AppliedCaseFilters) => {
		const next = override ?? snapshotFilters();
		setAppliedFilters(next);
		setFetchFilters(next);
		clearUpdates();
	};

	const clearFilters = () => {
		setSearch("");
		setStatusFilter("All");
		setServiceTypeFilter("All");
		setClientFilter("All");
		setAssignedFilter("All");
		setFrom("");
		setTo("");
		setSince(null);
		runFetch(EMPTY_CASE_FILTERS);
	};

	// The dashboard card's "since" chip: dropping it re-runs the list without it.
	const clearSince = () => {
		setSince(null);
		runFetch({ ...snapshotFilters(), since: null });
	};

	// A dashboard card link (?status=&since=&sinceBy=&assigned=mine) opens the list already filtered to the
	// cases the card counts.
	useEffect(() => {
		// Deferred: the filters are set outside the effect body.
		const timeoutId = window.setTimeout(() => {
			const link = readCaseListLink(new URLSearchParams(window.location.search));
			const linkStatus = findStatusFilter(STAFF_STATUS_FILTERS, link.status);
			if (linkStatus || link.since || link.mine) {
				if (linkStatus) setStatusFilter(GROUP_PREFIX + linkStatus.key);
				if (link.since) setSince(link.since);
				if (link.mine) setAssignedFilter("mine");
				const next: AppliedCaseFilters = {
					...EMPTY_CASE_FILTERS,
					statuses: [...(linkStatus?.statuses ?? [])],
					assignedTo: link.mine ? "mine" : "",
					since: link.since ?? null,
				};
				setAppliedFilters(next);
				setFetchFilters(next);
			}
			setLinkRead(true);
		}, 0);
		return () => window.clearTimeout(timeoutId);
	}, []);

	// Fetch Cases list — each page fetches CASES_PAGE_SIZE new rows and is
	// appended to the ones already loaded (not replaced). refetch() (called
	// after mutations) re-fetches every page currently loaded so the
	// accumulated list stays fully consistent; the periodic background
	// refresh below deliberately only re-fetches the first page so its cost
	// doesn't grow as the user pages through more cases via "Load more".
	const {
		data: casesPages,
		isLoading: queryLoading,
		isFetching,
		error,
		refetch,
		fetchNextPage,
		hasNextPage,
		isFetchingNextPage,
	} = useInfiniteQuery<{ data: CaseRecord[]; hasMore: boolean; total?: number }>({
		queryKey: ["admin-cases", fetchFiltersKey],
		enabled: linkRead,
		queryFn: async ({ pageParam }) => {
			const res = await fetch(
				buildCasesQuery(fetchFilters, CASES_PAGE_SIZE, pageParam as number),
			);
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error || "Failed to load cases");
			}
			return res.json();
		},
		initialPageParam: 1,
		getNextPageParam: (lastPage, allPages) =>
			lastPage.hasMore ? allPages.length + 1 : undefined,
		staleTime: 20_000,
	});

	// v5's refetch() no longer supports selectively refetching a single page
	// (no `refetchPage` option), so the periodic tick fetches page 1 directly
	// and merges it into the query cache — updating existing rows in place and
	// prepending brand-new ones, leaving pages loaded via "Load more" as-is.
	const queryClient = useQueryClient();
	const refreshFirstPage = async () => {
			try {
				const res = await fetch(`/api/cases?limit=${CASES_PAGE_SIZE}&page=1`);
				if (!res.ok) return;
				const fresh: { data: CaseRecord[]; hasMore: boolean } =
					await res.json();
				queryClient.setQueryData<{
					pages: { data: CaseRecord[]; hasMore: boolean }[];
					pageParams: number[];
				}>(["admin-cases", fetchFiltersKey], (old) => {
					if (!old || old.pages.length === 0) return old;
					const firstPage = old.pages[0];
					const newOnes = fresh.data.filter(
						(r) => !firstPage.data.some((c) => c.id === r.id),
					);
					const updatedFirstPage = {
						...firstPage,
						data: [
							...newOnes,
							...firstPage.data.map(
								(c) => fresh.data.find((r) => r.id === c.id) ?? c,
							),
						],
					};
					return { ...old, pages: [updatedFirstPage, ...old.pages.slice(1)] };
				});
			} catch (err) {
				console.error("Error refreshing cases:", err);
			}
	};
	const { updatesAvailable, clearUpdates } = useLiveCases<CaseRecord>({
		rows: (casesPages?.pages ?? []).flatMap((p) => p.data),
		url: () => buildCasesQuery(fetchFilters, CASES_PAGE_SIZE, 1),
		priorityStatus: "change_requested",
		filtered: filtersActive,
		hasMore: hasNextPage ?? false,
		change: (fn) =>
			queryClient.setQueryData<{
				pages: { data: CaseRecord[]; hasMore: boolean }[];
				pageParams: number[];
			}>(["admin-cases", fetchFiltersKey], (old) => {
				if (!old || old.pages.length === 0) return old;
				const rows = fn(old.pages.flatMap((p) => p.data));
				// The same pages again; the last one takes what is left over
				let start = 0;
				const pages = old.pages.map((page, i) => {
					const end = i === old.pages.length - 1 ? rows.length : start + page.data.length;
					const part = rows.slice(start, end);
					start = end;
					return { ...page, data: part };
				});
				return { ...old, pages };
			}),
		reload: () => { void refetch(); },
		// With filters applied the "newest 100" merge doesn't apply
		refresh: () => { if (!filtersActive) void refreshFirstPage(); },
		onFresh: (rows) =>
			setOpenCase((open) => {
				const row = open && rows.find((r) => r.id === open.id);
				return row ? { ...open, ...row } : open;
			}),
	});
	const refreshFiltered = () => {
		clearUpdates();
		void refetch();
	};
	useCaseChatBadges((caseId, change) => {
		queryClient.setQueriesData<{
			pages: { data: CaseRecord[]; hasMore: boolean }[];
			pageParams: number[];
		}>({ queryKey: ["admin-cases"] }, (old) =>
			old && {
				...old,
				pages: old.pages.map((page) => ({
					...page,
					data: page.data.map((c) => (c.id === caseId ? change(c) : c)),
				})),
			},
		);
	});

	const data = useMemo(
		() => ({ data: (casesPages?.pages ?? []).flatMap((p) => p.data) }),
		[casesPages],
	);

	const hasMore = hasNextPage ?? false;
	const isLoadingMore = isFetchingNextPage;
	// Until the URL is read the query is off, which TanStack does not count as loading: show the skeleton, not
	// "No cases".
	const isLoading = queryLoading || !linkRead;
	const matchCount = filtersActive && filtersInSync ? casesPages?.pages[0]?.total : undefined;

	const handleLoadMore = () => {
		fetchNextPage();
	};

	// Fetch Client profiles
	const { data: clientsData } = useQuery<ClientRecord[]>({
		queryKey: ["admin-clients-list"],
		queryFn: async () => {
			const res = await fetch("/api/admin/clients");
			if (!res.ok) return [];
			return res.json();
		},
		staleTime: 5 * 60_000, // clients list rarely changes
	});

	// Fetch Team members
	const { data: membersData } = useQuery<MemberRecord[]>({
		queryKey: ["admin-members-list"],
		queryFn: async () => {
			try {
				const res = await fetch("/api/admin/members");
				if (!res.ok) return [];
				const data = await res.json();
				return data;
			} catch {
				return [];
			}
		},
		staleTime: 5 * 60_000, // team roster rarely changes
	});

	// Fetch Design+Milling assignment info (design/production centre + milling status per case)
	const { data: millingCasesData } = useQuery<
		Array<{
			id: string;
			designCenterId: string | null;
			designCenterName: string | null;
			productionCenterId: string | null;
			millingCenterName: string | null;
			productionAcceptedAt: string | null;
			millingStatus: string | null;
			autoAdvanceToMilling: boolean | null;
		}>
	>({
		queryKey: ["admin-milling-cases-list"],
		queryFn: async () => {
			const res = await fetch("/api/admin/milling/cases");
			if (!res.ok) return [];
			const json = await res.json();
			return json.data ?? [];
		},
		staleTime: 60_000,
	});

	const millingByCaseId = useMemo(() => {
		const map = new Map<
			string,
			{ designCenterName: string | null; millingCenterName: string | null; waiting: boolean; millingStatus: string | null; autoAdvanceToMilling: boolean | null }
		>();
		for (const row of millingCasesData ?? []) {
			map.set(row.id, {
				designCenterName: row.designCenterName,
				millingCenterName: row.millingCenterName,
				waiting: row.millingStatus === "ready_for_milling" && !row.productionAcceptedAt,
				millingStatus: row.millingStatus,
				autoAdvanceToMilling: row.autoAdvanceToMilling,
			});
		}
		return map;
	}, [millingCasesData]);

	// Fetch current logged in user
	const { data: currentUser } = useQuery<{
		id: string;
		role: string;
		fullName: string | null;
	}>({
		queryKey: ["admin-me"],
		queryFn: async () => {
			const res = await fetch("/api/admin/me");
			if (!res.ok) return null;
			return res.json();
		},
		staleTime: 10 * 60_000, // current user identity never changes mid-session
	});

	// Mappings to translate UUIDs to descriptive names
	const clientsMap = useMemo(() => {
		const map = new Map<
			string,
			{ labName: string; fullName: string; email: string }
		>();
		if (clientsData) {
			clientsData.forEach((c) => {
				map.set(c.id, {
					labName: c.labName || "",
					fullName: c.fullName || "",
					email: c.email || "",
				});
			});
		}
		return map;
	}, [clientsData]);

	const membersMap = useMemo(() => {
		const map = new Map<
			string,
			{ fullName: string; role: string; email: string }
		>();
		if (membersData) {
			membersData.forEach((m) => {
				map.set(m.id, {
					fullName: m.fullName || "",
					role: m.role || "",
					email: m.email || "",
				});
			});
		}
		return map;
	}, [membersData]);

	// Extract active designers for the allocate dropdown
	const designers = useMemo(() => {
		if (!membersData) return [];
		return membersData.filter(
			(m) => m.role === "designer" && m.status === "active",
		);
	}, [membersData]);

	// Extract active QCs for the allocate dropdown
	const qcs = useMemo(() => {
		if (!membersData) return [];
		return membersData.filter((m) => m.role === "qc" && m.status === "active");
	}, [membersData]);

	// Filters the currently-loaded rows by the applied snapshot. "Apply" runs
	// this alone (no request); "Fetch" runs it over the fresh server result. The
	// text match here is best-effort on the loaded row (case #, category,
	// restoration, client name, first file name) — "Fetch" is what matches
	// files past the first.
	const filtered = useMemo(() => {
		const cases = data?.data || [];
		const f = appliedFilters;
		const s = f.search.toLowerCase();
		const assignedId = f.assignedTo === "mine" ? currentUser?.id : f.assignedTo;

		return cases.filter((caseItem) => {
			const client = clientsMap.get(caseItem.clientId);
			const clientName = (client?.labName || client?.fullName || client?.email || "").toLowerCase();
			const matchesSearch =
				!s ||
				(caseItem.caseNumber || caseItem.id).toLowerCase().includes(s) ||
				(caseItem.category || "").toLowerCase().includes(s) ||
				renderSubTypeSummary(caseItem.subTypeData).toLowerCase().includes(s) ||
				(caseItem.scanFileName || "").toLowerCase().includes(s) ||
				clientName.includes(s);
			const matchesStatus =
				f.statuses.length === 0 || f.statuses.includes(caseItem.status);
			const matchesServiceType =
				!f.serviceType ||
				(caseItem.serviceType ?? "design_only") === f.serviceType;
			const matchesClient = !f.clientId || caseItem.clientId === f.clientId;
			const matchesAssigned =
				!f.assignedTo ||
				!assignedId || // "mine" before currentUser loads — trust the server
				caseItem.designerId === assignedId ||
				caseItem.qcId === assignedId ||
				caseItem.accountManagerId === assignedId;
			const createdAtDate = caseItem.createdAt
				? new Date(caseItem.createdAt).toISOString().split("T")[0]
				: "";
			const matchesFrom = !f.from || createdAtDate >= f.from;
			const matchesTo = !f.to || createdAtDate <= f.to;
			const matchesSince = rowMatchesSince(caseItem, f.since);

			return (
				matchesSince &&
				matchesSearch &&
				matchesStatus &&
				matchesServiceType &&
				matchesClient &&
				matchesAssigned &&
				matchesFrom &&
				matchesTo
			);
		});
	}, [data, appliedFilters, currentUser, clientsMap]);

	// Live database updates
	const handleUpdate = async (
		caseId: string,
		patch: Record<string, string | number | boolean | null | PendingHoldImage[]>,
		successMessage: string,
	): Promise<boolean> => {
		setUpdatingId(caseId);
		try {
			const res = await fetch(`/api/cases/${caseId}`, {
				method: "PUT",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify(patch),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				if (err.code === "charge_required") setCancelCharge((current) => current ?? { percent: null });
				throw new Error(err.error || "Failed to update case");
			}
			toast.success(successMessage);
			refetch();
			if (openCase && openCase.id === caseId) {
				// Refresh open case modal data
				const updated = await fetch(`/api/cases/${caseId}`)
					.then((r) => r.json())
					.then((r) => r.data);
				if (updated) setOpenCase(updated);
			}
			return true;
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : "Something went wrong";
			toast.error(msg);
			return false;
		} finally {
			setUpdatingId(null);
		}
	};

	// Switches a partner-designed case to an internal designer. Unlike a plain
	// handleUpdate({designerId}), this also clears the still-live design
	// centre assignment atomically server-side (case-flow-update-plan.md
	// §13.2 #8) — using handleUpdate here instead would leave the old
	// design partner's assignment row dangling.
	const handleWithdrawToInternal = async (
		caseId: string,
		designerId: string,
		status: "allocated_to_designer" | "in_progress" | undefined,
		successMessage: string,
	) => {
		setUpdatingId(caseId);
		try {
			const res = await fetch(`/api/cases/${caseId}/design-assign`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ designerId, ...(status ? { status } : {}) }),
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error || "Failed to reassign case internally");
			}
			toast.success(successMessage);
			refetch();
			queryClient.invalidateQueries({ queryKey: ["admin-milling-cases-list"] });
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : "Something went wrong";
			toast.error(msg);
		} finally {
			setUpdatingId(null);
		}
	};

	const handleDeleteCase = async (caseId: string) => {
		setUpdatingId(caseId);
		try {
			const res = await fetch(`/api/cases/${caseId}`, {
				method: "DELETE",
			});
			if (!res.ok) {
				const err = await res.json().catch(() => ({}));
				throw new Error(err.error || "Failed to delete case");
			}
			toast.success("Case deleted successfully");
			refetch();
			if (openCase && openCase.id === caseId) {
				setOpenCase(null);
			}
		} catch (err: unknown) {
			const msg = err instanceof Error ? err.message : "Something went wrong";
			toast.error(msg);
		} finally {
			setUpdatingId(null);
		}
	};

	const openCaseActionDialog = (
		caseId: string,
		action: CaseActionType,
		caseNumber?: string | null,
		clientId?: string,
	) => {
		setPendingCaseAction({ caseId, action, caseNumber, clientId });
		setCaseActionReason("");
		const status = data.data.find((c) => c.id === caseId)?.status ?? "";
		setCancelCharge(action === "cancel" && hasMillingStarted(status) ? { percent: null } : null);
		setHoldReasonSelect("");
		setApproveChecklist({});
		setHoldImagesPending([]);

		if (action === "approve") {
			void (async () => {
				try {
					const res = await fetch(`/api/cases/${caseId}/approval-checklist`);
					if (!res.ok) return;
					const payload = await res.json().catch(() => ({}));
					const values = Array.isArray(payload?.data) ? payload.data : [];
					const selected = new Set(values);
					setApproveChecklist(
						Object.fromEntries(
							QC_CHECKLIST.map((item) => [item, selected.has(item)]),
						),
					);
				} catch {
					// Leave checklist empty if it cannot be loaded.
				}
			})();
		}
	};

	const closeCaseActionDialog = () => {
		setPendingCaseAction(null);
		setCaseActionReason("");
		setHoldReasonSelect("");
		setApproveChecklist({});
		setHoldImagesPending([]);
	};

	const confirmCaseAction = async () => {
		if (!pendingCaseAction) return;
		const actionConfig = CASE_ACTIONS[pendingCaseAction.action];
		let reason = caseActionReason.trim();

		if (pendingCaseAction.action === "approve") {
			const allChecked = QC_CHECKLIST.every((item) => approveChecklist[item]);
			if (!allChecked) {
				toast.error("Please complete all QC checklist items before approving.");
				return;
			}

			setUpdatingId(pendingCaseAction.caseId);
			try {
				const checkedItems = QC_CHECKLIST.filter(
					(item) => approveChecklist[item],
				);
				const res = await fetch(
					`/api/cases/${pendingCaseAction.caseId}/approval-checklist`,
					{
						method: "POST",
						headers: {
							"Content-Type": "application/json",
						},
						body: JSON.stringify({ checkedItems }),
					},
				);
				if (!res.ok) {
					const err = await res.json().catch(() => ({}));
					throw new Error(err.error || "Failed to approve case");
				}

				const { data: updatedCase } = await res.json();
				const skipsClientReview =
					updatedCase?.serviceType === "design_milling";
				// Flow 3 (case-flow-update-plan.md §7.3) auto-advances the case
				// straight to ready_for_milling server-side when its design was
				// committed up front to the same centre — status is no longer
				// internal_qc in that case, so there's nothing left to pick here.
				const needsMillingCentrePick =
					skipsClientReview && updatedCase?.status === "internal_qc";

				toast.success(
					needsMillingCentrePick
						? "QC checklist complete — select a milling centre to continue"
						: skipsClientReview
							? "QC checklist complete — sent to the assigned centre for milling"
							: actionConfig.successMessage,
				);
				refetch();
				if (updatedCase && openCase && openCase.id === pendingCaseAction.caseId) {
					setOpenCase(updatedCase);
				}
				closeCaseActionDialog();
				if (needsMillingCentrePick && updatedCase) {
					setAssignMillingCase(updatedCase);
				}
			} catch (err: unknown) {
				const msg = err instanceof Error ? err.message : "Something went wrong";
				toast.error(msg);
			} finally {
				setUpdatingId(null);
			}
			return;
		} else if (pendingCaseAction.action === "hold") {
			if (!holdReasonSelect) {
				toast.error("Please select a hold reason.");
				return;
			}
			if (holdReasonSelect === "Other (please specify)") {
				if (!reason) {
					toast.error("Please specify your reason for holding the case.");
					return;
				}
			} else {
				reason = holdReasonSelect;
			}
			if (isUploadingHoldImages) {
				toast.error("Please wait for image upload to finish.");
				return;
			}
		} else {
			if (actionConfig.reasonKey && !actionConfig.optionalReason && !reason) {
				toast.error(
					`Please enter a ${actionConfig.reasonLabel?.toLowerCase()}.`,
				);
				return;
			}
		}

		const patch: Record<string, string | number | boolean | null | PendingHoldImage[]> =
			actionConfig.reasonKey && reason
				? { status: actionConfig.status, [actionConfig.reasonKey]: reason }
				: { status: actionConfig.status };
		if (pendingCaseAction.action === "hold" && holdImagesPending.length > 0) {
			patch.holdImages = holdImagesPending;
		}
		if (pendingCaseAction.action === "cancel" && cancelCharge) patch.chargePercent = cancelCharge.percent;
		const updated = await handleUpdate(
			pendingCaseAction.caseId,
			patch,
			actionConfig.successMessage,
		);
		// A cancel that was refused stays open: it may need a charge
		if (updated || pendingCaseAction.action !== "cancel") closeCaseActionDialog();
	};

	// Onboarding Preference forms details
	const clientProfile = openCase
		? clientsData?.find((c) => c.id === openCase.clientId)
		: null;

	const { data: prefFormsData, isLoading: prefFormsLoading } = useQuery<{
		data: PreferenceFormRecord[];
	}>({
		queryKey: ["preference-forms", openCase?.clientId],
		queryFn: async () => {
			const res = await fetch(
				`/api/preference-forms?clientId=${openCase!.clientId}`,
			);
			if (!res.ok) return { data: [] };
			return res.json();
		},
		enabled: !!openCase?.clientId,
		staleTime: 30_000,
	});
	const clientPreferenceForms = prefFormsData?.data ?? [];

	// Design + Milling has no client-approval step, so the Approve dialog's
	// copy needs to say "select a milling centre" instead of "sending to
	// the client" when it's this pending case.
	const pendingApproveIsMilling =
		pendingCaseAction?.action === "approve" &&
		data.data.find((c) => c.id === pendingCaseAction.caseId)?.serviceType ===
			"design_milling";

	return (
		<>
			<div className="space-y-4 animate-fade-in text-xs">
				<div className="flex justify-between items-center">
					<div className="space-y-0.5">
						<h1 className="text-xl font-semibold text-foreground">
							Cases — Review & Allocation
						</h1>
						<p className="text-xs text-muted-foreground">
							Triage incoming cases, allocate to designers and route through QC
						</p>
						{matchCount !== undefined && (
							<p className="text-xs text-muted-foreground">
								{matchCount} match · {filtered.length} shown{hasMore ? " · more available" : ""}
							</p>
						)}
					</div>
					<div className="flex items-center gap-2">
						{dl.selectMode ? (
							<>
								<span className="text-xs font-medium text-muted-foreground whitespace-nowrap">
									{dl.selected.size} selected
								</span>
								<Button
									size="sm"
									className="h-8 text-xs gap-1.5"
									disabled={dl.selected.size === 0}
									onClick={() => setDlDialogOpen(true)}
								>
									<FileArchive className="h-3.5 w-3.5" /> Download
								</Button>
								<label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer whitespace-nowrap">
									<input type="checkbox" checked={hideDownloaded} onChange={(e) => setHideDownloaded(e.target.checked)} />
									Hide downloaded
								</label>
								<Button size="sm" variant="ghost" className="h-8 text-xs" onClick={dl.exit}>
									Cancel
								</Button>
							</>
						) : (
							<Button
								variant="outline"
								size="sm"
								className="h-8 text-xs gap-1.5"
								onClick={() => dl.setSelectMode(true)}
							>
								<FileArchive className="h-3.5 w-3.5" /> Download files
							</Button>
						)}
						<Button
							variant="outline"
							size="sm"
							className="h-8 text-xs gap-1.5"
							onClick={() => {
								const headers = [
									"Case Name",
									"Case #",
									"Client",
									"Category",
									"Type / Restoration",
									"Teeth / Arch Selection",
									"Unit Count",
									"Numbering System",
									"Status",
									"Designer",
									"Due Date",
									"Created At",
								];
								const rows = filtered.map((c) => {
									const client = clientsMap.get(c.clientId);
									const clientName = client?.labName || client?.fullName || client?.email || "—";
									const designer =
										membersMap.get(c.designerId || "")?.fullName ||
										membersMap.get(c.designerId || "")?.email ||
										"—";
									const teeth = extractCaseTeethInfo(
										c.category,
										c.subTypeData as Record<string, unknown>,
									);
									return [
										c.scanFileName || "—",
										c.caseNumber || "—",
										clientName,
										c.category || "—",
										caseTypeSummary(c),
										teeth.selection,
										teeth.unitCount,
										teeth.numberingSystem,
										c.status,
										designer,
										c.dueDate
											? new Date(c.dueDate).toLocaleDateString("en-IN")
											: "—",
										new Date(c.createdAt).toLocaleDateString("en-IN"),
									];
								});
								const date = new Date().toISOString().split("T")[0];
								downloadCSV(headers, rows, `cases-${date}.csv`);
							}}
						>
							<Download className="h-3.5 w-3.5" />
							<span className="hidden md:block">Export</span>
						</Button>
						<Button
							size="sm"
							className="h-8 text-xs bg-emerald-800 text-white hover:bg-emerald-900 flex items-center gap-1.5"
							onClick={() => setIsAddOpen(true)}
						>
							<Plus className="h-3.5 w-3.5" />
							<span className="hidden md:block">Add New Case</span>
						</Button>
					</div>
				</div>

				<Card className="shadow-card border-border/50">
					<CardContent className="p-2.5 space-y-2">
						<div className="flex flex-col lg:flex-row gap-2">
						<div className="relative flex-1">
							<Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
							<Input
								className="pl-8 h-8 text-xs"
								placeholder="Search by case number, category, subtype, client or file name..."
								value={search}
								onChange={(e) => setSearch(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter") applyFilters();
								}}
							/>
						</div>
						<Select value={clientFilter} onValueChange={setClientFilter}>
							<SelectTrigger className="w-full lg:w-48 h-8 text-xs">
								<SelectValue placeholder="All clients" />
							</SelectTrigger>
							<SelectContent className="bg-primary border-primary/50 text-white">
								<SelectItem
									className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
									value="All"
								>
									All clients
								</SelectItem>
								{clientsData?.map((c) => (
									<SelectItem
										className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
										key={c.id}
										value={c.id}
									>
										{c.labName || c.fullName || c.email}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select value={assignedFilter} onValueChange={setAssignedFilter}>
							<SelectTrigger className="w-full lg:w-48 h-8 text-xs">
								<SelectValue placeholder="All users" />
							</SelectTrigger>
							<SelectContent className="bg-primary border-primary/50 text-white">
								<SelectItem
									className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
									value="All"
								>
									All users
								</SelectItem>
								{currentUser && (
									<SelectItem
										className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
										value="mine"
									>
										My Cases
									</SelectItem>
								)}
								{designers.length > 0 && (
									<SelectGroup>
										<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
											Designers
										</SelectLabel>
										{designers.map((d) => (
											<SelectItem
												key={d.id}
												value={d.id}
												className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
											>
												{d.fullName || d.email}
											</SelectItem>
										))}
									</SelectGroup>
								)}
								{designers.length > 0 && qcs.length > 0 && (
									<SelectSeparator className="bg-white/20" />
								)}
								{qcs.length > 0 && (
									<SelectGroup>
										<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
											QC
										</SelectLabel>
										{qcs.map((q) => (
											<SelectItem
												key={q.id}
												value={q.id}
												className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
											>
												{q.fullName || q.email}
											</SelectItem>
										))}
									</SelectGroup>
								)}
							</SelectContent>
						</Select>
						<Select value={statusFilter} onValueChange={setStatusFilter}>
							<SelectTrigger className="w-full lg:w-48 h-8 text-xs">
								<SelectValue placeholder="All statuses" />
							</SelectTrigger>
							<SelectContent className="bg-primary border-primary/50 text-white">
								<SelectItem
									value="All"
									className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
								>
									All Statuses
								</SelectItem>
								<SelectGroup>
									<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
										Stages (as on the dashboard)
									</SelectLabel>
									{STAFF_STATUS_FILTERS.map((o) => (
										<SelectItem
											key={o.key}
											value={GROUP_PREFIX + o.key}
											className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
										>
											{o.label}
										</SelectItem>
									))}
								</SelectGroup>
								<SelectSeparator className="bg-white/20" />
								<SelectGroup>
									<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
										Single status
									</SelectLabel>
									{statusFilters.filter((status) => status !== "All").map((status) => (
										<SelectItem
											key={status}
											value={status}
											className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
										>
											{STATUS_LABELS[status] || status}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
						<Select value={serviceTypeFilter} onValueChange={setServiceTypeFilter}>
							<SelectTrigger className="w-full lg:w-48 h-8 text-xs">
								<SelectValue placeholder="All services" />
							</SelectTrigger>
							<SelectContent className="bg-primary border-primary/50 text-white">
								<SelectItem value="All" className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs">
									All Services
								</SelectItem>
								<SelectItem value="design_only" className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs">
									Design Only
								</SelectItem>
								<SelectItem value="design_milling" className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs">
									Design + Milling
								</SelectItem>
								<SelectItem value="milling_only" className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs">
									Milling Only
								</SelectItem>
							</SelectContent>
						</Select>
						</div>
						{/* Date range + actions — below every other filter */}
						<div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-border/50">
							<span className="text-[11px] font-medium text-muted-foreground">Date range</span>
							<Input
								type="date"
								aria-label="From date"
								value={from}
								onChange={(e) => setFrom(e.target.value)}
								className="w-full sm:w-36 h-8 text-xs"
								title="Start date"
							/>
							<Input
								type="date"
								aria-label="To date"
								value={to}
								onChange={(e) => setTo(e.target.value)}
								className="w-full sm:w-36 h-8 text-xs"
								title="End date"
							/>
							{since && (
								<span className="inline-flex items-center gap-1 h-7 rounded-full bg-primary/10 text-primary px-2.5 text-[11px] font-medium">
									{describeSince(since)}
									<button type="button" aria-label="Remove this date filter" className="rounded-full hover:bg-primary/20 p-0.5" onClick={clearSince} disabled={isFetching}>
										<X className="h-3 w-3" />
									</button>
								</span>
							)}
							<div className="flex gap-2 sm:ml-auto">
								<Button
									size="sm"
									variant="secondary"
									className="h-8 text-xs"
									onClick={() => applyFilters()}
								>
									Apply
								</Button>
								<Button
									size="sm"
									className="h-8 text-xs gap-1.5"
									onClick={() => runFetch()}
									disabled={isFetching}
								>
									{isFetching ? (
										<RefreshCw className="h-3.5 w-3.5 animate-spin" />
									) : (
										<Search className="h-3.5 w-3.5" />
									)}
									Fetch
								</Button>
								<Button
									variant="outline"
									size="sm"
									className="h-8 text-xs"
									onClick={clearFilters}
									disabled={isFetching}
								>
									Clear
								</Button>
							</div>
						</div>
					</CardContent>
				</Card>

				<UpdatesAvailable show={updatesAvailable && filtersActive} busy={isFetching} onRefresh={refreshFiltered} />

				<Card className="shadow-card border-border/50 overflow-hidden">
					<CardContent className="p-0">
						<div className="overflow-x-auto">
							<table className="w-full text-xs">
								<thead>
									<tr className="border-b border-border bg-muted/30">
										{dl.selectMode && (
											<th className="w-8 px-3.5 py-2">
												<input
													type="checkbox"
													aria-label="Select all loaded cases"
													checked={filtered.filter((c) => !c.internalFilesDownloadedAt).length > 0 && filtered.filter((c) => !c.internalFilesDownloadedAt).slice(0, dl.max).every((c) => dl.selected.has(c.id))}
													onChange={(e) => dl.setAll(e.target.checked ? filtered.filter((c) => !c.internalFilesDownloadedAt).map((c) => c.id) : [])}
													className="h-4 w-4 rounded border-border cursor-pointer"
												/>
											</th>
										)}
										{[
											"Case",
											"Client",
											"Type/Teeth",
											"Status",
											"Designer",
											"Created At",
											"Actions",
										].map((heading) => (
											<th
												key={heading}
												className="text-left px-3.5 py-2 text-xs font-semibold text-muted-foreground"
											>
												{heading}
											</th>
										))}
									</tr>
								</thead>
								<tbody className="divide-y divide-border/50">
									{isLoading ? (
										Array.from({ length: 5 }).map((_, index) => (
											<tr key={index} className="animate-pulse">
												<td className="px-3.5 py-2">
													<div className="h-3.5 bg-muted rounded w-16" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-3.5 bg-muted rounded w-20" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-3.5 bg-muted rounded w-28" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-5.5 bg-muted rounded-full w-20" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-3.5 bg-muted rounded w-20" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-3.5 bg-muted rounded w-12" />
												</td>
												<td className="px-3.5 py-2">
													<div className="h-7 bg-muted rounded w-24" />
												</td>
											</tr>
										))
									) : error ? (
										<tr>
											<td
												colSpan={dl.selectMode ? 8 : 7}
												className="px-3.5 py-8 text-center text-xs text-red-500"
											>
												{(error as Error).message}
											</td>
										</tr>
									) : filtered.length === 0 ? (
										<tr>
											<td
												colSpan={dl.selectMode ? 8 : 7}
												className="px-3.5 py-8 text-center text-xs text-muted-foreground"
											>
												No cases found.
											</td>
										</tr>
									) : (
										(dl.selectMode && hideDownloaded ? filtered.filter((c) => !c.internalFilesDownloadedAt) : filtered).map((caseItem) => {
											const client = clientsMap.get(caseItem.clientId);
											const clientDisplayName =
												client?.labName || client?.fullName || client?.email || "—";
											const restoration = caseTypeSummary(caseItem);
											const teeth = getOrderedTeeth(
												caseItem.category,
												caseItem.subTypeData,
											);
											const toothSystem =
												(caseItem.subTypeData?.toothSystem as string) || "USA";
											const designerName =
												membersMap.get(caseItem.designerId || "")?.fullName ||
												membersMap.get(caseItem.designerId || "")?.email ||
												"—";
											const isMutating = updatingId === caseItem.id;
											const hasUnreadChat = Boolean(caseItem.hasUnreadChat);

											return (
												<tr
													key={caseItem.id}
													className={`transition-colors border-l-2 ${caseItem.status === "on_hold" ? "bg-red-50 hover:bg-red-100/80 border-l-red-500" : caseItem.status === "submitted_to_client" ? "bg-amber-500/[0.04] hover:bg-amber-500/[0.08] border-l-amber-500 font-medium" : "hover:bg-muted/10 border-l-transparent"}`}
												>
													{dl.selectMode && (
														<td className="w-8 px-3.5 py-2">
															<input
																type="checkbox"
																aria-label={`Select case ${caseItem.caseNumber || caseItem.id}`}
																checked={dl.selected.has(caseItem.id)}
																onChange={() => dl.toggle(caseItem.id)}
																className="h-4 w-4 rounded border-border cursor-pointer"
															/>
														</td>
													)}
													<td className="px-3.5 py-2">
														<div className="flex items-center gap-1.5">
															<Link
																href={`/admin/cases/${caseItem.id}`}
																target="_blank"
																rel="noopener noreferrer"
																className="hover:underline cursor-pointer font-semibold text-xs text-black"
															>
																{caseItem.caseNumber || caseItem.id}
															</Link>
															{caseItem.clientOutputDownloadedAt && (
															<span
																className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700"
																title={`Output downloaded by the lab on ${new Date(caseItem.clientOutputDownloadedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}${caseItem.clientOutputDownloadedBy ? ` by ${caseItem.clientOutputDownloadedBy}` : ""}`}
															>
																Downloaded by lab
															</span>
														)}
														</div>
													</td>
													<td className="px-3.5 py-2 text-[11px] text-black font-semibold">
														{clientDisplayName} <br />{" "}
														<span className="font-normal text-muted-foreground">
															{removeExtensionFromString(
																caseItem?.scanFileName || "—",
															)}
														</span>
													</td>
													<td className="px-3.5 py-2">
														<p className="font-semibold text-[11px] text-black">
															{restoration || "—"}
														</p>
														{hasImplantTeeth(caseItem.category) ? (
															<div className="text-[10px] text-muted-foreground mt-0.5">
																<span>
																	Imp:{" "}
																	{teeth.length ? `#${teeth.join(", #")}` : "—"}
																</span>
																{(() => {
																	const cbTeeth =
																		(caseItem.subTypeData
																			?.crownBridgeTeeth as number[]) || [];
																	return (
																		cbTeeth.length > 0 && (
																			<span className="ml-2">
																				| C&B: #{cbTeeth.join(", #")}
																			</span>
																		)
																	);
																})()}
															</div>
														) : (
															<p className="text-[10px] text-muted-foreground mt-0.5">
																{caseItem.category} ·{" "}
																{teeth.length
																	? `#${teeth.join(", #")} (${toothSystem === "USA" ? "Universal" : toothSystem})`
																	: "—"}
															</p>
														)}
													</td>
													<td className="px-3.5 py-2">
														<div className="scale-90 origin-left flex items-center gap-1.5">
															<StatusBadge
																status={caseItem.status}
																role="internal"
																serviceType={caseItem.serviceType ?? "design_only"}
															/>
															{(caseItem.serviceType === "design_milling" || caseItem.serviceType === "milling_only") && (
																<span title={caseItem.serviceType === "milling_only" ? "Milling Only" : "Design + Milling"} className="inline-flex items-center justify-center h-4 w-4 rounded-full bg-primary/10 text-primary shrink-0">
																	<Factory className="h-2.5 w-2.5" />
																</span>
															)}
														</div>
														{(caseItem.serviceType === "design_milling" || caseItem.serviceType === "milling_only") && millingByCaseId.get(caseItem.id)?.millingCenterName && (
															<p className="text-[10px] text-muted-foreground mt-1">
																→ {millingByCaseId.get(caseItem.id)?.millingCenterName}
																{caseItem.status === "ready_for_milling" && millingByCaseId.get(caseItem.id)?.waiting ? " (not accepted yet)" : ""}
															</p>
														)}
													</td>
													<td className="px-3.5 py-2 text-[11px] text-muted-foreground">
														{designerName}
													</td>
													<td className="px-3.5 py-2 text-[10px] text-muted-foreground whitespace-nowrap">
														{new Date(caseItem.createdAt).toLocaleDateString()}
													</td>
													<td className="px-3.5 py-2">
														<div className="flex gap-1.5 items-center flex-wrap">
															{/* 1. Admin and QC Lead actions */}
															{(currentUser?.role === "admin" ||
																currentUser?.role === "qc") && (
																<>
																	{caseItem.status === "scan_received" && (
																		<>
																			<Button
																				size="sm"
																				variant="outline"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "scan_verified" },
																						`Scan validated · ready for allocation`,
																					)
																				}
																				title="Validate scan"
																				className="h-7 text-[10px] px-2.5"
																			>
																				<ShieldCheck className="h-3 w-3 mr-0.5" />
																				Validate
																			</Button>
																			{caseItem.serviceType !== "milling_only" &&
																				caseItem.designSource !== "partner" && (
																				<AllocateMenu
																					designers={designers}
																					qcs={qcs}
																					disabled={isMutating}
																					onPick={(dId) =>
																						handleUpdate(
																							caseItem.id,
																							{ designerId: dId },
																							`Allocated designer to case`,
																						)
																					}
																				/>
																			)}
																			{caseItem.designSource === "partner" && (
																				<span className="inline-flex items-center gap-1 h-7 px-2 text-[10px] rounded-md bg-violet-50 text-violet-700 border border-violet-200 font-semibold">
																					<Factory className="h-3 w-3" />
																					{millingByCaseId.get(caseItem.id)
																						?.designCenterName ?? "Design Partner"}
																				</span>
																			)}
																		</>
																	)}

																	{caseItem.status === "scan_not_verified" &&
																		caseItem.serviceType !== "milling_only" &&
																		caseItem.designSource !== "partner" && (
																		<AllocateMenu
																			designers={designers}
																			qcs={qcs}
																			disabled={isMutating}
																			onPick={(dId) =>
																				handleUpdate(
																					caseItem.id,
																					{ designerId: dId },
																					`Allocated designer to case`,
																				)
																			}
																		/>
																	)}

																	{(caseItem.status === "scan_verified" ||
																		caseItem.status ===
																			"allocated_to_designer" ||
																		caseItem.status === "in_progress") &&
																		caseItem.serviceType !== "milling_only" && (
																		<>
																			{caseItem.designSource === "partner" ? (
																				<span className="inline-flex items-center gap-1 h-7 px-2 text-[10px] rounded-md bg-violet-50 text-violet-700 border border-violet-200 font-semibold">
																					<Factory className="h-3 w-3" />
																					{millingByCaseId.get(caseItem.id)
																						?.designCenterName ?? "Design Partner"}
																				</span>
																			) : !caseItem.designerId ? (
																				<>
																					<AllocateMenu
																						designers={designers}
																						qcs={qcs}
																						disabled={isMutating}
																						onPick={(dId) =>
																							handleUpdate(
																								caseItem.id,
																								{ designerId: dId },
																								`Allocated designer to case`,
																							)
																						}
																					/>
																					{caseItem.status === "scan_verified" &&
																						(currentUser?.role === "admin" ||
																							currentUser?.role === "qc") && (
																							<Button
																								size="sm"
																								variant="outline"
																								disabled={isMutating}
																								onClick={() =>
																									setAssignDesignPartnerCase(caseItem)
																								}
																								className="h-7 text-[10px] px-2.5"
																							>
																								<Factory className="h-3 w-3 mr-0.5" />
																								Design Partner
																							</Button>
																						)}
																				</>
																			) : (
																				<>
																					{!caseItem.qcId ? (
																						<Button
																							size="sm"
																							variant="outline"
																							disabled={isMutating}
																							onClick={() =>
																								setAssignQcCaseId(caseItem.id)
																							}
																							className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm font-bold"
																						>
																							<UserPlus className="h-3 w-3 mr-0.5" />{" "}
																							Assign QC
																						</Button>
																					) : caseItem.outputFile ? (
																						<Button
																							size="sm"
																							variant="outline"
																							disabled={isMutating}
																							onClick={() =>
																								handleUpdate(
																									caseItem.id,
																									{ status: "internal_qc" },
																									`Submitted case to Internal QC`,
																								)
																							}
																							className="h-7 text-[10px] px-2.5 bg-primary border-primary/50 text-white font-bold hover:bg-zinc-800"
																						>
																							<ClipboardCheck className="h-3 w-3 mr-0.5" />{" "}
																							Send to QC
																						</Button>
																					) : (
																						<span className="text-[10px] text-amber-600/80 italic font-medium px-1">
																							Awaiting design upload
																						</span>
																					)}
																				</>
																			)}
																		</>
																	)}

																	{caseItem.status === "internal_qc" && (
																		<div className="flex flex-wrap gap-1 items-center">
																			<Button
																				size="sm"
																				disabled={
																					isMutating || !!pendingCaseAction
																				}
																				onClick={(e) => {
																					e.stopPropagation();
																					openCaseActionDialog(
																						caseItem.id,
																						"approve",
																						caseItem.caseNumber,
																					);
																				}}
																				className="h-7 text-[10px] px-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all"
																			>
																				✓ Approve
																			</Button>
																			<Button
																				size="sm"
																				variant="destructive"
																				disabled={
																					isMutating || !!pendingCaseAction
																				}
																				onClick={(e) => {
																					e.stopPropagation();
																					openCaseActionDialog(
																						caseItem.id,
																						"reject",
																						caseItem.caseNumber,
																					);
																				}}
																				className="h-7 text-[10px] px-2 font-bold bg-red-600 hover:bg-red-700 shadow-sm transition-all"
																			>
																				✗ Reject
																			</Button>
																			<Button
																				size="sm"
																				disabled={
																					isMutating || !!pendingCaseAction
																				}
																				onClick={(e) => {
																					e.stopPropagation();
																					openCaseActionDialog(
																						caseItem.id,
																						"feedback",
																						caseItem.caseNumber,
																					);
																				}}
																				className="h-7 text-[10px] px-2 font-bold bg-amber-500 hover:bg-amber-600 text-white shadow-sm transition-all"
																			>
																				💬 Feedback
																			</Button>
																		</div>
																	)}

																	{caseItem.status === "client_feedback" && (
																		<>
																			<Button
																				size="sm"
																				variant="outline"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "in_progress" },
																						`Sent case back to design`,
																					)
																				}
																				className="h-7 text-[10px] px-2"
																			>
																				Back to designer
																			</Button>
																			{/* No "Re-assign Design Partner" here — a rejected/feedback
																				case always goes back to the SAME centre (they get their
																				own "Resume Design"/"Apply Feedback" action in their
																				portal); admin/QC may still switch it to an internal
																				designer, which needs the withdraw-aware handler below. */}
																			{caseItem.serviceType !== "milling_only" && (
																				<AllocateMenu
																					designers={designers}
																					qcs={qcs}
																					disabled={isMutating}
																					label="Re-allocate"
																					onPick={(mId, role) => {
																						if (role === "qc") {
																							handleUpdate(caseItem.id, { qcId: mId }, `Re-allocated QC lead to case`);
																						} else if (caseItem.designSource === "partner") {
																							handleWithdrawToInternal(caseItem.id, mId, "in_progress", "Reassigned to internal designer");
																						} else {
																							handleUpdate(caseItem.id, { designerId: mId, status: "in_progress" }, `Re-allocated designer to case`);
																						}
																					}}
																				/>
																			)}
																		</>
																	)}
																	{caseItem.status === "client_reject" && (
																		<>
																			{caseItem.serviceType !== "milling_only" && (
																				<AllocateMenu
																					designers={designers}
																					qcs={qcs}
																					disabled={isMutating}
																					label="Re-allocate"
																					onPick={(mId, role) => {
																						if (role === "qc") {
																							handleUpdate(caseItem.id, { qcId: mId }, `Re-allocated QC lead to rejected case`);
																						} else if (caseItem.designSource === "partner") {
																							handleWithdrawToInternal(caseItem.id, mId, "allocated_to_designer", "Reassigned to internal designer");
																						} else {
																							handleUpdate(caseItem.id, { designerId: mId, status: "allocated_to_designer" }, `Re-allocated designer to rejected case`);
																						}
																					}}
																				/>
																			)}
																		</>
																	)}
																	{caseItem.status === "on_hold" && (
																		<>
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "scan_received" },
																						`Case resumed to active queue`,
																					)
																				}
																				className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all"
																			>
																				<RefreshCw className="h-3 w-3 mr-0.5" />{" "}
																				Resume Case
																			</Button>
																			{/* On Hold is a deliberate pause, so - unlike client_reject/
																			   client_feedback - admin/QC may freely pick a different design
																			   partner here too, not just switch to internal. */}
																			{caseItem.serviceType !== "milling_only" && (
																				<AllocateMenu
																					designers={designers}
																					qcs={qcs}
																					disabled={isMutating}
																					label="Re-allocate"
																					onPick={(mId, role) => {
																						if (role === "qc") {
																							handleUpdate(caseItem.id, { qcId: mId }, `Re-allocated QC lead to on-hold case`);
																						} else if (caseItem.designSource === "partner") {
																							handleWithdrawToInternal(caseItem.id, mId, undefined, "Reassigned to internal designer");
																						} else {
																							handleUpdate(caseItem.id, { designerId: mId }, `Allocated designer to on-hold case`);
																						}
																					}}
																				/>
																			)}
																			{caseItem.serviceType !== "milling_only" &&
																				(currentUser?.role === "admin" ||
																					currentUser?.role === "qc") && (
																					<Button
																						size="sm"
																						variant="outline"
																						disabled={isMutating}
																						onClick={() => setAssignDesignPartnerCase(caseItem)}
																						className="h-7 text-[10px] px-2.5"
																					>
																						<Factory className="h-3 w-3 mr-0.5" />
																						{caseItem.designSource === "partner"
																							? "Re-assign Design Partner"
																							: "Design Partner"}
																					</Button>
																				)}
																		</>
																	)}
																</>
															)}

															{/* 2. Designer actions */}
															{currentUser?.role === "designer" && (
																<>
																	{/* If case is on hold, show Resume */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "on_hold" && (
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "scan_received" },
																						"Case resumed to active queue",
																					)
																				}
																				className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all"
																			>
																				<RefreshCw className="h-3 w-3 mr-0.5" />{" "}
																				Resume Case
																			</Button>
																		)}

																	{/* If case has client feedback, show Apply Feedback */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "client_feedback" && (
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "in_progress" },
																						"Restarted design to apply feedback",
																					)
																				}
																				className="h-7 text-[10px] px-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-sm"
																			>
																				Apply Feedback
																			</Button>
																		)}

																	{/* Step 1: Validate (if scan received and no designer is allocated yet) */}
																	{!caseItem.designerId &&
																		caseItem.status === "scan_received" && (
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "scan_verified" },
																						"Scan validated · ready for allocation",
																					)
																				}
																				className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all"
																			>
																				<ShieldCheck className="h-3 w-3 mr-0.5" />{" "}
																				Validate
																			</Button>
																		)}

																	{/* Step 2: Allocate to Self (if scan is verified and no designer is allocated yet) */}
																	{!caseItem.designerId &&
																		caseItem.status === "scan_verified" && (
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ designerId: currentUser.id },
																						"Allocated case to yourself",
																					)
																				}
																				className="h-7 text-[10px] px-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all inline-flex items-center gap-1 whitespace-nowrap shrink-0"
																			>
																				<UserPlus className="h-3 w-3 shrink-0" />
																				<span>Allocate to Self</span>
																			</Button>
																		)}

																	{/* Step 3: Start Work — requires validation done and designer assigned */}
																	{caseItem.designerId === currentUser?.id &&
																		(caseItem.status === "scan_verified" ||
																			caseItem.status ===
																				"allocated_to_designer") && (
																			<Button
																				size="sm"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "in_progress" },
																						"Started design work",
																					)
																				}
																				className="h-7 text-[10px] px-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold shadow-sm"
																			>
																				Start Work
																			</Button>
																		)}

																	{/* Step 4: Upload Design (if in progress and no design files are uploaded yet) */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "in_progress" &&
																		!caseItem.outputFile && (
																			<Button
																				size="sm"
																				variant="outline"
																				disabled={isMutating}
																				onClick={() =>
																					toast.info(
																						"Please use your main /cases queue dashboard to upload design files.",
																					)
																				}
																				className="h-7 text-[10px] px-2.5 bg-primary border-primary/50 text-white font-bold hover:bg-zinc-800"
																			>
																				<Upload className="h-3 w-3 mr-0.5" />{" "}
																				Upload Design
																			</Button>
																		)}

																	{/* Step 5a: Assign QC (if in progress, design is uploaded, and no QC assigned yet) */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "in_progress" &&
																		caseItem.outputFile &&
																		!caseItem.qcId && (
																			<Button
																				size="sm"
																				variant="outline"
																				disabled={isMutating}
																				onClick={() =>
																					setAssignQcCaseId(caseItem.id)
																				}
																				className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm font-bold"
																			>
																				<UserPlus className="h-3 w-3 mr-0.5" />{" "}
																				Assign QC
																			</Button>
																		)}

																	{/* Step 5b: Send to QC (if in progress, design is uploaded, and QC is assigned) */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "in_progress" &&
																		caseItem.outputFile &&
																		caseItem.qcId && (
																			<Button
																				size="sm"
																				variant="outline"
																				disabled={isMutating}
																				onClick={() =>
																					handleUpdate(
																						caseItem.id,
																						{ status: "internal_qc" },
																						"Submitted case to Internal QC",
																					)
																				}
																				className="h-7 text-[10px] px-2.5 bg-primary border-primary/50 text-white font-bold hover:bg-zinc-800"
																			>
																				<ClipboardCheck className="h-3 w-3 mr-0.5" />{" "}
																				Send to QC
																			</Button>
																		)}

																	{/* If in internal_qc review, show status */}
																	{caseItem.designerId === currentUser?.id &&
																		caseItem.status === "internal_qc" && (
																			<span className="text-[10px] text-amber-600 italic px-1">
																				In QC Review
																			</span>
																		)}
																</>
															)}

															{/* 3b. Change requested actions for admin/qc */}
															{caseItem.status === "change_requested" &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc") && (
																	<div className="flex gap-1.5">
																		<Button
																			size="sm"
																			disabled={isMutating}
																			onClick={() =>
																				handleUpdate(
																					caseItem.id,
																					{ status: "client_feedback" },
																					"Accepted change request",
																				)
																			}
																			className="h-7 text-[10px] px-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold shadow-sm transition-all"
																		>
																			Accept Request
																		</Button>
																		<Button
																			size="sm"
																			variant="outline"
																			disabled={isMutating}
																			onClick={() =>
																				handleUpdate(
																					caseItem.id,
																					{ status: "submitted_to_client" },
																					"Declined change request",
																				)
																			}
																			className="h-7 text-[10px] px-2.5 text-red-600 border-red-200 hover:bg-red-50 font-bold shadow-sm"
																		>
																			Decline Request
																		</Button>
																	</div>
																)}

															{/* Hold — available to admin/QC at any stage, or the assigned designer, other than on_hold/approved/delivered */}
															{!(["on_hold", "approved", "delivered", "cancelled"] as string[]).includes(caseItem.status) &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc" ||
																	caseItem.designerId === currentUser?.id) && (
																<Button
																	size="sm"
																	disabled={isMutating || !!pendingCaseAction}
																	onClick={(e) => {
																		e.stopPropagation();
																		openCaseActionDialog(
																			caseItem.id,
																			"hold",
																			caseItem.caseNumber,
																			caseItem.clientId,
																		);
																	}}
																	className="h-7 text-[10px] px-2 font-bold bg-gray-500 hover:bg-gray-600 text-white shadow-sm transition-all"
																>
																	<PauseCircle className="h-3 w-3 mr-0.5" /> Hold
																</Button>
															)}

															{/* Cancel — admin only, any stage short of a terminal outcome */}
															{currentUser?.role === "admin" &&
																canAdminCancelCase(caseItem.status) && (
																<Button
																	size="sm"
																	disabled={isMutating || !!pendingCaseAction}
																	onClick={(e) => {
																		e.stopPropagation();
																		openCaseActionDialog(
																			caseItem.id,
																			"cancel",
																			caseItem.caseNumber,
																		);
																	}}
																	className="h-7 text-[10px] px-2 font-bold bg-red-600 hover:bg-red-700 text-white shadow-sm transition-all"
																>
																	<Ban className="h-3 w-3 mr-0.5" /> Cancel
																</Button>
															)}

															{/* Undo — one-step safety net for accidental status changes */}
															{caseItem.status === "internal_qc" &&
																caseItem.designerId === currentUser?.id && (
																	<Button
																		size="sm"
																		variant="outline"
																		disabled={isMutating}
																		onClick={() =>
																			handleUpdate(
																				caseItem.id,
																				{ status: "in_progress" },
																				"Reverted to In Progress",
																			)
																		}
																		className="h-7 text-[10px] px-2.5 font-bold text-amber-700 border-amber-300 hover:bg-amber-50 shadow-sm transition-all"
																	>
																		<Undo2 className="h-3 w-3 mr-0.5" /> Undo
																	</Button>
																)}
															{caseItem.status === "submitted_to_client" &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc" ||
																	caseItem.designerId === currentUser?.id) && (
																	<Button
																		size="sm"
																		variant="outline"
																		disabled={isMutating}
																		onClick={() =>
																			handleUpdate(
																				caseItem.id,
																				{ status: "internal_qc" },
																				"Reverted to Internal QC",
																			)
																		}
																		className="h-7 text-[10px] px-2.5 font-bold text-amber-700 border-amber-300 hover:bg-amber-50 shadow-sm transition-all"
																	>
																		<Undo2 className="h-3 w-3 mr-0.5" /> Undo
																	</Button>
																)}

															{/* 3. Awaiting client status display (visible to admin/qc, and designer if assigned) */}
															{caseItem.status === "submitted_to_client" &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc" ||
																	caseItem.designerId === currentUser?.id) && (
																	<span className="text-[10px] text-muted-foreground italic px-1">
																		awaiting client…
																	</span>
																)}

															{/* 4. Completed status display (visible to admin/qc, and designer if assigned) */}
															{(caseItem.status === "approved" ||
																caseItem.status === "delivered") &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc" ||
																	caseItem.designerId === currentUser?.id) && (
																	<span className="text-[10px] text-green-600 font-bold px-1">
																		Completed
																	</span>
																)}

															{((caseItem.status === "internal_qc" && caseItem.serviceType === "design_milling") ||
																(caseItem.status === "scan_verified" && caseItem.serviceType === "milling_only")) &&
																(currentUser?.role === "admin" ||
																	currentUser?.role === "qc" ||
																	currentUser?.role === "designer") && (
																	<Button
																		size="sm"
																		variant="outline"
																		onClick={(e) => {
																			e.stopPropagation();
																			setAssignMillingCase(caseItem);
																		}}
																		className="h-7 text-[10px] px-2.5 gap-1"
																	>
																		<Factory className="h-3 w-3" />
																		Select Milling Centre
																	</Button>
																)}

															{shouldShowChatIcon(caseItem, currentUser) &&
																(hasUnreadChat ||
																	(caseItem.todayMessagesCount || 0) > 0) && (
																	<span
																		className="relative inline-flex items-center shrink-0"
																		title={
																			hasUnreadChat
																				? "New Messages"
																				: `${caseItem.todayMessagesCount} messages today`
																		}
																	>
																		<Button
																			size="sm"
																			variant="ghost"
																			onClick={() => setOpenCase(caseItem)}
																			title="Open case · chat & preferences"
																			className="h-4 w-4 p-0"
																		>
																			<MessageSquare
																				className={`h-4 w-4 shrink-0 ${hasUnreadChat ? "text-emerald-500" : "text-slate-400"}`}
																			/>
																		</Button>
																		{hasUnreadChat ? (
																			<span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
																				<span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
																				<span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
																			</span>
																		) : (
																			<span className="absolute -top-1.5 -right-1.5 min-w-3 h-3 px-0.5 flex items-center justify-center rounded-full bg-red-500 text-white text-[8px] font-bold border border-white leading-none">
																				{caseItem.todayMessagesCount}
																			</span>
																		)}
																	</span>
																)}

															{currentUser?.role === "admin" && (
																<Button
																	size="sm"
																	variant="destructive"
																	disabled={isMutating}
																	onClick={(e) => {
																		e.stopPropagation();
																		if (
																			confirm(
																				`Are you sure you want to delete case ${caseItem.caseNumber || caseItem.id}? This will permanently delete the case.`,
																			)
																		) {
																			handleDeleteCase(caseItem.id);
																		}
																	}}
																	title="Delete Case"
																	className="h-7 text-[10px] px-2 bg-red-600/20 hover:bg-red-600 hover:text-white text-red-600 font-bold shadow-sm transition-all active:scale-95 hover:scale-105 shrink-0"
																>
																	<Trash2 className="h-3 w-3 mr-1" />
																</Button>
															)}
														</div>
													</td>
												</tr>
											);
										})
									)}
								</tbody>
							</table>
						</div>
						{!isLoading && hasMore && (
							<div className="p-3 border-t border-border/50 flex justify-center">
								<Button
									variant="outline"
									size="sm"
									className="h-8 text-xs gap-1.5"
									onClick={handleLoadMore}
									disabled={isLoadingMore}
								>
									{isLoadingMore ? (
										<>
											<RefreshCw className="h-3.5 w-3.5 animate-spin mr-1" />
											Loading...
										</>
									) : (
										"Load more cases"
									)}
								</Button>
							</div>
						)}
					</CardContent>
				</Card>
			</div>

			<Dialog open={!!openCase} onOpenChange={(o) => !o && setOpenCase(null)}>
				<DialogContent
					className="sm:max-w-3xl max-h-[90vh] overflow-y-auto text-xs"
					// Esc while editing a chat message cancels the edit, not the whole dialog
					onEscapeKeyDown={(e) => {
						if ((e.target as HTMLElement | null)?.closest?.("[data-chat-editor]")) e.preventDefault()
					}}
				>
					{openCase && (
						<>
							<DialogHeader>
								<DialogTitle className="flex items-center gap-2 text-sm font-bold">
									{openCase.caseNumber || openCase.id} ·{" "}
									{caseTypeSummary(openCase)}
									<div className="scale-90 origin-left">
										<StatusBadge status={openCase.status} role="internal" serviceType={openCase.serviceType ?? "design_only"} />
									</div>
								</DialogTitle>
								<p className="text-[11px] text-muted-foreground">
									{clientProfile?.labName ||
										clientProfile?.fullName ||
										clientProfile?.email ||
										"—"}{" "}
									·{" "}
									{openCase.category} · Due{" "}
									{openCase.dueDate
										? new Date(openCase.dueDate).toLocaleDateString()
										: "—"}
								</p>
							</DialogHeader>

							<Tabs defaultValue="chat" className="mt-2 text-xs">
								<TabsList className="grid w-full grid-cols-3 h-8">
									<TabsTrigger value="chat" className="text-xs h-7">
										<MessageSquare className="h-3.5 w-3.5 mr-1" />
										Chat
									</TabsTrigger>
									<TabsTrigger value="prefs" className="text-xs h-7">
										<FileText className="h-3.5 w-3.5 mr-1" />
										Lab preferences
									</TabsTrigger>
									<TabsTrigger value="details" className="text-xs h-7">
										Details
									</TabsTrigger>
								</TabsList>

								<TabsContent value="chat" className="mt-3">
									<CaseChat
										caseId={openCase.id}
										clientId={openCase.clientId}
										heightClass="h-[400px]"
									/>
								</TabsContent>

								<TabsContent value="prefs" className="mt-3 space-y-2 text-xs">
									{prefFormsLoading && (
										<p className="text-xs text-muted-foreground">
											Loading preference forms…
										</p>
									)}
									{!prefFormsLoading &&
										clientProfile &&
										clientPreferenceForms.length === 0 && (
											<p className="text-xs text-muted-foreground">
												{clientProfile.labName ||
													clientProfile.fullName ||
													clientProfile.email}{" "}
												has
												not added any preference forms yet.
											</p>
										)}
									{!prefFormsLoading &&
										clientPreferenceForms.map((form) => (
											<PreferenceFormCard key={form.id} form={form} />
										))}
									{clientProfile && (
										<div className="p-3 bg-muted/20 border rounded-lg space-y-1">
											<p className="text-xs font-bold text-foreground">
												Lab Details
											</p>
											<p className="text-xs text-muted-foreground">
												Lab Name:{" "}
												<span className="text-foreground font-medium">
													{clientProfile.labName || "—"}
												</span>
											</p>
											<p className="text-xs text-muted-foreground">
												Contact:{" "}
												<span className="text-foreground font-medium">
													{clientProfile.fullName || "—"} ({clientProfile.email}
													)
												</span>
											</p>
											<p className="text-xs text-muted-foreground">
												Status:{" "}
												<span className="text-foreground font-medium">
													{clientProfile.status || "—"}
												</span>
											</p>
										</div>
									)}
								</TabsContent>

								<TabsContent
									value="details"
									className="mt-3 space-y-1.5 text-xs"
								>
									<Row
										k="Designer"
										v={
											membersMap.get(openCase.designerId || "")?.fullName ||
											membersMap.get(openCase.designerId || "")?.email ||
											"Not allocated"
										}
									/>
									<Row
										k="QC Lead"
										v={
											membersMap.get(openCase.qcId || "")?.fullName ||
											membersMap.get(openCase.qcId || "")?.email ||
											"—"
										}
									/>
									{!isModelCategory(openCase.category) && (
										<Row
											k="Model required"
											v={openCase.subTypeData?.modelRequired === "yes" ? "Yes" : "No"}
										/>
									)}
									{isModelCategory(openCase.category) ? (
										getModelDetailRows(openCase.subTypeData).map((row) => (
											<Row key={row.label} k={row.label} v={row.value} />
										))
									) : hasImplantTeeth(openCase.category) ? (
										<>
											<Row
												k="Implant Teeth"
												v={
													((openCase.subTypeData?.teeth as number[]) || [])
														.length
														? `#${((openCase.subTypeData?.teeth as number[]) || []).join(", #")} (${(openCase.subTypeData?.toothSystem as string) || "USA"})`
														: "—"
												}
											/>
											{Array.isArray(openCase.subTypeData?.crownBridgeTeeth) &&
												(openCase.subTypeData.crownBridgeTeeth as number[])
													.length > 0 && (
													<Row
														k="Crown & Bridge Teeth"
														v={`#${(openCase.subTypeData.crownBridgeTeeth as number[]).join(", #")} (${(openCase.subTypeData?.toothSystem as string) || "USA"})`}
													/>
												)}
										</>
									) : (
										<Row
											k="Teeth"
											v={
												((openCase.subTypeData?.teeth as number[]) || []).length
													? `#${((openCase.subTypeData?.teeth as number[]) || []).join(", #")} (${(openCase.subTypeData?.toothSystem as string) || "USA"})`
													: "—"
											}
										/>
									)}
									<Row
										k="Submitted"
										v={new Date(openCase.createdAt).toLocaleString()}
									/>
									<Row
										k="Last update"
										v={new Date(openCase.updatedAt).toLocaleString()}
									/>
									<div className="pt-1.5 border-t border-border mt-2">
										<p className="text-muted-foreground mb-0.5">Notes</p>
										<p className="text-foreground whitespace-pre-wrap">
											{(openCase.subTypeData?.notes as string) || "—"}
										</p>
									</div>
								</TabsContent>
							</Tabs>
						</>
					)}
				</DialogContent>
			</Dialog>

			<Dialog
				open={!!pendingCaseAction}
				onOpenChange={(open) => {
					if (!open) closeCaseActionDialog();
				}}
			>
				<DialogContent className="sm:max-w-[560px] bg-white text-gray-900 shadow-xl text-xs">
					<DialogHeader>
						<DialogTitle className="text-sm font-bold text-gray-900 flex items-center gap-2">
							{pendingCaseAction
								? CASE_ACTIONS[pendingCaseAction.action].title
								: "Case Action"}
						</DialogTitle>
						<p className="text-xs text-gray-700 mt-0.5">
							{pendingCaseAction
								? pendingApproveIsMilling
									? "Complete the QC checklist, then select a milling centre to send this case into production. No client approval is needed for Design + Milling."
									: CASE_ACTIONS[pendingCaseAction.action].description
								: ""}
							{pendingCaseAction?.caseNumber
								? ` Case ${pendingCaseAction.caseNumber}.`
								: ""}
						</p>
					</DialogHeader>
					{pendingCaseAction?.action === "approve" && (
						<div className="grid gap-2.5 py-3 border-t border-b border-gray-200">
							<p className="text-xs font-semibold text-gray-600">
								Quality Checklist
							</p>
							<div className="grid gap-2">
								{QC_CHECKLIST.map((item) => {
									const itemId = `admin-approve-check-${item.replace(/\s+/g, "-").toLowerCase()}`;
									return (
										<label
											key={item}
											htmlFor={itemId}
											className="flex items-start gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-gray-800"
										>
											<input
												id={itemId}
												type="checkbox"
												checked={!!approveChecklist[item]}
												onChange={(e) =>
													setApproveChecklist((current) => ({
														...current,
														[item]: e.target.checked,
													}))
												}
												className="mt-0.5 h-4 w-4 rounded border-gray-300 text-primary focus:ring-primary"
											/>
											<span className="text-xs font-medium leading-5">
												{item}
											</span>
										</label>
									);
								})}
							</div>
						</div>
					)}
					{pendingCaseAction &&
						CASE_ACTIONS[pendingCaseAction.action].reasonKey && (
							<div className="grid gap-2.5 py-3">
								<Label
									htmlFor="admin-case-action-reason"
									className="text-xs font-bold text-gray-700"
								>
									{CASE_ACTIONS[pendingCaseAction.action].reasonLabel}
								</Label>{" "}
								{pendingCaseAction.action === "hold" ? (
									<div className="space-y-2">
										<Select
											value={holdReasonSelect}
											onValueChange={setHoldReasonSelect}
										>
											<SelectTrigger className="w-full h-8 text-xs bg-gray-50 border text-gray-900 focus:ring-primary/80">
												<SelectValue placeholder="Select a hold reason..." />
											</SelectTrigger>
											<SelectContent className="bg-white border text-gray-900 shadow-lg">
												{HOLD_REASONS.map((reason) => (
													<SelectItem
														key={reason}
														value={reason}
														className="hover:bg-gray-100 focus:bg-gray-100 text-xs"
													>
														{reason}
													</SelectItem>
												))}
											</SelectContent>
										</Select>

										{holdReasonSelect === "Other (please specify)" && (
											<Textarea
												id="admin-case-action-reason"
												value={caseActionReason}
												onChange={(e) => setCaseActionReason(e.target.value)}
												placeholder="Please specify other hold reason details..."
												className="min-h-[80px] text-xs bg-gray-100 border text-gray-900 placeholder:text-gray-400 focus-visible:ring-primary/80"
											/>
										)}

										{pendingCaseAction.clientId && (
											<HoldImagesField
												caseId={pendingCaseAction.caseId}
												clientId={pendingCaseAction.clientId}
												value={holdImagesPending}
												onChange={setHoldImagesPending}
												onUploadingChange={setIsUploadingHoldImages}
											/>
										)}
									</div>
								) : (
									<Textarea
										id="admin-case-action-reason"
										value={caseActionReason}
										onChange={(e) => setCaseActionReason(e.target.value)}
										placeholder={`Add ${CASE_ACTIONS[pendingCaseAction.action].reasonLabel?.toLowerCase()}`}
										className="min-h-[100px] text-xs bg-gray-100 border text-gray-900 placeholder:text-gray-400 focus-visible:ring-primary/80"
									/>
								)}
							</div>
						)}
					{pendingCaseAction?.action === "cancel" && cancelCharge && (
						<CancelChargeField value={cancelCharge.percent} onChange={(percent) => setCancelCharge({ percent })} />
					)}
					<div className="flex justify-end gap-2 mt-3">
						<Button
							variant="ghost"
							onClick={closeCaseActionDialog}
							className="text-gray-900 bg-gray-300 font-normal h-8 text-xs px-3"
							disabled={updatingId === pendingCaseAction?.caseId}
						>
							Cancel
						</Button>
						<Button
							disabled={
								updatingId === pendingCaseAction?.caseId ||
								(pendingCaseAction?.action === "cancel" && cancelCharge?.percent === null) ||
								(pendingCaseAction
									? pendingCaseAction.action === "hold"
										? !holdReasonSelect ||
											isUploadingHoldImages ||
											(holdReasonSelect === "Other (please specify)" &&
												!caseActionReason.trim())
										: pendingCaseAction.action === "approve"
											? !QC_CHECKLIST.every((item) => approveChecklist[item])
											: Boolean(
													CASE_ACTIONS[pendingCaseAction.action].reasonKey &&
													!CASE_ACTIONS[pendingCaseAction.action].optionalReason &&
													!caseActionReason.trim(),
												)
									: true)
							}
							onClick={confirmCaseAction}
							className={
								pendingCaseAction?.action === "cancel"
									? "text-white bg-red-600 hover:bg-red-700 font-normal h-8 text-xs px-3"
									: "text-white bg-primary font-normal h-8 text-xs px-3"
							}
						>
							{pendingCaseAction
								? CASE_ACTIONS[pendingCaseAction.action].confirmLabel
								: "Confirm"}
						</Button>
					</div>
				</DialogContent>
			</Dialog>

			<Dialog
				open={!!assignQcCaseId}
				onOpenChange={(o) => {
					if (!o) {
						setAssignQcCaseId(null);
						setSelectedQcId("");
					}
				}}
			>
				<DialogContent className="sm:max-w-[425px] bg-primary border-primary/50 text-white shadow-xl text-xs">
					<DialogHeader>
						<DialogTitle className="text-sm font-bold text-white flex items-center gap-1.5">
							<ShieldCheck className="h-4 w-4 text-emerald-500" /> Assign QC
							Lead
						</DialogTitle>
						<p className="text-[11px] text-zinc-300 mt-0.5">
							Select an active Quality Control team member to allocate to this
							case and transition it to QC review.
						</p>
					</DialogHeader>
					<div className="grid gap-3 py-3">
						<div className="grid gap-1">
							<label
								htmlFor="qc-select"
								className="text-xs font-bold text-zinc-200"
							>
								QC Member
							</label>
							<Select value={selectedQcId} onValueChange={setSelectedQcId}>
								<SelectTrigger
									id="qc-select"
									className="bg-primary/80 border-primary-50/50 text-white focus:bg-emerald-600 focus:text-white h-8 text-xs"
								>
									<SelectValue placeholder="Select QC Lead" />
								</SelectTrigger>
								<SelectContent className="bg-primary border-primary-50/50 text-white">
									{qcs.map((qc) => (
										<SelectItem
											key={qc.id}
											value={qc.id}
											className="text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
										>
											{qc.fullName || qc.email}
										</SelectItem>
									))}
									{qcs.length === 0 && (
										<p className="text-xs p-2 text-zinc-400">
											No active QC leads found.
										</p>
									)}
								</SelectContent>
							</Select>
						</div>
					</div>
					<div className="flex justify-end gap-2 mt-3">
						<Button
							variant="ghost"
							onClick={() => {
								setAssignQcCaseId(null);
								setSelectedQcId("");
							}}
							className="text-white hover:bg-zinc-800 h-8 text-xs px-3"
						>
							Cancel
						</Button>
						<Button
							disabled={!selectedQcId || updatingId === assignQcCaseId}
							onClick={async () => {
								if (!assignQcCaseId || !selectedQcId) return;
								await handleUpdate(
									assignQcCaseId,
									{ qcId: selectedQcId, status: "internal_qc" },
									"Successfully assigned QC lead and transitioned case status to Internal QC",
								);
								setAssignQcCaseId(null);
								setSelectedQcId("");
							}}
							className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold h-8 text-xs px-3"
						>
							Assign & Transition
						</Button>
					</div>
				</DialogContent>
			</Dialog>

			<AddCaseDialog
				open={isAddOpen}
				onOpenChange={setIsAddOpen}
				role="admin"
				clients={clientsData}
				onSuccess={() => {
					refetch();
				}}
			/>

			{assignMillingCase && (
				<AssignMillingCenterDialog
					caseId={assignMillingCase.id}
					caseNumber={assignMillingCase.caseNumber}
					open={!!assignMillingCase}
					onOpenChange={(o) => !o && setAssignMillingCase(null)}
				/>
			)}

			{assignDesignPartnerCase && (
				<AssignDesignPartnerDialog
					caseId={assignDesignPartnerCase.id}
					caseNumber={assignDesignPartnerCase.caseNumber}
					serviceType={assignDesignPartnerCase.serviceType ?? "design_only"}
					qcs={qcs}
					open={!!assignDesignPartnerCase}
					onOpenChange={(o) => !o && setAssignDesignPartnerCase(null)}
					onAssigned={() => {
						refetch();
						setAssignDesignPartnerCase(null);
					}}
				/>
			)}
			<BulkDownloadDialog
				open={dlDialogOpen}
				onOpenChange={setDlDialogOpen}
				scope="internal_files"
				caseIds={Array.from(dl.selected)}
				onStarted={dl.exit}
				canReset
			/>
		</>
	);
}

const Row = React.memo(function Row({ k, v }: { k: string; v: string }) {
	return (
		<div className="flex justify-between gap-3 py-1 border-b border-border/40 last:border-0 text-xs">
			<span className="text-muted-foreground">{k}</span>
			<span className="text-foreground font-medium text-right">{v}</span>
		</div>
	);
});

const AllocateMenu = React.memo(function AllocateMenu({
	designers,
	qcs,
	onPick,
	disabled,
	label = "Allocate",
}: {
	designers: MemberRecord[];
	qcs: MemberRecord[];
	onPick: (memberId: string, role: "designer" | "qc") => void;
	disabled?: boolean;
	label?: string;
}) {
	const hasAny = designers.length > 0 || qcs.length > 0;
	return (
		<Select
			onValueChange={(val) => {
				if (!val || val === "none") return;
				const isQc = qcs.some((q) => q.id === val);
				onPick(val, isQc ? "qc" : "designer");
			}}
			disabled={disabled}
		>
			<SelectTrigger className="h-7 text-[10px] w-auto min-w-[95px] max-w-[130px] border-border/80 bg-white px-2 py-0.5 font-semibold text-zinc-800 shadow-sm hover:bg-slate-50 rounded-md inline-flex items-center justify-between gap-1 whitespace-nowrap shrink-0 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:shrink-0 [&>span]:line-clamp-none [&>span]:inline-flex [&>span]:items-center [&>span]:gap-1 [&>span]:whitespace-nowrap">
				<span className="inline-flex items-center gap-1 whitespace-nowrap shrink-0 text-zinc-800">
					<UserPlus className="h-3 w-3 shrink-0" />
					<span className="truncate">{label}</span>
				</span>
			</SelectTrigger>
			<SelectContent className="bg-primary border-primary/50 text-white">
				{!hasAny && (
					<SelectItem
						value="none"
						disabled
						className="bg-primary text-white/50 cursor-not-allowed text-xs"
					>
						No active members
					</SelectItem>
				)}
				{designers.length > 0 && (
					<SelectGroup>
						<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
							Designers
						</SelectLabel>
						{designers.map((d) => (
							<SelectItem
								key={d.id}
								value={d.id}
								className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
							>
								{d.fullName || d.email}
							</SelectItem>
						))}
					</SelectGroup>
				)}
				{designers.length > 0 && qcs.length > 0 && (
					<SelectSeparator className="bg-white/20" />
				)}
				{qcs.length > 0 && (
					<SelectGroup>
						<SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">
							QC
						</SelectLabel>
						{qcs.map((q) => (
							<SelectItem
								key={q.id}
								value={q.id}
								className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer text-xs"
							>
								{q.fullName || q.email}
							</SelectItem>
						))}
					</SelectGroup>
				)}
			</SelectContent>
		</Select>
	);
});

const PreferenceFormCard = React.memo(function PreferenceFormCard({
	form,
}: {
	form: PreferenceFormRecord;
}) {
	const p = form.payload;

	const sections: { label: string; lines: string[] }[] = [];

	if (p.occlusion?.defaultValues || p.occlusion?.comments) {
		const lines: string[] = [];
		if (p.occlusion.defaultValues)
			lines.push(`Default: ${p.occlusion.defaultValues}`);
		if (p.occlusion.comments) lines.push(`Notes: ${p.occlusion.comments}`);
		sections.push({ label: "Occlusion", lines });
	}

	if (p.proximalContacts?.defaultValues || p.proximalContacts?.comments) {
		const lines: string[] = [];
		if (p.proximalContacts.defaultValues)
			lines.push(`Default: ${p.proximalContacts.defaultValues}`);
		if (p.proximalContacts.comments)
			lines.push(`Notes: ${p.proximalContacts.comments}`);
		sections.push({ label: "Proximal Contacts", lines });
	}

	if (
		p.distalMostCrownContact?.defaultValues ||
		p.distalMostCrownContact?.comments
	) {
		const lines: string[] = [];
		if (p.distalMostCrownContact.defaultValues)
			lines.push(`Default: ${p.distalMostCrownContact.defaultValues}`);
		if (p.distalMostCrownContact.comments)
			lines.push(`Notes: ${p.distalMostCrownContact.comments}`);
		sections.push({ label: "Distal-Most Crown Contact", lines });
	}

	if (p.anatomy?.option || p.anatomy?.comments) {
		const lines: string[] = [];
		if (p.anatomy.option) lines.push(`Option: ${p.anatomy.option}`);
		if (p.anatomy.comments) lines.push(`Notes: ${p.anatomy.comments}`);
		sections.push({ label: "Anatomy", lines });
	}

	if (
		p.smileLibrary?.option ||
		p.smileLibrary?.libraryName ||
		p.smileLibrary?.comments
	) {
		const lines: string[] = [];
		if (p.smileLibrary.option) lines.push(`Option: ${p.smileLibrary.option}`);
		if (p.smileLibrary.libraryName)
			lines.push(`Library: ${p.smileLibrary.libraryName}`);
		if (p.smileLibrary.comments)
			lines.push(`Notes: ${p.smileLibrary.comments}`);
		sections.push({ label: "Smile Library", lines });
	}

	if (p.ponticType?.option || p.ponticType?.comments) {
		const lines: string[] = [];
		if (p.ponticType.option) lines.push(`Option: ${p.ponticType.option}`);
		if (p.ponticType.comments) lines.push(`Notes: ${p.ponticType.comments}`);
		sections.push({ label: "Pontic Type", lines });
	}

	if (
		p.ponticDistanceFromTissue?.option ||
		p.ponticDistanceFromTissue?.distanceMm ||
		p.ponticDistanceFromTissue?.comments
	) {
		const lines: string[] = [];
		if (p.ponticDistanceFromTissue.option)
			lines.push(`Option: ${p.ponticDistanceFromTissue.option}`);
		if (p.ponticDistanceFromTissue.distanceMm)
			lines.push(`Distance: ${p.ponticDistanceFromTissue.distanceMm} mm`);
		if (p.ponticDistanceFromTissue.comments)
			lines.push(`Notes: ${p.ponticDistanceFromTissue.comments}`);
		sections.push({ label: "Pontic Distance from Tissue", lines });
	}

	if (p.matchMarginalRidge?.option || p.matchMarginalRidge?.comments) {
		const lines: string[] = [];
		if (p.matchMarginalRidge.option)
			lines.push(`Option: ${p.matchMarginalRidge.option}`);
		if (p.matchMarginalRidge.comments)
			lines.push(`Notes: ${p.matchMarginalRidge.comments}`);
		sections.push({ label: "Match Marginal Ridge", lines });
	}

	return (
		<Card className="shadow-card">
			<CardContent className="p-3 space-y-2">
				<div className="flex items-start justify-between">
					<p className="font-semibold text-foreground text-xs">
						{form.formName}
					</p>
					<span className="text-[10px] text-muted-foreground">
						{new Date(form.createdAt).toLocaleDateString()}
					</span>
				</div>
				{sections.length === 0 ? (
					<p className="text-[10px] text-muted-foreground">
						No preferences filled in.
					</p>
				) : (
					<div className="space-y-1.5">
						{sections.map((s) => (
							<div key={s.label} className="text-[10px]">
								<p className="font-medium text-foreground/80 mb-0.5">
									{s.label}
								</p>
								{s.lines.map((line, i) => (
									<p key={i} className="text-muted-foreground pl-2">
										{line}
									</p>
								))}
							</div>
						))}
					</div>
				)}
			</CardContent>
		</Card>
	);
});
