"use client"

import { useCaseChatBadges } from "@/src/hooks/useCaseChatBadges";
import { useLiveCases } from "@/src/hooks/useLiveCases";
import { UpdatesAvailable } from "@/src/components/UpdatesAvailable";
import { useMemo, useState, useRef, useEffect } from "react";
import Link from "next/link";
import { HOLD_REASONS, canAdminCancelCase } from "@/src/lib/case-utils";
import { Card, CardContent } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { StatusBadge } from "@/src/components/StatusBadge";
import { Plus, Search, FileArchive, Download, Upload, X, FileBox, UserPlus, ClipboardCheck, ShieldCheck, RefreshCw, MessageSquare, Factory, PauseCircle, Undo2, Ban } from "lucide-react";
import { CancelChargeField } from "@/src/components/CancelChargeField";
import { hasMillingStarted, isMilled } from "@/src/lib/case-rules";
import { AssignMillingCenterDialog } from "@/src/components/AssignMillingCenterDialog";
import { downloadCSV, extractCaseTeethInfo } from "@/src/lib/export-csv";
import { formatModelSummary, getOrderedTeeth, hasImplantTeeth, isModelCategory } from "@/src/lib/case-hierarchy";
import { useRouter } from "next/navigation";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/src/components/ui/dialog";
import { Label } from "@/src/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from "@/src/components/ui/select";
import { Textarea } from "@/src/components/ui/textarea";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { CASE_APPROVAL_CHECKLIST as QC_CHECKLIST } from "@/src/lib/case-approval";
import { uploadFileInChunks } from "@/src/lib/upload-utils";
import { fetchProfileWithCache } from "@/src/lib/profile-cache";
import { BulkOutputUploadModal } from "@/src/components/BulkOutputUploadModal";
import { withCaseScopedName } from "@/src/lib/case-file-keys";
import { needsNameOverride } from "@/src/lib/bulk-output-matching";
import { BulkDownloadDialog } from "@/src/components/bulk-download/BulkDownloadDialog";
import { STAFF_STATUS_FILTERS, describeSince, findStatusFilter, readCaseListLink, rowMatchesSince, type CaseListSince } from "@/src/lib/case-status-groups";
import { useBulkSelection } from "@/src/components/bulk-download/useBulkSelection";
import { HoldImagesField, type PendingHoldImage } from "@/src/components/HoldImagesField";

interface BulkRow {
  fileName: string;
  file: File;
  category: string;
  subTypeData: Record<string, string>;
  modelRequired: "yes" | "no" | null;
  teeth: number[];
  toothSystem: "USA" | "FDI";
  notes: string;
  uploadProgress: number;
  uploadedUrl: string | null;
  isUploading: boolean;
  caseId: string;
  uploadedFile?: {
    fileUrl: string;
    fileName: string;
    fileSize: number;
    fileType: string;
  };
}

type OpsMember = {
  id: string;
  role: string;
  email?: string | null;
  fullName?: string | null;
  status?: string | null;
};

type ProfileSummary = {
  id: string;
  role: string;
  fullName: string | null;
  createdBy?: string | null;
};

type OpsCase = {
  id: string;
  clientId?: string | null;
  subuserId?: string | null;
  caseNumber?: string | null;
  category?: string | null;
  status: string;
  serviceType?: "design_only" | "design_milling" | "milling_only";
  createdAt?: string | Date | null;
  deliveredTime?: string | Date | null;
  updatedAt?: string | Date | null;
  designerId?: string | null;
  designerName?: string | null;
  clientDisplayName?: string | null;
  qcId?: string | null;
  accountManagerId?: string | null;
  subTypeData?: Record<string, string | number | number[] | null | undefined> & {
    teeth?: number[];
    toothSystem?: "USA" | "FDI";
  };
  dueDate?: string | null;
  outputFile?: string | null;
  internalFilesDownloadedAt?: string | null;
  internalFilesDownloadedBy?: string | null;
  clientOutputDownloadedAt?: string | null;
  clientOutputDownloadedBy?: string | null;
  previewFile?: string | null;
  outputNote?: string | null;
  todayMessagesCount?: number;
  hasUnreadChat?: boolean;
  scanFileName?: string | null;
  autoApproved?: boolean | null;
};

function shouldShowChatIcon(caseItem: OpsCase, currentUser: ProfileSummary | null | undefined) {
  if (!currentUser) return false;
  if (currentUser.role === 'admin') return true;
  if (currentUser.role === 'client' && caseItem.clientId === currentUser.id) return true;
  if (currentUser.role === 'subuser' && (caseItem.subuserId === currentUser.id || caseItem.clientId === currentUser.createdBy)) return true;
  if (caseItem.designerId === currentUser.id || caseItem.qcId === currentUser.id || caseItem.accountManagerId === currentUser.id) return true;
  return false;
}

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
    status: "submitted_to_client" | "in_progress" | "on_hold" | "cancelled";
    successMessage: string;
    reasonKey?: "holdReason" | "feedbackReason" | "rejectReason" | "cancelReason";
    reasonLabel?: string;
    /** Reason is captured but not required before confirming. */
    optionalReason?: boolean;
    confirmLabel: string;
  }
> = {
  approve: {
    title: "Approve Case",
    description: "Complete the QC checklist before approving and sending to the client.",
    status: "submitted_to_client",
    successMessage: "Approved QC and sent design to client",
    confirmLabel: "Approve",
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
    description: "Add the feedback reason before sending the case back to the designer.",
    status: "in_progress",
    successMessage: "Feedback logged; sent back to designer",
    reasonKey: "feedbackReason",
    reasonLabel: "Feedback reason",
    confirmLabel: "Confirm",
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
    description: "This stops all work on the case and cannot be undone. Are you sure you want to cancel it?",
    status: "cancelled",
    successMessage: "Case cancelled",
    reasonKey: "cancelReason",
    reasonLabel: "Cancellation reason (optional)",
    optionalReason: true,
    confirmLabel: "Yes, Cancel Case",
  },
};

const uploadFileWithXHR = async (
  file: File,
  labName: string,
  onProgress: (progress: number) => void,
  onSuccess: (res: { fileUrl: string; fileName: string; fileSize: number; fileType: string }) => void,
  onError: (err: string) => void
) => {
  await uploadFileInChunks(
    file,
    {},
    onProgress,
    onSuccess,
    onError
  );
};

const validateFile = (file: File): { isValid: boolean; error?: string } => {
  const maxLimit = 5 * 1024 * 1024 * 1024;
  if (file.size > maxLimit) {
    return { isValid: false, error: `File size exceeds the 5GB limit. Size: ${(file.size / 1024 / 1024 / 1024).toFixed(2)} GB` };
  }
  const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
  const allowedExtensions = [
    ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".svg", ".heic", ".heif", ".ico",
    ".mp4", ".mkv", ".avi", ".mov", ".webm", ".wmv", ".flv", ".3gp", ".mpeg", ".mpg",
    ".pdf", ".zip", ".doc", ".docx", ".txt", ".html", ".htm",
  ];
  if (!allowedExtensions.includes(ext)) {
    return { isValid: false, error: `File type "${ext}" is not supported.` };
  }
  return { isValid: true };
};

// Status buttons: one per status group, the same groups (and names) as the dashboard cards
// (src/lib/case-status-groups.ts). The button value is the group key, which is also the ?status= of a card link.

// Cases load 100 per page, newest first; "Load more" keeps appending pages with no overall cap.
const CASES_PAGE_SIZE = 100;

// Append/merge helper: keep first occurrence of each id, preserving order.
function dedupeById<T extends { id: string }>(rows: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rows) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    out.push(r);
  }
  return out;
}

// Snapshot of the filter bar last sent to the server. The inputs only update
// local state; "Fetch" copies them here and re-queries /api/cases so the result
// spans every case, not just the pages already loaded.
type AppliedCaseFilters = {
  search: string;
  statuses: string[];
  category: string;
  clientId: string;
  assignedTo: string; // "", "mine", or a user id
  from: string;
  to: string;
  since: CaseListSince | null; // from a dashboard card: received / approved / closed since the period start
};
const EMPTY_CASE_FILTERS: AppliedCaseFilters = {
  search: "", statuses: [], category: "", clientId: "", assignedTo: "", from: "", to: "", since: null,
};

function buildCasesQuery(f: AppliedCaseFilters, limit: number, page: number): string {
  const p = new URLSearchParams({ limit: String(limit), page: String(page) });
  if (f.search) p.set("search", f.search);
  if (f.statuses.length) p.set("statuses", f.statuses.join(","));
  if (f.category) p.set("category", f.category);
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

// Only the primary Case Type (caseType/caseType1) is required; every
// secondary field is optional (case-modification-plan.md §3, revised).
// modelRequired doesn't apply to 3D Model.
const hasAllRequiredCaseFields = (
  category: string,
  subTypeData: Record<string, string>,
  notes: string,
  teeth: number[],
  uploadedFile: unknown,
  modelRequired?: "yes" | "no" | null
) => {
  const fields = CASE_HIERARCHY[category as keyof typeof CASE_HIERARCHY]?.fields || [];
  const allDynamicFieldsSelected = fields.every((field) => (field as { optional?: boolean }).optional || Boolean(subTypeData[field.name]));
  const teethValid = category === "3D Model" ? ((subTypeData as Record<string, string>).die !== "Yes" || teeth.length > 0) : teeth.length > 0
  const modelRequiredValid = category === "3D Model" || modelRequired === "yes" || modelRequired === "no"
  return Boolean(category && uploadedFile && allDynamicFieldsSelected && teethValid && modelRequiredValid);
};

const CASE_HIERARCHY = {
  "Crown & Bridges": {
    fields: [
      { name: "caseType", label: "Case Type", type: "select", options: ["Crown", "Bridge", "Cutback", "Coping", "Screw Retained", "In-Lay", "On-Lay"] },
    ],
  },
  "Denture": {
    fields: [
      { name: "caseType1", label: "Case Type 1", type: "select", options: ["Reference Denture", "Copy Denture", "Immediate Denture", "Full Denture", "Partial Denture"] },
      { name: "caseType2", label: "Case Type 2", type: "select", options: ["Lower", "Upper", "Both Arches"], optional: true },
    ],
  },
  "Cosmetics": {
    fields: [
      { name: "caseType", label: "Case Type", type: "select", options: ["Digital Wax Up", "Vineers", "Snap on Smile"] },
    ],
  },
  "Appliances": {
    fields: [
      { name: "caseType1", label: "Case Type 1", type: "select", options: ["Night Guards", "Sports Guard", "Mouth Guard", "NTI"] },
      { name: "occlusion", label: "Occlusion", type: "select", options: ["even occlusion", "custom"], optional: true },
      { name: "arch", label: "Arch", type: "select", options: ["Lower", "Upper"], optional: true },
    ],
  },
  "Implant": {
    fields: [
      { name: "caseType1", label: "Case Type 1", type: "select", options: ["Robotic", "Custom", "Ti-Base"] },
      { name: "caseType2", label: "Case Type 2", type: "select", options: ["crown", "bridge", "coping", "screw retained", "in-lay", "on-lay"], optional: true },
    ],
  },
  "3D Model": {
    fields: [
      { name: "caseType1", label: "Case Type", type: "select", options: ["Full Arch Model", "Quad Model", "Contact Model", "Horse Shoe Model", "Implant Model"] },
      { name: "caseType2", label: "Model Type", type: "select", options: ["Hollow", "Solid"], optional: true },
      { name: "die", label: "Die", type: "select", options: ["Yes", "No"], optional: true },
      { name: "articulator", label: "Articulator", type: "select", options: ["Yes", "No"], optional: true },
      { name: "drainHoles", label: "Drain Holes", type: "select", options: ["Yes", "No"], optional: true },
    ],
  },
};

// Helper function to remove the extension from file name
const removeExtensionFromString = (str: string) => {
  if (str.lastIndexOf(".") > 0) {
    return str.substring(0, str.lastIndexOf("."));
  }
  return str;
};

export default function CasesPage() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [typeFilter, setTypeFilter] = useState<string | "All">("All");
  const [assignedFilter, setAssignedFilter] = useState<string>("All");
  const [clientFilter, setClientFilter] = useState<string>("All");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [since, setSince] = useState<CaseListSince | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [cases, setCases] = useState<OpsCase[]>([]);
  // How many cases match in all (first page of a filtered load), with the query it was counted for: "Apply"
  // narrows the loaded rows without a request, and the count is shown only while it still describes them.
  const [total, setTotal] = useState<{ n: number; query: string } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  // Number of 100-row pages currently loaded. fetchCases() reloads pages 1..N in parallel (initial
  // load, filter change, after a mutation); handleLoadMore() fetches only the next page and appends it.
  const loadedPagesRef = useRef(1);

  // Filters run on the server, on demand (via the "Fetch" button / Enter in the
  // search box). `appliedFilters` is the snapshot reflected in the list;
  // `appliedRef` mirrors it for the long-lived fetch/refresh closures.
  const [appliedFilters, setAppliedFilters] = useState<AppliedCaseFilters>(EMPTY_CASE_FILTERS);
  const appliedRef = useRef<AppliedCaseFilters>(EMPTY_CASE_FILTERS);

  const fetchPageJson = async (page: number) => {
    const res = await fetch(buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, page));
    if (!res.ok) throw new Error("Failed to load cases");
    return res.json() as Promise<{ data?: OpsCase[]; hasMore?: boolean; total?: number }>;
  };

  const countOf = (json: { total?: number } | undefined, query: string) =>
    json?.total === undefined ? null : { n: json.total, query };

  const fetchCases = async (showLoading = true) => {
    if (showLoading) setIsLoading(true);
    try {
      const pages = Math.max(loadedPagesRef.current, 1);
      const query = buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1);
      const results = await Promise.all(Array.from({ length: pages }, (_, i) => fetchPageJson(i + 1)));
      setCases(dedupeById(results.flatMap((r) => (Array.isArray(r.data) ? r.data : []))));
      setHasMore(results[results.length - 1]?.hasMore ?? false);
      setTotal(countOf(results[0], query));
    } catch (err) {
      console.error("Error fetching cases:", err);
      toast.error("Failed to fetch cases");
    } finally {
      if (showLoading) setIsLoading(false);
    }
  };

  const snapshotFilters = (): AppliedCaseFilters => ({
    search: search.trim(),
    statuses: [...(findStatusFilter(STAFF_STATUS_FILTERS, statusFilter)?.statuses ?? [])],
    category: typeFilter === "All" ? "" : typeFilter,
    clientId: clientFilter === "All" ? "" : clientFilter,
    assignedTo: assignedFilter === "All" ? "" : assignedFilter,
    from,
    to,
    since,
  });

  // Apply — narrow the cases already loaded in the browser. No network call.
  const applyFilters = (override?: AppliedCaseFilters) => {
    const next = override ?? snapshotFilters();
    appliedRef.current = next;
    setAppliedFilters(next);
  };

  // Fetch — re-query the server for the matching set, from the first page.
  const runFetch = async (override?: AppliedCaseFilters) => {
    const next = override ?? snapshotFilters();
    appliedRef.current = next;
    setAppliedFilters(next);
    loadedPagesRef.current = 1;
    clearUpdates();
    setIsFetching(true);
    try {
      await fetchCases(false);
    } finally {
      setIsFetching(false);
    }
  };

  // Clear — reset the inputs and the applied filter, and reload the default list.
  const clearFilters = () => {
    setSearch("");
    setTypeFilter("All");
    setStatusFilter("All");
    setAssignedFilter("All");
    setClientFilter("All");
    setFrom("");
    setTo("");
    setSince(null);
    void runFetch(EMPTY_CASE_FILTERS);
  };

  // The dashboard card's "since" chip: dropping it re-runs the list without it.
  const clearSince = () => {
    setSince(null);
    void runFetch({ ...snapshotFilters(), since: null });
  };

  const handleLoadMore = async () => {
    const nextPage = loadedPagesRef.current + 1;
    setIsLoadingMore(true);
    try {
      const json = await fetchPageJson(nextPage);
      const newRows: OpsCase[] = Array.isArray(json.data) ? json.data : [];
      setCases((prev) => dedupeById([...prev, ...newRows]));
      setHasMore(json.hasMore ?? false);
      loadedPagesRef.current = nextPage;
    } catch {
      toast.error("Failed to load more cases");
    } finally {
      setIsLoadingMore(false);
    }
  };

  // Periodic background refresh — re-fetches only the first page (newest
  // CASES_PAGE_SIZE cases matching the applied filters) instead of the whole
  // accumulated list, so its cost stays constant no matter how many "Load more"
  // pages are loaded. Updates existing rows in place and prepends brand-new
  // cases; rows loaded via "Load more" beyond the first page are left untouched.
  const refreshFirstPage = async () => {
    try {
      const query = buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1);
      const json = await fetchPageJson(1);
      const freshRows: OpsCase[] = Array.isArray(json.data) ? json.data : [];
      const freshById = new Map(freshRows.map((r) => [r.id, r]));
      if (json.total !== undefined) setTotal(countOf(json, query));
      setCases((prev) => {
        const prevIds = new Set(prev.map((c) => c.id));
        const newOnes = freshRows.filter((r) => !prevIds.has(r.id));
        return [...newOnes, ...prev.map((c) => freshById.get(c.id) ?? c)];
      });
    } catch (err) {
      console.error("Error refreshing cases:", err);
    }
  };

  // Everything loaded so far, without a spinner or a toast. Dropped if the filters or the number of loaded
  // pages changed meanwhile: that load is newer.
  const reloadQuietly = async () => {
    const pages = Math.max(loadedPagesRef.current, 1);
    const url = buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1);
    try {
      const results = await Promise.all(Array.from({ length: pages }, (_, i) => fetchPageJson(i + 1)));
      if (loadedPagesRef.current !== pages || buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1) !== url) return;
      setCases(dedupeById(results.flatMap((r) => (Array.isArray(r.data) ? r.data : []))));
      setHasMore(results[results.length - 1]?.hasMore ?? false);
      setTotal(countOf(results[0], url));
    } catch (err) {
      console.error("Error refreshing cases:", err);
    }
  };

  // Initial load (top CASES_PAGE_SIZE); live updates keep it fresh from there. A dashboard card link
  // (?status=&since=&sinceBy=&assigned=mine) opens the list already filtered to the cases the card counts.
  useEffect(() => {
    loadedPagesRef.current = 1;
    // Deferred, like the first load: the card link's filters are set outside the effect body.
    const timeoutId = window.setTimeout(() => {
      const link = readCaseListLink(new URLSearchParams(window.location.search));
      const linkStatus = findStatusFilter(STAFF_STATUS_FILTERS, link.status);
      if (linkStatus || link.since || link.mine) {
        if (linkStatus) setStatusFilter(linkStatus.key);
        if (link.since) setSince(link.since);
        if (link.mine) setAssignedFilter("mine");
        const next: AppliedCaseFilters = {
          ...EMPTY_CASE_FILTERS,
          statuses: [...(linkStatus?.statuses ?? [])],
          assignedTo: link.mine ? "mine" : "",
          since: link.since ?? null,
        };
        appliedRef.current = next;
        setAppliedFilters(next);
      }
      void fetchCases();
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);
  const appliedQuery = buildCasesQuery(appliedFilters, CASES_PAGE_SIZE, 1);
  const filtersApplied = appliedQuery !== buildCasesQuery(EMPTY_CASE_FILTERS, CASES_PAGE_SIZE, 1);
  const matchCount = filtersApplied && total?.query === appliedQuery ? total.n : null;
  const { updatesAvailable, clearUpdates } = useLiveCases<OpsCase>({
    rows: cases,
    url: () => buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1),
    priorityStatus: "change_requested",
    filtered: filtersApplied,
    hasMore,
    change: setCases,
    reload: () => { void reloadQuietly(); },
    refresh: () => { void refreshFirstPage(); },
  });
  useCaseChatBadges((caseId, change) => setCases((prev) => prev.map((c) => (c.id === caseId ? change(c) : c))));

  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [assignQcCaseId, setAssignQcCaseId] = useState<string | null>(null);
  const [assignMillingCase, setAssignMillingCase] = useState<OpsCase | null>(null);
  const [selectedQcId, setSelectedQcId] = useState<string>("");
  const [pendingCaseAction, setPendingCaseAction] = useState<CaseActionDialogState>(null);
  const [caseActionReason, setCaseActionReason] = useState("");
  // Set when milling had started, so cancelling needs a charge; `percent` is null until chosen
  const [cancelCharge, setCancelCharge] = useState<{ percent: number | null } | null>(null);
  const [holdReasonSelect, setHoldReasonSelect] = useState("");
  const [holdImagesPending, setHoldImagesPending] = useState<PendingHoldImage[]>([]);
  const [isUploadingHoldImages, setIsUploadingHoldImages] = useState(false);
  const [approveChecklist, setApproveChecklist] = useState<Record<string, boolean>>({});
  const [approveSelectMode, setApproveSelectMode] = useState(false);
  // Bulk download of the client/lab's case files — separate from approve mode; the two are mutually exclusive.
  const dl = useBulkSelection();
  const [dlDialogOpen, setDlDialogOpen] = useState(false);
  const [hideDownloaded, setHideDownloaded] = useState(true);
  const [selectedApproveIds, setSelectedApproveIds] = useState<Set<string>>(new Set());
  const [showApproveAllModal, setShowApproveAllModal] = useState(false);
  const [isBulkApproving, setIsBulkApproving] = useState(false);
  const [designUploadCaseId, setDesignUploadCaseId] = useState<string | null>(null);
  const [designUploadCaseNumber, setDesignUploadCaseNumber] = useState<string | null>(null);
  const [designUploadClientId, setDesignUploadClientId] = useState<string | null>(null);
  const [designUploadNote, setDesignUploadNote] = useState("");
  const [designUploadFile, setDesignUploadFile] = useState<File | null>(null);
  const [designUploadPreviewFiles, setDesignUploadPreviewFiles] = useState<File[]>([]);
  const [isDesignUploading, setIsDesignUploading] = useState(false);
  const designUploadInputRef = useRef<HTMLInputElement>(null);
  const previewUploadInputRef = useRef<HTMLInputElement>(null);
  const [designUploadProgress, setDesignUploadProgress] = useState(0)
  const [previewUploadProgress, setPreviewUploadProgress] = useState(0)
  // Every scan file of the case: the output must match one of them (same rules as bulk upload)
  const [designUploadScanNames, setDesignUploadScanNames] = useState<string[]>([])
  const [designUploadExistingPreviewCount, setDesignUploadExistingPreviewCount] = useState(0)

  const { data: membersData } = useQuery<OpsMember[]>({
    queryKey: ["ops-members-list"],
    queryFn: async () => {
      try {
        const res = await fetch("/api/admin/members");
        if (!res.ok) return [];
        return res.json();
      } catch {
        return [];
      }
    },
    staleTime: 5 * 60_000,
  });

  const { data: clientOptions } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["ops-client-options"],
    queryFn: async () => {
      try {
        const res = await fetch("/api/admin/clients/options");
        if (!res.ok) return [];
        return res.json();
      } catch {
        return [];
      }
    },
    staleTime: 5 * 60_000,
  });

  const { data: currentUser } = useQuery<ProfileSummary | null>({
    queryKey: ["ops-me"],
    queryFn: fetchProfileWithCache as any,
  });

  const handleUpdate = async (
    caseId: string,
    patch: Record<string, string | number | boolean | null | PendingHoldImage[]>,
    successMessage: string
  ): Promise<boolean> => {
    setUpdatingId(caseId);
    try {
      const res = await fetch(`/api/cases/${caseId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (res.ok) {
        toast.success(successMessage);
        fetchCases();
        return true;
      } else {
        const err = await res.json();
        if (err.code === "charge_required") setCancelCharge((current) => current ?? { percent: null });
        toast.error(err.error || "Failed to update case");
        return false;
      }
    } catch {
      toast.error("Failed to update case");
      return false;
    } finally {
      setUpdatingId(null);
    }
  };

  // FIX: Removed setTimeout — it caused a race condition where Radix's outside-click
  // handler would fire after the tick and immediately close the dialog before it opened.
  const openCaseActionDialog = (caseId: string, action: CaseActionType, caseNumber?: string | null, clientId?: string) => {
    setPendingCaseAction({ caseId, action, caseNumber, clientId });
    setCaseActionReason("");
    const status = cases.find((c) => c.id === caseId)?.status ?? "";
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
            Object.fromEntries(QC_CHECKLIST.map((item) => [item, selected.has(item)]))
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
        const checkedItems = QC_CHECKLIST.filter((item) => approveChecklist[item]);
        const res = await fetch(`/api/cases/${pendingCaseAction.caseId}/approval-checklist`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ checkedItems }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          throw new Error(err.error || "Failed to approve case");
        }
        const { data: updatedCase } = await res.json();
        const skipsClientReview = updatedCase?.serviceType === "design_milling";
        // Already sent to milling when the centre that designed it was also chosen to mill it
        const needsMillingCentrePick = skipsClientReview && updatedCase?.status === "internal_qc";

        toast.success(
          needsMillingCentrePick
            ? "QC checklist complete — select a milling centre to continue"
            : skipsClientReview
              ? "QC checklist complete — sent to the assigned centre for milling"
              : actionConfig.successMessage
        );
        fetchCases();
        closeCaseActionDialog();
        if (needsMillingCentrePick && updatedCase) {
          setAssignMillingCase(updatedCase);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Failed to approve case";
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
        toast.error(`Please enter a ${actionConfig.reasonLabel?.toLowerCase() || "reason"}.`);
        return;
      }
    }

    const patch: Record<string, string | number | boolean | null | PendingHoldImage[]> = actionConfig.reasonKey && reason
      ? { status: actionConfig.status, [actionConfig.reasonKey]: reason }
      : { status: actionConfig.status };
    if (pendingCaseAction.action === "hold" && holdImagesPending.length > 0) {
      patch.holdImages = holdImagesPending;
    }
    if (pendingCaseAction.action === "cancel" && cancelCharge) patch.chargePercent = cancelCharge.percent;
    const updated = await handleUpdate(pendingCaseAction.caseId, patch, actionConfig.successMessage);
    if (updated) closeCaseActionDialog();
  };

  const openDesignUploadDialog = async (caseId: string, caseNumber?: string | null, clientId?: string | null) => {
    setDesignUploadCaseId(caseId);
    setDesignUploadCaseNumber(caseNumber || null);
    setDesignUploadClientId(clientId || null);
    setDesignUploadNote("");
    setDesignUploadFile(null);
    setDesignUploadPreviewFiles([]);
    setDesignUploadProgress(0);
    setPreviewUploadProgress(0);
    setDesignUploadScanNames([]);
    setDesignUploadExistingPreviewCount(0);
    if (designUploadInputRef.current) designUploadInputRef.current.value = "";
    if (previewUploadInputRef.current) previewUploadInputRef.current.value = "";
    try {
      const [filesRes, previewFilesRes] = await Promise.all([
        fetch(`/api/cases/${caseId}/files`),
        fetch(`/api/cases/${caseId}/preview-files`),
      ]);
      if (filesRes.ok) {
        const data = await filesRes.json();
        const files: Array<{ fileName: string }> = data.data || [];
        setDesignUploadScanNames(files.map((f) => f.fileName));
      }
      if (previewFilesRes.ok) {
        const data = await previewFilesRes.json();
        const previewFiles: unknown[] = data.data || [];
        setDesignUploadExistingPreviewCount(previewFiles.length);
      }
    } catch {
      // non-critical
    }
  };

  const closeDesignUploadDialog = () => {
    setDesignUploadCaseId(null);
    setDesignUploadCaseNumber(null);
    setDesignUploadClientId(null);
    setDesignUploadNote("");
    setDesignUploadFile(null);
    setDesignUploadPreviewFiles([]);
    setDesignUploadProgress(0);
    setPreviewUploadProgress(0);
    setDesignUploadScanNames([]);
    setDesignUploadExistingPreviewCount(0);
    if (designUploadInputRef.current) designUploadInputRef.current.value = "";
    if (previewUploadInputRef.current) previewUploadInputRef.current.value = "";
  };

  const uploadLocalFile = (
    file: File,
    clientId: string,
    onProgress?: (pct: number) => void
  ): Promise<string> => {
    return new Promise((resolve, reject) => {
      uploadFileInChunks(
        file,
        { clientId },
        (pct) => onProgress?.(pct),
        (res) => resolve(res.fileUrl),
        (err) => reject(new Error(err))
      );
    });
  };

  const uploadLocalFileFull = (
    file: File,
    clientId: string,
    onProgress?: (pct: number) => void
  ): Promise<{ fileUrl: string; fileName: string; fileType: string; fileSize: number | null }> => {
    return new Promise((resolve, reject) => {
      uploadFileInChunks(
        file,
        { clientId },
        (pct) => onProgress?.(pct),
        (res) => resolve(res),
        (err) => reject(new Error(err))
      );
    });
  };

  const MAX_PREVIEW_FILES = 5;
  const MAX_PREVIEW_FILE_SIZE = 1024 * 1024 * 1024; // 1GB

  const validatePreviewFile = (file: File): { isValid: boolean; error?: string } => {
    const ext = file.name.substring(file.name.lastIndexOf(".")).toLowerCase();
    const allowed = [".html", ".htm", ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tiff", ".tif", ".svg", ".heic", ".heif", ".ico"];
    if (!allowed.includes(ext)) {
      return { isValid: false, error: "Only HTML, image files are allowed for preview." };
    }
    if (file.size > MAX_PREVIEW_FILE_SIZE) {
      return { isValid: false, error: "Preview file exceeds the 1GB limit." };
    }
    return { isValid: true };
  };

  const designUploadNameMismatch = Boolean(
    designUploadFile && designUploadCaseId && designUploadScanNames.length > 0 &&
    needsNameOverride(designUploadFile.name, {
      id: designUploadCaseId,
      caseNumber: designUploadCaseNumber,
      scanFileNames: designUploadScanNames,
    }),
  );

  const confirmDesignUpload = async () => {
    if (!designUploadCaseId) return;
    if (!designUploadFile) { toast.error("Please select an output file."); return; }
    const fileCheck = validateFile(designUploadFile);
    if (!fileCheck.isValid) { toast.error(fileCheck.error || "Invalid file"); return; }

    if (designUploadNameMismatch) {
      toast.error(`Output file name must match the original case file: "${removeExtensionFromString(designUploadScanNames[0])}"`);
      return;
    }

    for (const file of designUploadPreviewFiles) {
      const previewCheck = validatePreviewFile(file);
      if (!previewCheck.isValid) { toast.error(`${file.name}: ${previewCheck.error || "Invalid preview file"}`); return; }
    }
    if (designUploadExistingPreviewCount + designUploadPreviewFiles.length > MAX_PREVIEW_FILES) {
      toast.error(`A case can have at most ${MAX_PREVIEW_FILES} preview files.`);
      return;
    }

    setIsDesignUploading(true);
    setDesignUploadProgress(0);
    setPreviewUploadProgress(0);
    try {
      // 1. Upload output file with progress
      // Case-scoped storage name: an output named after the scan must never overwrite the lab's scan object
      const outputUrl = await uploadLocalFile(withCaseScopedName("output", designUploadCaseId, designUploadFile), designUploadClientId || "", setDesignUploadProgress);

      // 2. Upload each preview file, then persist it as its own row so multiple
      // previews can accumulate on the case instead of overwriting one another.
      for (let i = 0; i < designUploadPreviewFiles.length; i++) {
        const file = designUploadPreviewFiles[i];
        setPreviewUploadProgress(0);
        const uploaded = await uploadLocalFileFull(withCaseScopedName("preview", designUploadCaseId, file), designUploadClientId || "", setPreviewUploadProgress);
        await fetch(`/api/cases/${designUploadCaseId}/preview-files`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            fileUrl: uploaded.fileUrl,
            fileName: file.name,
            fileType: uploaded.fileType,
            fileSize: uploaded.fileSize,
          }),
        }).then(async (res) => {
          if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.error || `Failed to save preview file "${file.name}"`);
          }
        });
      }

      // 3. Link the output file to the case database structure
      const currentCase = cases.find((c) => c.id === designUploadCaseId);
      const isFeedbackUpload = currentCase?.status === "client_feedback";

      const patch = {
        outputFile: outputUrl,
        outputNote: designUploadNote.trim() || null,
        ...(isFeedbackUpload ? { status: "in_progress" } : {}),
      };

      const updated = await handleUpdate(designUploadCaseId, patch, isFeedbackUpload ? "New design uploaded · case back in progress" : "Design output and preview files uploaded successfully");
      if (updated) {
        // Log design note as file/note attachment if note is provided
        if (designUploadNote.trim()) {
          try {
            const formData = new FormData();
            formData.append("note", designUploadNote.trim());
            await fetch(`/api/cases/${designUploadCaseId}/files`, { method: "POST", body: formData });
          } catch (e) {
            console.error("Failed to save design note as attachment:", e);
          }
        }
        closeDesignUploadDialog();
        fetchCases();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to upload files");
    } finally {
      setIsDesignUploading(false);
    }
  };

  // FIX: Use `status` (the correct field name on OpsMember)
  const designers = useMemo(() => {
    if (!membersData) return [];
    return membersData.filter((m) => m.role === "designer" && m.status === "active");
  }, [membersData]);

  const qcs = useMemo(() => {
    if (!membersData) return [];
    return membersData.filter((m) => m.role === "qc" && m.status === "active");
  }, [membersData]);

  // Add Case form state
  const [category, setCategory] = useState<string>("Crown & Bridges");
  const [subTypeData, setSubTypeData] = useState<Record<string, string>>({});
  const [modelRequired, setModelRequired] = useState<"yes" | "no" | null>(null);
  const [teeth, setTeeth] = useState<number[]>([]);
  const [toothSystem, setToothSystem] = useState<"USA" | "FDI">("USA");
  const [notes, setNotes] = useState("");
  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadedFileUrl, setUploadedFileUrl] = useState<string | null>(null);
  const [uploadedFile, setUploadedFile] = useState<{ fileUrl: string; fileName: string; fileSize: number; fileType: string } | null>(null);
  const [labName, setLabName] = useState<string>("Client");
  const [userProfile, setUserProfile] = useState<ProfileSummary | null>(null);

  // Refs for replacement triggering
  const singleFileRef = useRef<HTMLInputElement>(null);
  const bulkRowFileRef = useRef<HTMLInputElement>(null);
  const [replacingBulkRowIndex, setReplacingBulkRowIndex] = useState<number | null>(null);

  const activeUser = userProfile || currentUser;
  const activeUserRole = activeUser?.role || "";
  const activeUserId = activeUser?.id || "";

  const [bulkUploadOpen, setBulkUploadOpen] = useState(false);
  const canBulkUpload = ["designer", "qc", "admin"].includes(activeUserRole);

  useEffect(() => {
    async function fetchProfile() {
      try {
        const profile = await fetchProfileWithCache();
        if (profile) {
          setUserProfile({ id: profile.id, role: profile.role, fullName: profile.fullName || null });
          if (profile.labName) setLabName(profile.labName);
        }
      } catch (err) {
        console.error("Error fetching operations profile:", err);
      }
    }
    fetchProfile();
  }, []);

  // Delete exactly the object that was uploaded (its URL), never a same-named file of another case.
  // The server also refuses to delete anything a case still references.
  const handleDeleteUploadedFile = async (fileUrl: string) => {
    if (!fileUrl.startsWith("/api/cases/files?")) return;
    try {
      await fetch(fileUrl, {
        method: 'DELETE'
      });
    } catch (e) {
      console.error("Failed to delete local case file:", e);
    }
  };

  const handleFileSelect = async (file: File) => {
    const check = validateFile(file);
    if (!check.isValid) { window.alert(check.error); return; }
    setSingleFile(file);
    setIsUploading(true);
    setUploadProgress(0);
    uploadFileWithXHR(
      file, labName,
      (progress) => setUploadProgress(progress),
      (res) => { setUploadProgress(100); setUploadedFileUrl(res.fileUrl); setUploadedFile(res); setTimeout(() => setIsUploading(false), 500); },
      (err) => { console.error("Upload error:", err); setIsUploading(false); setUploadProgress(0); }
    );
  };

  const handleSingleFileReplace = async (file: File) => {
    const check = validateFile(file);
    if (!check.isValid) {
      window.alert(check.error);
      return;
    }

    // Clean up old file if it exists
    if (uploadedFile) {
      await handleDeleteUploadedFile(uploadedFile.fileUrl);
    }

    // Upload the new one
    handleFileSelect(file);
  };

  const handleBulkRowFileReplace = async (index: number, file: File) => {
    const check = validateFile(file);
    if (!check.isValid) {
      window.alert(`File "${file.name}": ${check.error}`);
      return;
    }

    const row = bulkRows[index];
    if (!row) return;

    // Clean up old file if it exists
    if (row.uploadedFile) {
      await handleDeleteUploadedFile(row.uploadedFile.fileUrl);
    }

    // Set row to uploading state in the UI
    updateBulkRow(index, {
      fileName: file.name,
      file: file,
      uploadProgress: 0,
      uploadedUrl: null,
      uploadedFile: undefined,
      isUploading: true,
    });

    uploadFileWithXHR(
      file,
      labName,
      (progress) => {
        updateBulkRow(index, { uploadProgress: progress });
      },
      (res) => {
        updateBulkRow(index, {
          uploadProgress: 100,
          isUploading: false,
          uploadedUrl: res.fileUrl,
          uploadedFile: res,
        });
      },
      (err) => {
        console.error(`Immediate bulk upload error for ${file.name}:`, err);
        updateBulkRow(index, { isUploading: false, uploadProgress: 0 });
      }
    );
  };

  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const bulkFileRef = useRef<HTMLInputElement>(null);

  // Filters the currently-loaded `cases` by the applied snapshot. "Apply" runs
  // this alone (no request); "Fetch" runs it over the fresh server result. The
  // text match here is best-effort on the loaded row (case #, category, first
  // file name, sub-type values) — "Fetch" is what matches files past the first.
  const filtered = useMemo(() => {
    const f = appliedFilters;
    const s = f.search.toLowerCase();
    const assignedId = f.assignedTo === "mine" ? activeUserId : f.assignedTo;
    return cases.filter((c) => {
      const matchesSearch =
        !s ||
        (c.caseNumber || c.id || "").toLowerCase().includes(s) ||
        (c.category || "").toLowerCase().includes(s) ||
        (c.scanFileName || "").toLowerCase().includes(s) ||
        (c.subTypeData
          ? Object.values(c.subTypeData).filter((v) => typeof v === "string").join(" ").toLowerCase().includes(s)
          : false);
      const matchesStatus = f.statuses.length === 0 || f.statuses.includes(c.status);
      const matchesType = !f.category || c.category === f.category;
      const matchesClient = !f.clientId || c.clientId === f.clientId;
      const matchesAssigned = !f.assignedTo || !assignedId || c.designerId === assignedId || c.qcId === assignedId || c.accountManagerId === assignedId;
      const createdAtDate = c.createdAt ? new Date(c.createdAt).toISOString().split("T")[0] : "";
      const matchesFrom = !f.from || createdAtDate >= f.from;
      const matchesTo = !f.to || createdAtDate <= f.to;
      const matchesSince = rowMatchesSince(c, f.since);
      return matchesSearch && matchesStatus && matchesType && matchesClient && matchesAssigned && matchesFrom && matchesTo && matchesSince;
    });
  }, [cases, appliedFilters, activeUserId]);

  // ── QC "Approve all" (bulk approval, bypasses the checklist) ──────────────
  // A case is bulk-approvable when it sits in Internal QC and the current user
  // is authorised to approve it: an admin (any case) or the assigned QC who is
  // not also the designer (no self-review).
  const canBulkApprove = activeUserRole === "qc" || activeUserRole === "admin";
  const approvableCases = useMemo(() => {
    if (!canBulkApprove) return [];
    return filtered.filter((c) => {
      // A milled case needs its QC checklist and then a milling centre, so it can't be approved in bulk
      if (c.status !== "internal_qc" || isMilled(c.serviceType)) return false;
      if (activeUserRole === "admin") return true;
      return c.qcId === activeUserId && c.designerId !== activeUserId;
    });
  }, [filtered, canBulkApprove, activeUserRole, activeUserId]);
  const approvableIdSet = useMemo(() => new Set(approvableCases.map((c) => c.id)), [approvableCases]);

  const toggleApproveSelection = (id: string) =>
    setSelectedApproveIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });

  const allApprovableSelected =
    approvableCases.length > 0 && approvableCases.every((c) => selectedApproveIds.has(c.id));

  const toggleSelectAllApprovable = () =>
    setSelectedApproveIds(allApprovableSelected ? new Set() : new Set(approvableCases.map((c) => c.id)));

  const exitApproveSelectMode = () => {
    setApproveSelectMode(false);
    setSelectedApproveIds(new Set());
    setShowApproveAllModal(false);
  };

  // Bulk-approve every selected case straight to client review, bypassing the QC
  // checklist. Reuses the authorised internal_qc → submitted_to_client transition
  // on PUT /api/cases/[id]; each case is sent independently so one failure never
  // blocks the rest.
  const handleApproveAllSelected = async () => {
    const ids = Array.from(selectedApproveIds).filter((id) => approvableIdSet.has(id));
    if (ids.length === 0) {
      toast.error("Select at least one case to approve.");
      return;
    }
    setIsBulkApproving(true);
    try {
      const results = await Promise.allSettled(
        ids.map((id) =>
          fetch(`/api/cases/${id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ status: "submitted_to_client" }),
          }).then(async (res) => {
            if (!res.ok) {
              const err = await res.json().catch(() => ({}));
              throw new Error(err.error || "Failed to approve case");
            }
          })
        )
      );
      const ok = results.filter((r) => r.status === "fulfilled").length;
      const failed = results.length - ok;
      if (ok > 0) toast.success(`${ok} case(s) sent to client review.`);
      if (failed > 0) toast.error(`${failed} case(s) could not be approved.`);
    } catch {
      toast.error("Failed to approve the selected cases.");
    } finally {
      setIsBulkApproving(false);
      exitApproveSelectMode();
      fetchCases();
    }
  };

  const handleSubmit = async () => {
    if (!hasAllRequiredCaseFields(category, subTypeData, notes, teeth, uploadedFile, modelRequired)) {
      toast.error("Please complete all required fields, select teeth, upload a file, and specify whether a model is required.");
      return;
    }
    const formData = new FormData();
    const caseData = {
      category,
      subTypeData: { ...subTypeData, modelRequired, teeth, toothSystem, notes },
      uploadedFile,
    };
    formData.append("cases", JSON.stringify(caseData));
    try {
      const res = await fetch("/api/cases", { method: "POST", body: formData });
      if (res.ok) {
        toast.success("Case submitted successfully!");
        setUploadOpen(false);
        setNotes(""); setTeeth([]); setToothSystem("USA"); setModelRequired(null);
        setCategory("Crown & Bridges"); setSubTypeData({});
        setSingleFile(null); setUploadedFileUrl(null); setUploadedFile(null);
        fetchCases();
      } else {
        toast.error("Failed to submit case.");
      }
    } catch (error) {
      toast.error("An error occurred during submission.");
      console.error("Single submit error:", error);
    }
  };

  const onBulkFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const pickedFiles = Array.from(files).slice(0, 10);
    for (const f of pickedFiles) {
      const check = validateFile(f);
      if (!check.isValid) { window.alert(`File "${f.name}": ${check.error}`); return; }
    }
    const rows: BulkRow[] = pickedFiles.map((f) => ({
      fileName: f.name, file: f, category: "Crown & Bridges", subTypeData: {},
      modelRequired: null, teeth: [], toothSystem: "USA", notes: "",
      uploadProgress: 0, uploadedUrl: null, isUploading: true,
      caseId: crypto.randomUUID(),
    }));
    setBulkRows(rows);
    rows.forEach((row) => {
      uploadFileWithXHR(
        row.file, labName,
        (progress) => setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, uploadProgress: progress } : r)),
        (res) => setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, uploadProgress: 100, isUploading: false, uploadedUrl: res.fileUrl, uploadedFile: res } : r)),
        (err) => { console.error(`Bulk upload error for ${row.fileName}:`, err); setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, isUploading: false, uploadProgress: 0 } : r)); }
      );
    });
  };

  const updateBulkRow = (i: number, patch: Partial<BulkRow>) =>
    setBulkRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const removeBulkRow = (i: number) => setBulkRows((prev) => prev.filter((_, idx) => idx !== i));

  const handleBulkSubmit = async () => {
    if (bulkRows.length === 0) return;
    if (bulkRows.some((row) => !hasAllRequiredCaseFields(row.category, row.subTypeData, row.notes, row.teeth, row.uploadedFile, row.modelRequired))) {
      toast.error("Complete category, case type, teeth selection, file upload, and the Model Required choice for every case.");
      return;
    }
    const formData = new FormData();
    formData.append("cases", JSON.stringify(
      bulkRows.map((row) => ({
        category: row.category,
        subTypeData: { ...row.subTypeData, modelRequired: row.modelRequired, teeth: row.teeth, toothSystem: row.toothSystem, notes: row.notes },
        uploadedFile: row.uploadedFile,
      }))
    ));
    try {
      const res = await fetch("/api/cases", { method: "POST", body: formData });
      if (res.ok) {
        toast.success("Cases submitted successfully!");
        const addedCount = bulkRows.length;
        setBulkRows([]);
        if (bulkFileRef.current) bulkFileRef.current.value = "";
        setUploadOpen(false);
        fetchCases();
      } else {
        toast.error("Failed to submit bulk cases.");
      }
    } catch (error) {
      toast.error("An error occurred during submission.");
      console.error("Bulk submit error:", error);
    }
  };

  // Design + Milling has no client-approval step, so the Approve dialog's
  // copy needs to say "select a milling centre" instead of "sending to
  // the client" when it's this pending case.
  const pendingApproveIsMilling =
    pendingCaseAction?.action === "approve" &&
    cases.find((c) => c.id === pendingCaseAction.caseId)?.serviceType === "design_milling";

  return (
    <>
      <div className="space-y-4 animate-fade-in">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Cases</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {matchCount !== null ? `${matchCount} match · ` : ""}{filtered.length} shown{hasMore ? " · more available" : ""}
            </p>
          </div>
          <div className="flex gap-2 items-center">
            {!approveSelectMode && (
              dl.selectMode ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground whitespace-nowrap">{dl.selected.size} selected</span>
                  <Button size="sm" className="h-8 text-xs gap-1.5" disabled={dl.selected.size === 0} onClick={() => setDlDialogOpen(true)}>
                    <FileArchive className="h-3.5 w-3.5" /> Download
                  </Button>
                  <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer whitespace-nowrap">
                    <input type="checkbox" checked={hideDownloaded} onChange={(e) => setHideDownloaded(e.target.checked)} />
                    Hide downloaded
                  </label>
                  <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={dl.exit}>Cancel</Button>
                </div>
              ) : (
                <Button size="sm" variant="outline" className="h-8 text-xs gap-1.5" onClick={() => dl.setSelectMode(true)}>
                  <FileArchive className="h-3.5 w-3.5" /> Download files
                </Button>
              )
            )}
            {canBulkApprove && !dl.selectMode && (approvableCases.length > 0 || approveSelectMode) && (
              approveSelectMode ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground whitespace-nowrap">
                    {selectedApproveIds.size} selected
                  </span>
                  <Button
                    size="sm"
                    className="h-8 text-xs gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white"
                    disabled={selectedApproveIds.size === 0}
                    onClick={() => setShowApproveAllModal(true)}
                  >
                    <ClipboardCheck className="h-3.5 w-3.5" /> Proceed
                  </Button>
                  <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={exitApproveSelectMode}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs gap-1.5"
                  onClick={() => setApproveSelectMode(true)}
                >
                  <ClipboardCheck className="h-3.5 w-3.5" /> Approve all
                </Button>
              )
            )}
            {canBulkUpload && (
              <Button
                size="sm"
                className="h-8 text-xs gap-1.5"
                onClick={() => setBulkUploadOpen(true)}
              >
                <Upload className="h-3.5 w-3.5" /> Bulk Upload
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => {
                const headers = ["Case Name", "Case #", "Category", "Type / Restoration", "Teeth / Arch Selection", "Unit Count", "Numbering System", "Status", "Designer", "Due Date", "Created At"]
                const rows = filtered.map((c) => {
                  const restoration = isModelCategory(c.category)
                    ? formatModelSummary(c.subTypeData)
                    : c.subTypeData
                    ? Object.entries(c.subTypeData)
                      .filter(([k, v]) => k !== "teeth" && k !== "crownBridgeTeeth" && k !== "toothSystem" && k !== "notes" && k !== "modelRequired" && typeof v === "string" && v && v.toLowerCase() !== "none")
                      .map(([, v]) => v as string)
                      .join(" - ") || "—"
                    : "—"
                  const teeth = extractCaseTeethInfo(c.category, c.subTypeData as Record<string, unknown>)
                  return [
                    c.scanFileName || "—",
                    c.caseNumber || "—",
                    c.category || "—",
                    restoration,
                    teeth.selection,
                    teeth.unitCount,
                    teeth.numberingSystem,
                    c.status,
                    c.designerName || "—",
                    c.dueDate ? new Date(String(c.dueDate)).toLocaleDateString("en-IN") : "—",
                    c.createdAt ? new Date(String(c.createdAt)).toLocaleDateString("en-IN") : "—",
                  ]
                })
                const date = new Date().toISOString().split("T")[0]
                downloadCSV(headers, rows, `cases-${date}.csv`)
              }}
            >
              <Download className="h-3.5 w-3.5" /> Export
            </Button>
          </div>
        </div>

        {/* Filters */}
        <Card className="shadow-card border-border/50">
          <CardContent className="p-3 space-y-2.5">
            <div className="flex flex-col lg:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  className="pl-8 h-8 text-xs"
                  placeholder="Search by case #, type, client or file name..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") applyFilters(); }}
                />
              </div>
              <Select value={typeFilter} onValueChange={(v) => setTypeFilter(v)}>
                <SelectTrigger className="w-full lg:w-48 h-8 text-xs"><SelectValue placeholder="Case type" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Case Types</SelectItem>
                  {Object.keys(CASE_HIERARCHY).map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={clientFilter} onValueChange={setClientFilter}>
                <SelectTrigger className="w-full lg:w-48 h-8 text-xs"><SelectValue placeholder="All labs" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Labs</SelectItem>
                  {clientOptions?.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Select value={assignedFilter} onValueChange={setAssignedFilter}>
                <SelectTrigger className="w-full lg:w-48 h-8 text-xs"><SelectValue placeholder="All users" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="All">All Users</SelectItem>
                  {activeUserId && <SelectItem value="mine">My Cases</SelectItem>}
                  {designers.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>Designers</SelectLabel>
                      {designers.map((d) => <SelectItem key={d.id} value={d.id}>{d.fullName || d.email}</SelectItem>)}
                    </SelectGroup>
                  )}
                  {designers.length > 0 && qcs.length > 0 && <SelectSeparator />}
                  {qcs.length > 0 && (
                    <SelectGroup>
                      <SelectLabel>QC</SelectLabel>
                      {qcs.map((q) => <SelectItem key={q.id} value={q.id}>{q.fullName || q.email}</SelectItem>)}
                    </SelectGroup>
                  )}
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-1 flex-wrap pt-0.5">
              {[{ key: "All", label: "All" }, ...STAFF_STATUS_FILTERS].map((o) => (
                <Button key={o.key} variant={statusFilter === o.key ? "default" : "outline"} size="sm" className="h-7 px-2.5 text-xs font-normal" onClick={() => setStatusFilter(o.key)}>{o.label}</Button>
              ))}
            </div>
            {/* Date range + actions — below every other filter */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-2 border-t border-border/50">
              <span className="text-[11px] font-medium text-muted-foreground">Date range</span>
              <Input type="date" aria-label="From date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-full sm:w-36 h-8 text-xs" />
              <Input type="date" aria-label="To date" value={to} onChange={(e) => setTo(e.target.value)} className="w-full sm:w-36 h-8 text-xs" />
              {since && (
                <span className="inline-flex items-center gap-1 h-7 rounded-full bg-primary/10 text-primary px-2.5 text-[11px] font-medium">
                  {describeSince(since)}
                  <button type="button" aria-label="Remove this date filter" className="rounded-full hover:bg-primary/20 p-0.5" onClick={clearSince} disabled={isFetching}>
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              <div className="flex gap-2 sm:ml-auto">
                <Button size="sm" variant="secondary" className="h-8 text-xs font-semibold" onClick={() => applyFilters()}>Apply</Button>
                <Button size="sm" className="h-8 text-xs font-semibold gap-1.5" onClick={() => void runFetch()} disabled={isFetching}>
                  {isFetching ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  Fetch
                </Button>
                <Button variant="outline" size="sm" className="h-8 text-xs font-semibold" onClick={clearFilters} disabled={isFetching}>Clear</Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <UpdatesAvailable show={updatesAvailable && filtersApplied} busy={isFetching} onRefresh={() => void runFetch(appliedFilters)} />

        {/* Table */}
        <Card className="shadow-card border-border/50">
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead className="bg-muted/30">
                  <tr className="border-b border-border">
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
                    {approveSelectMode && (
                      <th className="w-8 px-3.5 py-2">
                        <input
                          type="checkbox"
                          aria-label="Select all approvable cases"
                          checked={allApprovableSelected}
                          onChange={toggleSelectAllApprovable}
                          className="h-4 w-4 rounded border-border text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                        />
                      </th>
                    )}
                    {["Case ID", "Client", "Type", "Case Sub Type", "Teeth", "Status", "Designer", "CreatedAt", "Actions"].map((h) => (
                      <th key={h} className="text-left text-xs font-semibold  text-muted-foreground px-3.5 py-2 whitespace-nowrap">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {isLoading ? (
                    Array.from({ length: 5 }).map((_, idx) => (
                      <tr key={idx} className="animate-pulse">
                        {Array.from({ length: approveSelectMode || dl.selectMode ? 10 : 9 }).map((__, col) => (
                          <td key={col} className="px-3.5 py-2"><div className="h-3 bg-muted rounded w-16" /></td>
                        ))}
                      </tr>
                    ))
                  ) : (
                    (dl.selectMode && hideDownloaded ? filtered.filter((c) => !c.internalFilesDownloadedAt) : filtered).map((c) => {
                      const toothNumbers = getOrderedTeeth(c.category, c.subTypeData);
                      const toothSys = c.subTypeData?.toothSystem || "USA";
                      const restoration = isModelCategory(c.category)
                        ? formatModelSummary(c.subTypeData)
                        : c.subTypeData
                        ? Object.entries(c.subTypeData)
                          .filter(([k, v]) => k !== "teeth" && k !== "crownBridgeTeeth" && k !== "toothSystem" && k !== "notes" && k !== "modelRequired" && typeof v === "string" && v && v.toLowerCase() !== "none")
                          .map(([, v]) => v).join(" - ")
                        : c.category || "—";
                      const createdAtFormatted = c.createdAt
                        ? new Date(c.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })
                        : "—";

                      const isMutating = updatingId === c.id;
                      const needsDesign = c.serviceType !== "milling_only";

                      /**
                       * ROLE FLAGS
                       * ──────────────────────────────────────────────────────
                       * isAdmin        — user is an admin
                       * isDesigner     — user role is designer
                       * isQc           — user role is qc
                       *
                       * isDesignerOnCase — this user is the assigned designer
                       * isQcOnCase       — this user is the assigned QC
                       *
                       * canActAsDesigner — true for designers always, and for QC
                       *                   members when they are the assigned designer
                       *                   on this specific case (dual-role).
                       *
                       * canDoQcActions  — true only for QC members who ARE the
                       *                   assigned QC on this case AND are NOT
                       *                   simultaneously the designer (prevents
                       *                   self-review).
                       */
                      const isAdmin = activeUserRole === "admin";
                      const isDesigner = activeUserRole === "designer";
                      const isQc = activeUserRole === "qc";

                      const isDesignerOnCase = c.designerId === activeUserId;
                      const isQcOnCase = c.qcId === activeUserId;

                      // A QC can act as designer on the case if they are
                      // the assigned designer (dual-role support).
                      const canActAsDesigner = isDesigner || (isQc && isDesignerOnCase);

                      // QC review actions are blocked if the QC is also
                      // the designer on this case (no self-review).
                      const canDoQcActions = isQc && isQcOnCase && !isDesignerOnCase;
                      const hasUnreadChat = Boolean(c.hasUnreadChat);

                      return (
                        <tr
                          key={c.id}
                          className={`cursor-pointer transition-colors border-l-2 ${c.status === "on_hold" ? "bg-red-50 hover:bg-red-100/80 border-l-red-500" : c.status === "submitted_to_client" ? "bg-amber-500/[0.04] hover:bg-amber-500/[0.08] border-l-amber-500 font-[10px]" : "hover:bg-muted/10 border-l-transparent"}`}
                          onClick={() => router.push(`/cases/${c.id}`)}
                        >
                          {dl.selectMode && (
                            <td className="w-8 px-3.5 py-1.5" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                aria-label={`Select case ${c.caseNumber || c.id}`}
                                checked={dl.selected.has(c.id)}
                                onChange={() => dl.toggle(c.id)}
                                className="h-4 w-4 rounded border-border cursor-pointer"
                              />
                            </td>
                          )}
                          {approveSelectMode && (
                            <td className="w-8 px-3.5 py-1.5" onClick={(e) => e.stopPropagation()}>
                              {approvableIdSet.has(c.id) ? (
                                <input
                                  type="checkbox"
                                  aria-label={`Select case ${c.caseNumber || c.id}`}
                                  checked={selectedApproveIds.has(c.id)}
                                  onChange={() => toggleApproveSelection(c.id)}
                                  className="h-4 w-4 rounded border-border text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                />
                              ) : (
                                <input type="checkbox" disabled className="h-4 w-4 rounded border-border opacity-30 cursor-not-allowed" />
                              )}
                            </td>
                          )}
                          <td className="px-3.5 py-1.5 text-[11px] font-semibold  text-primary">
                            <div className="flex items-center gap-1.5">
                              <Link
                                href={`/cases/${c.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="hover:underline cursor-pointer"
                              >
                                {c.caseNumber || c.id}
                              </Link>
                              {c.clientOutputDownloadedAt && (
                                <span
                                  className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700"
                                  title={`Output downloaded by the lab on ${new Date(c.clientOutputDownloadedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}${c.clientOutputDownloadedBy ? ` by ${c.clientOutputDownloadedBy}` : ""}`}
                                >
                                  Downloaded by lab
                                </span>
                              )}
                              {shouldShowChatIcon(c, currentUser) && (hasUnreadChat || (c.todayMessagesCount || 0) > 0) && (
                                <span className="relative inline-flex items-center shrink-0" title={hasUnreadChat ? "New Messages" : `${c.todayMessagesCount} messages today`}>
                                  <MessageSquare className={`h-3.5 w-3.5 shrink-0 ${hasUnreadChat ? "text-emerald-500" : "text-slate-400"}`} />
                                  {hasUnreadChat ? (
                                    <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                                    </span>
                                  ) : (
                                    <span className="absolute -top-1 -right-1.5 min-w-3 h-3 px-0.5 flex items-center justify-center rounded-full bg-red-500 text-white text-[8px] font-semibold  border border-white leading-none">
                                      {c.todayMessagesCount}
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3.5 py-1.5 text-[11px] text-black font-semibold whitespace-nowrap">{c.clientDisplayName || "—"}<br /> <span className="font-normal text-muted-foreground">{removeExtensionFromString(c.scanFileName || "—")}</span></td>
                          <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{c.category || "—"}</td>
                          <td className="px-3.5 py-1.5 text-[11px] text-foreground font-semibold">{restoration || "—"}</td>
                          <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground">
                            {hasImplantTeeth(c.category) ? (
                              <div className="flex flex-col">
                                <span>Imp: {toothNumbers.length ? `#${toothNumbers.join(", #")}` : "—"}</span>
                                {(() => {
                                  const subType = c.subTypeData as Record<string, unknown> | null | undefined;
                                  const cbToothNumbers = Array.isArray(subType?.crownBridgeTeeth) ? (subType.crownBridgeTeeth as number[]) : [];
                                  return cbToothNumbers.length > 0 && (
                                    <span>C&B: #{cbToothNumbers.join(", #")}</span>
                                  );
                                })()}
                              </div>
                            ) : (
                              toothNumbers.length ? `#${toothNumbers.join(", #")} (${toothSys === "USA" ? "Universal" : toothSys})` : "—"
                            )}
                          </td>
                          <td className="px-3.5 py-1.5">
                            <div className="flex items-center gap-1.5">
                              <StatusBadge status={c.status} role="internal" serviceType={c.serviceType ?? "design_only"} />
                              {c.autoApproved && (
                                <span className="text-[9px] font-semibold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 border border-amber-300 whitespace-nowrap">⏱ Auto</span>
                              )}
                            </div>
                          </td>
                          <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{c.designerName || "—"}</td>
                          <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap">{createdAtFormatted}</td>
                          <td className="px-3.5 py-1.5 text-[11px] text-muted-foreground whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                            <div className="flex gap-1.5 items-center flex-wrap">

                              {/* ── ADMIN BLOCK ─────────────────────────────── */}
                              {isAdmin && (
                                <>
                                  {c.status === "scan_received" && (
                                    <>
                                      <Button size="sm" variant="outline" disabled={isMutating}
                                        onClick={() => handleUpdate(c.id, { status: "scan_verified" }, "Scan validated · ready for allocation")}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm">
                                        <ShieldCheck className="h-3 w-3 mr-1" />Validate
                                      </Button>
                                      {needsDesign && <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} onPick={(dId) => handleUpdate(c.id, { designerId: dId }, "Allocated designer to case")} />}
                                    </>
                                  )}
                                  {needsDesign && c.status === "scan_not_verified" && (
                                    <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} onPick={(dId) => handleUpdate(c.id, { designerId: dId }, "Allocated designer to case")} />
                                  )}
                                  {needsDesign && (c.status === "scan_verified" || c.status === "allocated_to_designer" || c.status === "in_progress") && (
                                    !c.designerId ? (
                                      <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} onPick={(dId) => handleUpdate(c.id, { designerId: dId }, "Allocated designer to case")} />
                                    ) : (
                                      !c.qcId ? (
                                        <Button size="sm" variant="outline" disabled={isMutating} onClick={() => setAssignQcCaseId(c.id)}
                                          className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm">
                                          <UserPlus className="h-3 w-3 mr-1" /> Assign QC
                                        </Button>
                                      ) : (
                                        c.outputFile ? (
                                          <Button size="sm" variant="outline" disabled={isMutating}
                                            onClick={() => handleUpdate(c.id, { status: "internal_qc" }, "Submitted case to Internal QC")}
                                            className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-primary border-primary/50 text-white hover:bg-zinc-800">
                                            <ClipboardCheck className="h-3 w-3 mr-1" /> Send to QC
                                          </Button>
                                        ) : (
                                          <span className="text-[10px] text-amber-600/80 italic font-medium px-1">Awaiting design upload</span>
                                        )
                                      )
                                    )
                                  )}
                                  {c.status === "internal_qc" && (
                                    <div className="flex flex-wrap gap-1 items-center">
                                      <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "approve", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">✓ Approve</Button>
                                      <Button size="sm" variant="destructive" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "reject", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-red-600 hover:bg-red-700 shadow-sm">✗ Reject</Button>
                                      <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "feedback", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-amber-500 hover:bg-amber-600 text-white shadow-sm">💬 Feedback</Button>
                                    </div>
                                  )}
                                  {c.status === "client_feedback" && (
                                    <>
                                      <Button size="sm" variant="outline" disabled={isMutating}
                                        onClick={() => handleUpdate(c.id, { status: "in_progress" }, "Sent case back to design")}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider">Back to designer</Button>
                                      <Button size="sm" variant="outline" disabled={isMutating}
                                        onClick={(e) => { e.stopPropagation(); openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white border-none shadow-sm">
                                        <Upload className="h-3 w-3 mr-1" /> Upload & Apply
                                      </Button>
                                      <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} label="Re-allocate"
                                        onPick={(mId, role) => handleUpdate(c.id, role === "qc" ? { qcId: mId } : { designerId: mId, status: "in_progress" }, role === "qc" ? "Re-allocated QC lead to case" : "Re-allocated designer to case")} />
                                    </>
                                  )}
                                  {c.status === "client_reject" && (
                                    <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} label="Re-allocate"
                                      onPick={(mId, role) => handleUpdate(c.id, role === "qc" ? { qcId: mId } : { designerId: mId, status: "allocated_to_designer" }, role === "qc" ? "Re-allocated QC lead to rejected case" : "Re-allocated designer to rejected case")} />
                                  )}
                                  {c.status === "on_hold" && (
                                    <>
                                      <Button size="sm" disabled={isMutating}
                                        onClick={() => handleUpdate(c.id, { status: "scan_received" }, "Case resumed to active queue")}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                                        <RefreshCw className="h-3 w-3 mr-1" /> Resume Case
                                      </Button>
                                      {needsDesign && <AllocateMenu designers={designers} qcs={qcs} disabled={isMutating} label="Re-allocate"
                                        onPick={(mId, role) => handleUpdate(c.id, role === "qc" ? { qcId: mId } : { designerId: mId }, role === "qc" ? "Re-allocated QC lead to on-hold case" : "Allocated designer to on-hold case")} />}
                                    </>
                                  )}
                                </>
                              )}

                              {/* ── QC BLOCK ────────────────────────────────── */}
                              {/*
                               * QC has two possible roles on a case:
                               *   1. Acting as DESIGNER — when qcId+designerId both point to them
                               *      → handled in the DESIGNER BLOCK below via canActAsDesigner
                               *   2. Acting as QC REVIEWER — when only qcId points to them
                               *      → handled here, and blocked if they are also the designer
                               *
                               * Shared QC actions regardless of case assignment:
                               *   - Validate scan
                               *   - Self-allocate as designer (if no designer yet)
                               *   - Self-assign as QC (if no QC yet)
                               */}
                              {isQc && (
                                <>
                                  {/* Validate scan */}
                                  {c.status === "scan_received" && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "scan_verified" }, "Scan validated · ready for allocation")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm">
                                      <ShieldCheck className="h-3 w-3 mr-1" /> Validate
                                    </Button>
                                  )}

                                  {/* Self-allocate as designer when no designer is assigned */}
                                  {needsDesign && !c.designerId && (c.status === "scan_received" || c.status === "scan_verified" || c.status === "on_hold") && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { designerId: activeUserId }, "Allocated case to yourself as designer")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                                      <UserPlus className="h-3 w-3 shrink-0" />
                                      <span>Take as Designer</span>
                                    </Button>
                                  )}

                                  {/* Allocate or re-allocate to a specific designer/QC */}
                                  {needsDesign && (c.status === "scan_received" || c.status === "scan_verified" || c.status === "on_hold" || c.status === "client_reject" || c.status === "client_feedback" || c.status === "change_requested") && (
                                    <AllocateMenu
                                      designers={designers}
                                      qcs={qcs}
                                      label={["on_hold", "client_reject", "client_feedback", "change_requested"].includes(c.status) ? "Re-allocate" : "Allocate"}
                                      onPick={(mId, role) => {
                                        if (role === "qc") {
                                          handleUpdate(c.id, { qcId: mId }, "Allocated QC lead to case");
                                        } else {
                                          const nextStatus = c.status === "client_reject" ? "allocated_to_designer" : undefined;
                                          handleUpdate(c.id, nextStatus ? { designerId: mId, status: nextStatus } : { designerId: mId }, "Allocated designer to case");
                                        }
                                      }}
                                      disabled={isMutating}
                                    />
                                  )}

                                  {/* Self-assign as QC when no QC is assigned yet */}
                                  {needsDesign && !c.qcId && (c.status === "scan_verified" || c.status === "allocated_to_designer" || c.status === "in_progress" || c.status === "internal_qc") && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { qcId: activeUserId }, "Assigned yourself as QC")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm">
                                      <UserPlus className="h-3 w-3 mr-1" /> Assign QC to Self
                                    </Button>
                                  )}

                                  {/* QC review actions — only when assigned as QC AND not also the designer */}
                                  {canDoQcActions && c.status === "internal_qc" && (
                                    <div className="flex flex-wrap gap-1 items-center">
                                      <Button size="sm" variant="outline" disabled={isMutating}
                                        onClick={(e) => { e.stopPropagation(); void openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white border-none shadow-sm">
                                        <Upload className="h-3 w-3 mr-1" /> Upload Design
                                      </Button>
                                      <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "approve", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">✓ Approve</Button>
                                      <Button size="sm" variant="destructive" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "reject", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-red-600 hover:bg-red-700 shadow-sm">✗ Reject</Button>
                                      <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                        onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "feedback", c.caseNumber); }}
                                        className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-amber-500 hover:bg-amber-600 text-white shadow-sm">💬 Feedback</Button>
                                    </div>
                                  )}

                                  {/* Self-Approve: QC is also the designer on this case */}
                                  {isQcOnCase && isDesignerOnCase && c.status === "internal_qc" && (
                                    <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                      onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "approve", c.caseNumber); }}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                                      ✓ Self-Approve
                                    </Button>
                                  )}
                                  {c.status === "on_hold" && (c.qcId === activeUserId || c.designerId === activeUserId) && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "scan_received" }, "Case resumed to active queue")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold  uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                                      <RefreshCw className="h-3 w-3 mr-1" /> Resume Case
                                    </Button>
                                  )}

                                  {/* Change request processing actions for QC lead */}
                                  {c.qcId === activeUserId && c.status === "change_requested" && (
                                    <div className="flex gap-1.5 items-center">
                                      <Button
                                        size="sm"
                                        disabled={isMutating}
                                        onClick={() => handleUpdate(c.id, { status: "client_feedback" }, "Accepted change request")}
                                        className="h-7 text-[10px] px-2.5 font-semibold bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm transition-all"
                                      >
                                        Accept Request
                                      </Button>
                                      <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={isMutating}
                                        onClick={() => handleUpdate(c.id, { status: "submitted_to_client" }, "Declined change request")}
                                        className="h-7 text-[10px] px-2.5 font-semibold text-red-600 border-red-200 hover:bg-red-50 shadow-sm"
                                      >
                                        Decline Request
                                      </Button>
                                    </div>
                                  )}
                                </>
                              )}

                              {/* ── DESIGNER BLOCK ──────────────────────────── */}
                              {/*
                               * canActAsDesigner is true for:
                               *   - role === "designer" (always)
                               *   - role === "qc" AND they are the designated designerId on this case
                               *
                               * This block handles all design-side workflow:
                               *   validate → self-allocate → start work → upload design → assign QC → send to QC
                               */}
                              {canActAsDesigner && (
                                <>
                                  {/* If case is on hold, show Resume */}
                                  {isDesignerOnCase && c.status === "on_hold" && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "scan_received" }, "Case resumed to active queue")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                                      <RefreshCw className="h-3 w-3 mr-1" /> Resume Case
                                    </Button>
                                  )}

                                  {/* If case has client feedback, show Upload Design + Apply Feedback */}
                                  {isDesignerOnCase && c.status === "client_feedback" && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={(e) => { e.stopPropagation(); void openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm">
                                      <Upload className="h-3 w-3 mr-1" /> Upload & Apply
                                    </Button>
                                  )}

                                  {/* Step 1: Validate (if scan received and no designer is allocated yet) */}
                                  {isDesigner && !c.designerId && c.status === "scan_received" && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "scan_verified" }, "Scan validated · ready for allocation")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm">
                                      <ShieldCheck className="h-3 w-3 mr-1" /> Validate
                                    </Button>
                                  )}

                                  {/* Step 2: Allocate to Self (if scan is verified and no designer is allocated yet) */}
                                  {needsDesign && isDesigner && !c.designerId && c.status === "scan_verified" && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { designerId: activeUserId }, "Allocated case to yourself")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm inline-flex items-center gap-1 whitespace-nowrap shrink-0">
                                      <UserPlus className="h-3 w-3 shrink-0" />
                                      <span>Allocate to Self</span>
                                    </Button>
                                  )}

                                  {/* Step 3: Start Work — requires validation done (scan_verified) and designer assigned */}
                                  {isDesignerOnCase && (c.status === "scan_verified" || c.status === "allocated_to_designer") && (
                                    <Button size="sm" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "in_progress" }, "Started design work")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm">
                                      Start Work
                                    </Button>
                                  )}

                                  {/* Step 4: Upload Design (if in progress) — first upload or re-upload */}
                                  {isDesignerOnCase && c.status === "in_progress" && !c.outputFile && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={(e) => { e.stopPropagation(); void openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-primary border-primary/50 text-white hover:bg-zinc-800">
                                      <Upload className="h-3 w-3 mr-1" /> Upload Design
                                    </Button>
                                  )}
                                  {isDesignerOnCase && c.status === "in_progress" && c.outputFile && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={(e) => { e.stopPropagation(); void openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white border-none shadow-sm">
                                      <RefreshCw className="h-3 w-3 mr-1" /> Re-upload
                                    </Button>
                                  )}

                                  {/* Step 5a: Assign QC (if in progress, design is uploaded, and no QC assigned yet) */}
                                  {isDesignerOnCase && c.status === "in_progress" && c.outputFile && !c.qcId && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={() => setAssignQcCaseId(c.id)}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-emerald-600 hover:bg-emerald-700 text-white border-none shadow-sm">
                                      <UserPlus className="h-3 w-3 mr-1" /> Assign QC
                                    </Button>
                                  )}

                                  {/* Step 5b: Send to QC (if in progress, design is uploaded, and QC is assigned) */}
                                  {isDesignerOnCase && c.status === "in_progress" && c.outputFile && c.qcId && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={() => handleUpdate(c.id, { status: "internal_qc" }, "Submitted case to Internal QC")}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-primary border-primary/50 text-white hover:bg-zinc-800">
                                      <ClipboardCheck className="h-3 w-3 mr-1" /> Send to QC
                                    </Button>
                                  )}

                                  {/* If in internal_qc and user is a pure designer, show status text */}
                                  {isDesignerOnCase && !isQc && c.status === "internal_qc" && (
                                    <span className="text-[11px] text-amber-600 italic px-1">In QC Review</span>
                                  )}
                                  {/* QC acting as designer: can re-upload during internal_qc */}
                                  {isDesignerOnCase && isQc && c.status === "internal_qc" && (
                                    <Button size="sm" variant="outline" disabled={isMutating}
                                      onClick={(e) => { e.stopPropagation(); void openDesignUploadDialog(c.id, c.caseNumber, c.clientId); }}
                                      className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-indigo-600 hover:bg-indigo-700 text-white border-none shadow-sm">
                                      <Upload className="h-3 w-3 mr-1" /> Upload Design
                                    </Button>
                                  )}
                                </>
                              )}

                              {/* Hold — available to any assigned/admin user at any stage other than on_hold/approved/delivered */}
                              {!["on_hold", "approved", "delivered", "cancelled"].includes(c.status) && (isAdmin || (isQc && (isQcOnCase || isDesignerOnCase)) || (isDesigner && isDesignerOnCase)) && (
                                <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                  onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "hold", c.caseNumber, c.clientId ?? undefined); }}
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-gray-500 hover:bg-gray-600 text-white shadow-sm">
                                  <PauseCircle className="h-3 w-3 mr-1" /> Hold
                                </Button>
                              )}

                              {/* Cancel — admin only, any stage short of a terminal outcome */}
                              {isAdmin && canAdminCancelCase(c.status) && (
                                <Button size="sm" disabled={isMutating || !!pendingCaseAction}
                                  onClick={(e) => { e.stopPropagation(); openCaseActionDialog(c.id, "cancel", c.caseNumber); }}
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider bg-red-600 hover:bg-red-700 text-white shadow-sm">
                                  <Ban className="h-3 w-3 mr-1" /> Cancel
                                </Button>
                              )}

                              {/* Undo — one-step safety net for accidental status changes */}
                              {c.status === "internal_qc" && isDesignerOnCase && (
                                <Button size="sm" variant="outline" disabled={isMutating}
                                  onClick={() => handleUpdate(c.id, { status: "in_progress" }, "Reverted to In Progress")}
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider text-amber-700 border-amber-300 hover:bg-amber-50">
                                  <Undo2 className="h-3 w-3 mr-1" /> Undo
                                </Button>
                              )}
                              {c.status === "submitted_to_client" && (isAdmin || isDesignerOnCase || isQcOnCase) && (
                                <Button size="sm" variant="outline" disabled={isMutating}
                                  onClick={() => handleUpdate(c.id, { status: "internal_qc" }, "Reverted to Internal QC")}
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold uppercase tracking-wider text-amber-700 border-amber-300 hover:bg-amber-50">
                                  <Undo2 className="h-3 w-3 mr-1" /> Undo
                                </Button>
                              )}

                              {/* Read-only states visible to any assigned member */}
                              {c.status === "submitted_to_client" && (isDesignerOnCase || isQcOnCase || isAdmin) && (
                                <span className="text-[11px] text-muted-foreground italic px-1">awaiting client…</span>
                              )}
                              {(c.status === "approved" || c.status === "delivered") && (isDesignerOnCase || isQcOnCase || isAdmin) && (
                                <span className="text-[11px] text-green-600 font-semibold px-1">Completed</span>
                              )}

                              {((c.status === "internal_qc" && c.serviceType === "design_milling") || (c.status === "scan_verified" && !needsDesign)) && (isAdmin || isQc || isDesigner) && (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  onClick={(e) => { e.stopPropagation(); setAssignMillingCase(c); }}
                                  className="h-7 text-[10px] px-2.5 gap-1"
                                >
                                  <Factory className="h-3 w-3" />
                                  Select Milling Centre
                                </Button>
                              )}

                              {activeUser && !["admin", "qc", "designer"].includes(activeUserRole) && (
                                <span className="text-[11px] text-muted-foreground italic">Read-only</span>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                  {!isLoading && !isFetching && filtered.length === 0 && (
                    <tr><td colSpan={approveSelectMode || dl.selectMode ? 10 : 9} className="px-3.5 py-6 text-center text-xs text-muted-foreground">No cases match your filters</td></tr>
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
                    <><RefreshCw className="h-3.5 w-3.5 animate-spin mr-1" />Loading...</>
                  ) : (
                    "Load more cases"
                  )}
                </Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Case Action Dialog (reject / feedback / hold) */}
      <Dialog open={!!pendingCaseAction} onOpenChange={(open) => { if (!open) closeCaseActionDialog(); }}>
        <DialogContent className="sm:max-w-[560px] bg-primary border-primary/50 text-white shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold  text-white flex items-center gap-2">
              {pendingCaseAction ? CASE_ACTIONS[pendingCaseAction.action].title : "Case Action"}
            </DialogTitle>
            <p className="text-xs text-zinc-300">
              {pendingCaseAction
                ? pendingApproveIsMilling
                  ? "Complete the QC checklist, then select a milling centre to send this case into production. No client approval is needed for Design + Milling."
                  : CASE_ACTIONS[pendingCaseAction.action].description
                : ""}
              {pendingCaseAction?.caseNumber ? ` Case ${pendingCaseAction.caseNumber}.` : ""}
            </p>
          </DialogHeader>
          {pendingCaseAction?.action === "approve" && (
            <div className="grid gap-2.5 py-3 border-t border-b border-white/10">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-zinc-300">Quality Checklist</p>
                <button
                  type="button"
                  onClick={() => {
                    const allChecked = QC_CHECKLIST.every((item) => approveChecklist[item])
                    setApproveChecklist(Object.fromEntries(QC_CHECKLIST.map((item) => [item, !allChecked])))
                  }}
                  className="text-[10px] font-semibold text-emerald-400 hover:text-emerald-300 underline underline-offset-2 transition-colors"
                >
                  {QC_CHECKLIST.every((item) => approveChecklist[item]) ? "Deselect All" : "Select All"}
                </button>
              </div>
              <div className="grid gap-2">
                {QC_CHECKLIST.map((item) => {
                  const itemId = `qc-approve-check-${item.replace(/\s+/g, "-").toLowerCase()}`
                  return (
                    <label
                      key={item}
                      htmlFor={itemId}
                      className="flex items-start gap-2 rounded-md border border-white/10 bg-white/5 px-3 py-2 text-white"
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
                        className="mt-0.5 h-4 w-4 rounded border-white/30 text-emerald-500 focus:ring-emerald-500"
                      />
                      <span className="text-xs font-medium leading-5">{item}</span>
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          {pendingCaseAction && CASE_ACTIONS[pendingCaseAction.action].reasonKey && (
            <div className="grid gap-3 py-4">
              <Label htmlFor="case-action-reason" className="text-sm font-semibold text-zinc-200">
                {CASE_ACTIONS[pendingCaseAction.action].reasonLabel}
              </Label>
              {pendingCaseAction.action === "hold" ? (
                <div className="space-y-3">
                  <Select value={holdReasonSelect} onValueChange={setHoldReasonSelect}>
                    <SelectTrigger className="w-full bg-primary/80 border-primary-50/50 text-white focus:ring-emerald-500">
                      <SelectValue placeholder="Select a hold reason..." />
                    </SelectTrigger>
                    <SelectContent className="bg-zinc-950 border border-zinc-800 text-white shadow-2xl">
                      {HOLD_REASONS.map((reason) => (
                        <SelectItem key={reason} value={reason} className="hover:bg-zinc-800 focus:bg-zinc-800 cursor-pointer">
                          {reason}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {holdReasonSelect === "Other (please specify)" && (
                    <Textarea
                      id="case-action-reason"
                      value={caseActionReason}
                      onChange={(e) => setCaseActionReason(e.target.value)}
                      placeholder="Please specify other hold reason details..."
                      className="min-h-[100px] bg-primary/80 border-primary-50/50 text-white placeholder:text-zinc-400 focus-visible:ring-emerald-500"
                    />
                  )}

                  {pendingCaseAction.clientId && (
                    <HoldImagesField
                      caseId={pendingCaseAction.caseId}
                      clientId={pendingCaseAction.clientId}
                      value={holdImagesPending}
                      onChange={setHoldImagesPending}
                      onUploadingChange={setIsUploadingHoldImages}
                      theme="dark"
                    />
                  )}
                </div>
              ) : (
                <Textarea
                  id="case-action-reason"
                  value={caseActionReason}
                  onChange={(e) => setCaseActionReason(e.target.value)}
                  placeholder={`Add ${CASE_ACTIONS[pendingCaseAction.action].reasonLabel?.toLowerCase()}`}
                  className="min-h-[120px] bg-primary/80 border-primary-50/50 text-white placeholder:text-zinc-400 focus-visible:ring-emerald-500"
                />
              )}
            </div>
          )}
          {pendingCaseAction?.action === "cancel" && cancelCharge && (
            <CancelChargeField value={cancelCharge.percent} onChange={(percent) => setCancelCharge({ percent })} />
          )}
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="ghost" onClick={closeCaseActionDialog} className="text-white hover:bg-zinc-800"
              disabled={updatingId === pendingCaseAction?.caseId}>Cancel</Button>
            <Button
              disabled={
                updatingId === pendingCaseAction?.caseId ||
                (pendingCaseAction?.action === "cancel" && cancelCharge?.percent === null) ||
                (pendingCaseAction
                  ? pendingCaseAction.action === "hold"
                    ? !holdReasonSelect || isUploadingHoldImages || (holdReasonSelect === "Other (please specify)" && !caseActionReason.trim())
                    : pendingCaseAction.action === "approve"
                      ? !QC_CHECKLIST.every((item) => approveChecklist[item])
                      : Boolean(
                        CASE_ACTIONS[pendingCaseAction.action].reasonKey
                        && !CASE_ACTIONS[pendingCaseAction.action].optionalReason
                        && !caseActionReason.trim()
                      )
                  : true)
              }
              onClick={confirmCaseAction}
              className={
                pendingCaseAction?.action === "cancel" ? "bg-red-600 hover:bg-red-700 text-white font-semibold"
                  : pendingCaseAction?.action === "reject" ? "bg-red-600 hover:bg-red-700 text-white font-semibold"
                  : pendingCaseAction?.action === "hold" ? "bg-gray-600 hover:bg-gray-700 text-white font-semibold"
                    : pendingCaseAction?.action === "feedback" ? "bg-amber-500 hover:bg-amber-600 text-white font-semibold"
                      : "bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
              }>
              {pendingCaseAction ? CASE_ACTIONS[pendingCaseAction.action].confirmLabel : "Confirm"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Design Upload Dialog */}
      <Dialog open={!!designUploadCaseId} onOpenChange={(open) => { if (!open) closeDesignUploadDialog(); }}>
        <DialogContent className="sm:max-w-[520px] bg-white border-gray-200 text-black shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-lg font-medium text-black flex items-center gap-2">
              Upload Design
            </DialogTitle>
            <p className="text-xs text-gray-700">
              Add the design notes and upload the case design file{designUploadCaseNumber ? ` for case ${designUploadCaseNumber}.` : "."}
            </p>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <Label htmlFor="design-note" className="text-sm font-semibold text-gray-700">Case Note <span className="text-xs font-normal text-gray-500">(Optional)</span></Label>
              <Textarea id="design-note" value={designUploadNote} onChange={(e) => setDesignUploadNote(e.target.value)}
                placeholder="Add case design notes..."
                className="min-h-[120px] bg-gray-100 border-gray-200 text-gray-900 placeholder:text-zinc-400" />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="design-file" className="text-sm font-semibold text-gray-700">
                Case Output File
                {designUploadScanNames.length > 0 && (
                  <span className="ml-2 text-[11px] font-normal text-gray-500">
                    (must match{designUploadScanNames.length > 1 ? " one of" : ""}:{" "}
                    <span className="font-mono text-indigo-700">{designUploadScanNames.join(", ")}</span>)
                  </span>
                )}
              </Label>
              <Input id="design-file" ref={designUploadInputRef} type="file"
                onChange={(e) => setDesignUploadFile(e.target.files?.[0] || null)}
                className="bg-gray-100 border-gray-200 text-gray-900 file:text-white file:bg-emerald-600 file:border-none file:rounded-md file:px-2 file:py-2" />
              {designUploadFile && (
                <p className={`text-xs font-medium ${designUploadNameMismatch ? "text-red-600" : "text-gray-700"}`}>
                  Selected: {designUploadFile.name}
                  {designUploadNameMismatch && (
                    <span className="ml-1">— name must match case file</span>
                  )}
                </p>
              )}
              {isDesignUploading && designUploadProgress > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="flex justify-between text-[11px] text-gray-500">
                    <span>Uploading case file…</span>
                    <span>{designUploadProgress}%</span>
                  </div>
                  <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-emerald-500 rounded-full transition-all duration-200" style={{ width: `${designUploadProgress}%` }} />
                  </div>
                </div>
              )}
            </div>
            <div className="grid gap-2 mt-1">
              <Label htmlFor="preview-file" className="text-sm font-semibold text-gray-700">
                Preview Files (HTML or Image - Optional, up to {MAX_PREVIEW_FILES} total)
              </Label>
              <Input id="preview-file" ref={previewUploadInputRef} type="file" multiple
                accept=".html,.htm,.png,.jpg,.jpeg,.webp,.gif,.bmp,.tiff,.tif,.svg,.heic,.heif,.ico"
                disabled={designUploadExistingPreviewCount + designUploadPreviewFiles.length >= MAX_PREVIEW_FILES}
                onChange={(e) => {
                  const files = Array.from(e.target.files || []);
                  if (previewUploadInputRef.current) previewUploadInputRef.current.value = "";
                  if (files.length === 0) return;

                  const remaining = MAX_PREVIEW_FILES - designUploadExistingPreviewCount - designUploadPreviewFiles.length;
                  if (remaining <= 0) {
                    toast.error(`A case can have at most ${MAX_PREVIEW_FILES} preview files.`);
                    return;
                  }

                  const accepted: File[] = [];
                  for (const file of files) {
                    if (accepted.length >= remaining) {
                      toast.error(`Only ${remaining} more preview file(s) can be added (max ${MAX_PREVIEW_FILES}).`);
                      break;
                    }
                    const check = validatePreviewFile(file);
                    if (!check.isValid) {
                      toast.error(`${file.name}: ${check.error || "Invalid preview file"}`);
                      continue;
                    }
                    accepted.push(file);
                  }
                  if (accepted.length > 0) {
                    setDesignUploadPreviewFiles((prev) => [...prev, ...accepted]);
                  }
                }}
                className="bg-gray-100 border-gray-200 text-gray-900 file:text-white file:bg-indigo-600 file:border-none file:rounded-md file:px-3 file:py-2" />
              {designUploadPreviewFiles.length > 0 && (
                <ul className="space-y-1">
                  {designUploadPreviewFiles.map((file, index) => (
                    <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 text-xs text-gray-700 bg-gray-100 rounded-md px-2 py-1">
                      <span className="truncate">{file.name}</span>
                      {!isDesignUploading && (
                        <button
                          type="button"
                          onClick={() => setDesignUploadPreviewFiles((prev) => prev.filter((_, i) => i !== index))}
                          className="text-gray-500 hover:text-red-600 shrink-0"
                          title="Remove"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {isDesignUploading && designUploadPreviewFiles.length > 0 && previewUploadProgress > 0 && (
                <div className="space-y-1 pt-1">
                  <div className="flex justify-between text-[11px] text-gray-500">
                    <span>Uploading preview file…</span>
                    <span>{previewUploadProgress}%</span>
                  </div>
                  <div className="h-1.5 bg-gray-200 rounded-full overflow-hidden">
                    <div className="h-full bg-indigo-500 rounded-full transition-all duration-200" style={{ width: `${previewUploadProgress}%` }} />
                  </div>
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="ghost" onClick={closeDesignUploadDialog} className="text-gray-700 hover:bg-zinc-100 hover:text-black" disabled={isDesignUploading}>Cancel</Button>
            <Button disabled={isDesignUploading} onClick={confirmDesignUpload} className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
              {isDesignUploading ? `Uploading… ${designUploadProgress > 0 ? designUploadProgress + "%" : ""}` : "Confirm Upload"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Approve All (bypass checklist) Confirmation Dialog */}
      <Dialog open={showApproveAllModal} onOpenChange={(o) => { if (!o && !isBulkApproving) setShowApproveAllModal(false); }}>
        <DialogContent className="sm:max-w-[480px] bg-primary border-primary/50 text-white shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold text-white flex items-center gap-2">
              <ClipboardCheck className="h-5 w-5 text-emerald-500" /> Approve Selected Cases
            </DialogTitle>
          </DialogHeader>
          <p className="text-sm text-zinc-200 py-2">
            Approve all {selectedApproveIds.size} selected case{selectedApproveIds.size === 1 ? "" : "s"} at once,
            bypassing the QC checklist. Their status will change to <span className="font-semibold text-emerald-400">Client Review</span>.
          </p>
          <div className="flex justify-end gap-2 mt-4">
            <Button
              variant="ghost"
              onClick={exitApproveSelectMode}
              disabled={isBulkApproving}
              className="text-white hover:bg-zinc-800"
            >
              Approve manually
            </Button>
            <Button
              onClick={handleApproveAllSelected}
              disabled={isBulkApproving || selectedApproveIds.size === 0}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
            >
              {isBulkApproving ? "Approving…" : "Approve all"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Assign QC Dialog */}
      <Dialog open={!!assignQcCaseId} onOpenChange={(o) => { if (!o) { setAssignQcCaseId(null); setSelectedQcId(""); } }}>
        <DialogContent className="sm:max-w-[425px] bg-primary border-primary/50 text-white shadow-xl">
          <DialogHeader>
            <DialogTitle className="text-xl font-semibold  text-white flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-emerald-500" /> Assign QC Lead
            </DialogTitle>
            <p className="text-xs text-zinc-300">Select an active Quality Control team member to allocate to this case.</p>
          </DialogHeader>
          <div className="grid gap-4 py-4">
            <div className="grid gap-2">
              <label htmlFor="qc-select" className="text-sm font-semibold text-zinc-200">QC Member</label>
              <Select value={selectedQcId} onValueChange={setSelectedQcId}>
                <SelectTrigger id="qc-select" className="bg-primary/80 border-primary-50/50 text-white">
                  <SelectValue placeholder="Select QC Lead" />
                </SelectTrigger>
                <SelectContent className="bg-primary border-primary-50/50 text-white">
                  {qcs.map((qc) => (
                    <SelectItem key={qc.id} value={qc.id} className="text-white focus:bg-emerald-600 focus:text-white cursor-pointer">
                      {qc.fullName || qc.email}
                    </SelectItem>
                  ))}
                  {qcs.length === 0 && <p className="text-xs p-2 text-zinc-400">No active QC leads found.</p>}
                </SelectContent>
              </Select>
            </div>
          </div>
          <div className="flex justify-end gap-2 mt-4">
            <Button variant="ghost" onClick={() => { setAssignQcCaseId(null); setSelectedQcId(""); }} className="text-white hover:bg-zinc-800">Cancel</Button>
            <Button disabled={!selectedQcId || updatingId === assignQcCaseId}
              onClick={async () => {
                if (!assignQcCaseId || !selectedQcId) return;
                await handleUpdate(assignQcCaseId, { qcId: selectedQcId }, "Successfully assigned QC lead");
                setAssignQcCaseId(null);
                setSelectedQcId("");
              }}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-semibold">
              Assign QC
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <BulkDownloadDialog
        open={dlDialogOpen}
        onOpenChange={setDlDialogOpen}
        scope="internal_files"
        caseIds={Array.from(dl.selected)}
        onStarted={dl.exit}
        canReset={activeUserRole === "admin"}
      />

      <BulkOutputUploadModal
        open={bulkUploadOpen}
        onOpenChange={setBulkUploadOpen}
        userRole={activeUserRole}
        qcOptions={qcs.map((q) => ({ id: q.id, name: q.fullName || q.email || "QC" }))}
        onCompleted={() => fetchCases()}
      />

      {assignMillingCase && (
        <AssignMillingCenterDialog
          caseId={assignMillingCase.id}
          caseNumber={assignMillingCase.caseNumber}
          open={!!assignMillingCase}
          onOpenChange={(o) => !o && setAssignMillingCase(null)}
          onAssigned={() => fetchCases(false)}
        />
      )}
    </>
  );
}

function AllocateMenu({ designers, qcs, onPick, disabled, label = "Allocate" }: { designers: OpsMember[]; qcs: OpsMember[]; onPick: (memberId: string, role: "designer" | "qc") => void; disabled?: boolean; label?: string }) {
  const hasAny = designers.length > 0 || qcs.length > 0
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
          <SelectItem value="none" disabled className="bg-primary text-white/50 cursor-not-allowed">
            No active members
          </SelectItem>
        )}
        {designers.length > 0 && (
          <SelectGroup>
            <SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">Designers</SelectLabel>
            {designers.map((d) => (
              <SelectItem key={d.id} value={d.id} className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer">
                {d.fullName || d.email}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
        {designers.length > 0 && qcs.length > 0 && <SelectSeparator className="bg-white/20" />}
        {qcs.length > 0 && (
          <SelectGroup>
            <SelectLabel className="text-white/60 text-[9px] uppercase tracking-wider px-2 py-1">QC</SelectLabel>
            {qcs.map((q) => (
              <SelectItem key={q.id} value={q.id} className="bg-primary text-white focus:bg-emerald-600 focus:text-white cursor-pointer">
                {q.fullName || q.email}
              </SelectItem>
            ))}
          </SelectGroup>
        )}
      </SelectContent>
    </Select>
  );
}
