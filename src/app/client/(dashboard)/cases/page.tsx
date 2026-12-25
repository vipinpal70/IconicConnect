/* eslint-disable react-hooks/set-state-in-effect, @typescript-eslint/no-explicit-any */
"use client";

import { useCaseChatBadges } from "@/src/hooks/useCaseChatBadges";
import { useLiveCases } from "@/src/hooks/useLiveCases";
import { UpdatesAvailable } from "@/src/components/UpdatesAvailable";
import { useMemo, useState, useRef, useEffect } from "react";
import { Card, CardContent } from "@/src/components/ui/card";
import { Button } from "@/src/components/ui/button";
import { Input } from "@/src/components/ui/input";
import { StatusBadge } from "@/src/components/StatusBadge";
import { ToothChart } from "@/src/components/ToothChart";
import { ThreeShapeImport } from "@/src/components/ThreeShapeImport/ThreeShapeImport";
import { BulkDownloadDialog } from "@/src/components/bulk-download/BulkDownloadDialog";
import { useBulkSelection } from "@/src/components/bulk-download/useBulkSelection";
import { Plus, Search, Download, Upload, X, FileArchive, RefreshCw, MessageSquare, Loader2, PauseCircle, Factory, Ban } from "lucide-react";
import { downloadCSV, extractCaseTeethInfo } from "@/src/lib/export-csv";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { LAB_STATUS_FILTERS, describeSince, findStatusFilter, readCaseListLink, rowMatchesSince, type CaseListSince } from "@/src/lib/case-status-groups";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/src/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/src/components/ui/tabs";
import { Label } from "@/src/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/src/components/ui/select";
import { Textarea } from "@/src/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/src/components/ui/radio-group";
import { toast } from "sonner";
import { uploadFileInChunks } from "@/src/lib/upload-utils";
import type { ServiceType } from "@/src/lib/case-status-mapping";
import { HOLD_REASONS, canClientCancelCase } from "@/src/lib/case-utils";
import { CASE_HIERARCHY, isImplantFamily, initialSubTypeData, buildEnabledKeySet, isCategoryAvailable, isFieldOptionEnabled, formatModelSummary, getOrderedTeeth, hasImplantTeeth, isModelCategory } from "@/src/lib/case-hierarchy";
import { EMPTY_MILLING_FIELDS, MillingFields, addressLine, millingPayload, type MillingFieldsValue } from "@/src/components/MillingFields";
import { isMilled } from "@/src/lib/case-rules";
import type { PriceListEntryFull } from "@/src/lib/price-list-shared";

const HOLDABLE_STATUSES = ["scan_received", "scan_not_verified", "scan_verified"];

const SERVICE_TYPE_COPY: Record<ServiceType, { label: string; description: string }> = {
  design_only: { label: "Design Only", description: "Iconic delivers design files digitally" },
  design_milling: { label: "Design + Milling", description: "Iconic designs, then mills and ships the physical product" },
  milling_only: { label: "Milling Only", description: "Upload your finished design file — we mill and ship the physical product, no design work included" },
};

interface BulkRow {
  fileName: string;
  file: File;
  serviceType: ServiceType;
  category: string;
  subTypeData: Record<string, any>;
  modelRequired: "yes" | "no" | null;
  teeth: number[];
  toothSystem: "USA" | "FDI";
  notes: string;
  milling: MillingFieldsValue;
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
  const maxLimit = 5 * 1024 * 1024 * 1024; // 5GB
  if (file.size > maxLimit) {
    return { isValid: false, error: `File size exceeds the 5GB limit. Size: ${(file.size / 1024 / 1024 / 1024).toFixed(2)} GB` };
  }

  const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
  const allowedExtensions = [
    '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.tiff', '.tif', '.svg', '.heic', '.heif', '.ico',
    '.mp4', '.mkv', '.avi', '.mov', '.webm', '.wmv', '.flv', '.3gp', '.mpeg', '.mpg',
    '.pdf',
    '.zip',
    '.doc', '.docx',
    '.txt',
    '.html', '.htm'
  ];

  if (!allowedExtensions.includes(ext)) {
    return { isValid: false, error: `File type "${ext}" is not supported.` };
  }

  return { isValid: true };
};

const validateTeethLibraryFile = (file: File): { isValid: boolean; error?: string } => {
  const maxLimit = 5 * 1024 * 1024 * 1024; // 5GB
  if (file.size > maxLimit) {
    return { isValid: false, error: `Teeth library file size exceeds the 5GB limit. Size: ${(file.size / 1024 / 1024 / 1024).toFixed(2)} GB` };
  }

  const ext = file.name.substring(file.name.lastIndexOf('.')).toLowerCase();
  const allowedExtensions = ['.dme', '.zip'];

  if (!allowedExtensions.includes(ext)) {
    return { isValid: false, error: `File type "${ext}" is not supported. Only .dme or .zip files are allowed for custom teeth libraries.` };
  }

  return { isValid: true };
};

// Status buttons: "In Progress" (the dashboard card), then one per status group, the same groups as the
// dashboard cards (src/lib/case-status-groups.ts). The button value is also the ?status= of a card link.

// Cases load 100 per page, newest first; "Load more" keeps appending pages with no overall cap.
const CASES_PAGE_SIZE = 100;

// Snapshot of the filter bar that was last sent to the server. The inputs only
// update local state; "Fetch" copies them here and re-queries /api/cases so the
// result spans every case, not just the page already loaded.
// `since`: from a dashboard card — received / approved / closed since the period start.
type AppliedCaseFilters = { search: string; statuses: string[]; category: string; from: string; to: string; since: CaseListSince | null };
const EMPTY_CASE_FILTERS: AppliedCaseFilters = { search: "", statuses: [], category: "", from: "", to: "", since: null };

function buildCasesQuery(f: AppliedCaseFilters, limit: number, page = 1): string {
  const p = new URLSearchParams({ limit: String(limit), page: String(page) });
  if (f.search) p.set("search", f.search);
  if (f.statuses.length) p.set("statuses", f.statuses.join(","));
  if (f.category) p.set("category", f.category);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (f.since) {
    p.set("since", f.since.at);
    p.set("sinceBy", f.since.by);
  }
  return `/api/cases?${p.toString()}`;
}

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

const hasAllRequiredCaseFields = (
  category: string,
  subTypeData: Record<string, any>,
  notes: string,
  teeth: number[],
  uploadedFile: unknown,
  crownBridgeTeeth?: number[],
  modelRequired?: "yes" | "no" | null
) => {
  const fields = CASE_HIERARCHY[category as keyof typeof CASE_HIERARCHY]?.fields || []
  // Only the primary Case Type (caseType/caseType1) is non-optional in
  // CASE_HIERARCHY now — every secondary field (Arch, Occlusion, the
  // Implant Crown & Bridge attachment) is optional and no longer blocks
  // submission (case-modification-plan.md §3, revised).
  const allDynamicFieldsSelected = fields.every((field: any) => field.optional || Boolean(subTypeData[field.name]))

  // Tooth selection is optional for "3D Model" cases unless Die = Yes, in
  // which case the "Die Selection" tooth chart is required (see
  // 3d-model-implement-plan.md §8). Every other category still requires it.
  const teethValid = category === "3D Model" ? (subTypeData.die !== "Yes" || teeth.length > 0) : teeth.length > 0

  // modelRequired doesn't apply to 3D Model; everywhere else the lab must
  // actively pick Yes/No (case-modification-plan.md §1).
  const modelRequiredValid = category === "3D Model" || modelRequired === "yes" || modelRequired === "no"

  return Boolean(
    category &&
    uploadedFile &&
    allDynamicFieldsSelected &&
    teethValid &&
    modelRequiredValid
  );
}

const Req = () => <span className="text-red-600 font-bold ml-0.5" aria-hidden="true">*</span>
const Missing = ({ show, children }: { show: boolean; children: React.ReactNode }) =>
  show ? <p className="text-xs text-red-600 font-medium">{children}</p> : null

export default function CasesPage() {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("All");
  const [typeFilter, setTypeFilter] = useState<string | "All">("All");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [since, setSince] = useState<CaseListSince | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);

  const [cases, setCases] = useState<any[]>([]);
  // How many cases match in all (first page of a filtered load), with the query it was counted for: "Apply"
  // narrows the loaded rows without a request, and the count is shown only while it still describes them.
  const [total, setTotal] = useState<{ n: number; query: string } | null>(null);
  // Bulk download of design outputs — only cases in client review / approved qualify.
  const bulk = useBulkSelection();
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);
  const isOutputDownloadable = (c: any) => c.status === "submitted_to_client" || c.status === "approved";
  // Cases the lab already bulk-downloaded: shown with a badge, left out of "select all", and hideable.
  const [hideDownloaded, setHideDownloaded] = useState(true);
  const needsDownload = (c: any) => isOutputDownloadable(c) && !c.clientOutputDownloadedAt;
  const [isLoading, setIsLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  // Number of 100-row pages currently loaded.
  const loadedPagesRef = useRef(1);

  // Filters run on the server, on demand (via the "Fetch" button / Enter in the
  // search box). `appliedFilters` is the snapshot currently reflected in the
  // list; `appliedRef` mirrors it for the long-lived fetch/interval closures.
  const [appliedFilters, setAppliedFilters] = useState<AppliedCaseFilters>(EMPTY_CASE_FILTERS);
  const appliedRef = useRef<AppliedCaseFilters>(EMPTY_CASE_FILTERS);

  const [holdCaseId, setHoldCaseId] = useState<string | null>(null);
  const [holdReasonSelect, setHoldReasonSelect] = useState("");
  const [holdCustomReason, setHoldCustomReason] = useState("");
  const [isHoldSubmitting, setIsHoldSubmitting] = useState(false);
  const [cancelCase, setCancelCase] = useState<{ id: string; caseNumber: string | null } | null>(null);
  const [cancelReason, setCancelReason] = useState("");
  const [isCancelSubmitting, setIsCancelSubmitting] = useState(false);

  const fetchPageJson = async (page: number) => {
    const res = await fetch(buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, page));
    if (!res.ok) throw new Error("Failed to load cases");
    return res.json() as Promise<{ data?: any[]; hasMore?: boolean; total?: number }>;
  };

  // (Re)load everything loaded so far — pages 1..N fetched in parallel, 100 rows each. Used for the
  // initial load, after a filter change and after a mutation, so already-loaded rows stay fresh.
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

  // Background refresh — only the first page (newest 100): updates rows in place and prepends new
  // cases, leaving pages loaded via "Load more" as they are, so its cost stays constant.
  const refreshFirstPage = async () => {
    try {
      const query = buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1);
      const json = await fetchPageJson(1);
      const fresh: any[] = Array.isArray(json.data) ? json.data : [];
      const freshById = new Map(fresh.map((r) => [r.id, r]));
      if (json.total !== undefined) setTotal(countOf(json, query));
      setCases((prev) => {
        const prevIds = new Set(prev.map((c) => c.id));
        return [...fresh.filter((r) => !prevIds.has(r.id)), ...prev.map((c) => freshById.get(c.id) ?? c)];
      });
    } catch (err) {
      console.error("Error refreshing cases:", err);
    }
  };

  const snapshotFilters = (): AppliedCaseFilters => ({
    search: search.trim(),
    statuses: [...(findStatusFilter(LAB_STATUS_FILTERS, statusFilter)?.statuses ?? [])],
    category: typeFilter === "All" ? "" : typeFilter,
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

  // Fetch — re-query the server for the matching set and reset paging to the first page.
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

  const openHoldDialog = (caseId: string) => {
    setHoldCaseId(caseId);
    setHoldReasonSelect("");
    setHoldCustomReason("");
  };

  const handleConfirmHold = async () => {
    if (!holdCaseId) return;
    if (!holdReasonSelect) {
      toast.error("Please select a hold reason.");
      return;
    }
    if (holdReasonSelect === "Other (please specify)" && !holdCustomReason.trim()) {
      toast.error("Please specify your reason for holding the case.");
      return;
    }
    const finalReason = holdReasonSelect === "Other (please specify)" ? holdCustomReason.trim() : holdReasonSelect;

    setIsHoldSubmitting(true);
    try {
      const res = await fetch(`/api/cases/${holdCaseId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "on_hold", holdReason: finalReason }),
      });
      if (res.ok) {
        toast.success("Case put on hold.");
        setHoldCaseId(null);
        fetchCases(false);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to put case on hold");
      }
    } catch {
      toast.error("Failed to put case on hold");
    } finally {
      setIsHoldSubmitting(false);
    }
  };

  const openCancelDialog = (caseId: string, caseNumber: string | null) => {
    setCancelCase({ id: caseId, caseNumber });
    setCancelReason("");
  };

  const handleConfirmCancel = async () => {
    if (!cancelCase) return;
    const reason = cancelReason.trim();

    setIsCancelSubmitting(true);
    try {
      const res = await fetch(`/api/cases/${cancelCase.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: "cancelled", ...(reason ? { cancelReason: reason } : {}) }),
      });
      if (res.ok) {
        toast.success("Case cancelled.");
        setCancelCase(null);
        setCancelReason("");
        fetchCases(false);
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to cancel case");
      }
    } catch {
      toast.error("Failed to cancel case");
    } finally {
      setIsCancelSubmitting(false);
    }
  };

  const handleLoadMore = async () => {
    const nextPage = loadedPagesRef.current + 1;
    setIsLoadingMore(true);
    try {
      const json = await fetchPageJson(nextPage);
      const rows: any[] = Array.isArray(json.data) ? json.data : [];
      setCases((prev) => dedupeById([...prev, ...rows]));
      setHasMore(json.hasMore ?? false);
      loadedPagesRef.current = nextPage;
    } catch {
      toast.error("Failed to load more cases");
    } finally {
      setIsLoadingMore(false);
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
  // (?status=&since=&sinceBy=) opens the list already filtered to the cases the card counts.
  useEffect(() => {
    loadedPagesRef.current = 1;
    // Deferred, like the first load: the card link's filters are set outside the effect body.
    const timeoutId = window.setTimeout(() => {
      const link = readCaseListLink(new URLSearchParams(window.location.search));
      const linkStatus = findStatusFilter(LAB_STATUS_FILTERS, link.status);
      if (linkStatus || link.since) {
        if (linkStatus) setStatusFilter(linkStatus.key);
        if (link.since) setSince(link.since);
        const next: AppliedCaseFilters = { ...EMPTY_CASE_FILTERS, statuses: [...(linkStatus?.statuses ?? [])], since: link.since ?? null };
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
  const { updatesAvailable, clearUpdates } = useLiveCases<any>({
    rows: cases,
    url: () => buildCasesQuery(appliedRef.current, CASES_PAGE_SIZE, 1),
    priorityStatus: "submitted_to_client",
    filtered: filtersApplied,
    hasMore,
    change: setCases,
    reload: () => { void reloadQuietly(); },
    refresh: () => { void refreshFirstPage(); },
  });
  useCaseChatBadges((caseId, change) => setCases((prev) => prev.map((c) => (c.id === caseId ? change(c) : c))));

  const [serviceType, setServiceType] = useState<ServiceType>("design_only");
  const [enabledServiceTypes, setEnabledServiceTypes] = useState<ServiceType[]>(["design_only"]);
  // Which individual services (category/sub-type) this client has enabled,
  // per flow — admin can disable one independently of the flow toggle.
  // Keyed lazily since single-case and bulk rows can each be on a different
  // flow; undefined for a flow means "not fetched yet, don't filter".
  const [priceListsByFlow, setPriceListsByFlow] = useState<Partial<Record<ServiceType, PriceListEntryFull[]>>>({});
  const [modelOnlyLab, setModelOnlyLab] = useState(false);
  const [category, setCategory] = useState<string>("Crown & Bridge");
  const [subTypeData, setSubTypeData] = useState<Record<string, any>>({});
  // No default — the lab must actively pick Yes/No; see handleSubmit's guard.
  // 3D Model never uses this field at all.
  const [modelRequired, setModelRequired] = useState<"yes" | "no" | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  const [teeth, setTeeth] = useState<number[]>([]);
  const [crownBridgeTeeth, setCrownBridgeTeeth] = useState<number[]>([]);
  const [toothSystem, setToothSystem] = useState<"USA" | "FDI">("USA");
  const [notes, setNotes] = useState("");
  const [milling, setMilling] = useState<MillingFieldsValue>(EMPTY_MILLING_FIELDS);
  // Undefined until the profile is loaded
  const [labAddress, setLabAddress] = useState<string>();
  const [singleFile, setSingleFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadedFileUrl, setUploadedFileUrl] = useState<string | null>(null);
  const [uploadedFile, setUploadedFile] = useState<{
    fileUrl: string;
    fileName: string;
    fileSize: number;
    fileType: string;
  } | null>(null);
  const [labName, setLabName] = useState<string>("Client");

  // Reference Images State (optional, up to 5)
  const [referenceImages, setReferenceImages] = useState<
    Array<{ fileUrl: string; fileName: string; fileSize: number; fileType: string }>
  >([]);
  const [isUploadingReferenceImages, setIsUploadingReferenceImages] = useState(false);
  const [referenceImagesUploadProgress, setReferenceImagesUploadProgress] = useState(0);
  const referenceImagesRef = useRef<HTMLInputElement>(null);
  const MAX_REFERENCE_IMAGES = 5;

  const [preferredTeethLibrary, setPreferredTeethLibrary] = useState<string>("default");
  const [isLibraryUploading, setIsLibraryUploading] = useState(false);
  const [libraryUploadProgress, setLibraryUploadProgress] = useState(0);
  const [uploadedLibraryFile, setUploadedLibraryFile] = useState<{
    fileUrl: string;
    fileName: string;
    fileSize: number;
    fileType: string;
  } | null>(null);
  const libraryFileRef = useRef<HTMLInputElement>(null);

  // Refs for replacement triggering
  const singleFileRef = useRef<HTMLInputElement>(null);
  const bulkRowFileRef = useRef<HTMLInputElement>(null);
  const [replacingBulkRowIndex, setReplacingBulkRowIndex] = useState<number | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitCooldown, setSubmitCooldown] = useState(false);
  const cooldownTimerRef = useRef<NodeJS.Timeout | null>(null);
  // Synchronous re-entrancy locks for handleSubmit/handleBulkSubmit — a plain
  // ref, not state. A fast double-click can fire the handler twice before a
  // setState-based guard (isSubmitting/submitCooldown) has actually re-rendered
  // and disabled the button, sending two requests and showing two error toasts
  // for one logical submit. Checked+set synchronously as the very first thing
  // in each handler, so the second call is blocked immediately regardless of
  // React's state-update timing.
  const isSubmittingLockRef = useRef(false);
  const isBulkSubmittingLockRef = useRef(false);

  useEffect(() => {
    return () => {
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!uploadOpen) {
      setIsSubmitting(false);
      setSubmitCooldown(false);
      if (cooldownTimerRef.current) {
        clearTimeout(cooldownTimerRef.current);
        cooldownTimerRef.current = null;
      }
    }
  }, [uploadOpen]);

  // Bulk upload
  const [bulkRows, setBulkRows] = useState<BulkRow[]>([]);
  const bulkFileRef = useRef<HTMLInputElement>(null);


  useEffect(() => {
    async function fetchProfile() {
      const response = await fetch('/api/profile')
      if (!response.ok) return
      const profile = await response.json()
      if (typeof profile.labName === 'string') setLabName(profile.labName)
      setLabAddress(addressLine(profile.lab ?? profile))
    }
    fetchProfile();

    fetch("/api/client/service-types")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setEnabledServiceTypes(json?.data?.enabledServiceTypes ?? ["design_only"]))
      .catch(() => setEnabledServiceTypes(["design_only"]));

    fetch("/api/client/model-only")
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setModelOnlyLab(json?.data?.modelOnlyLab ?? false))
      .catch(() => setModelOnlyLab(false));
  }, []);

  // Force category to "3D Model" (and reset its fields) whenever this lab is
  // restricted, and keep it there while restricted (3d-model-implement-plan.md §3).
  useEffect(() => {
    if (modelOnlyLab && category !== "3D Model") {
      setCategory("3D Model");
      setSubTypeData({});
    }
  }, [modelOnlyLab, category]);

  // Fetch (once each) the enabled-services price list for the single-case
  // form's flow and every distinct flow used by a bulk row — each row can
  // be on a different flow, so options are filtered per-row against its own.
  useEffect(() => {
    if (priceListsByFlow[serviceType]) return;
    fetch(`/api/client/price-list?serviceType=${serviceType}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => setPriceListsByFlow((prev) => ({ ...prev, [serviceType]: json?.data ?? [] })))
      .catch(() => setPriceListsByFlow((prev) => ({ ...prev, [serviceType]: [] })));
  }, [serviceType, priceListsByFlow]);

  useEffect(() => {
    const missingFlows = Array.from(new Set(bulkRows.map((r) => r.serviceType))).filter((flow) => !priceListsByFlow[flow]);
    missingFlows.forEach((flow) => {
      fetch(`/api/client/price-list?serviceType=${flow}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => setPriceListsByFlow((prev) => ({ ...prev, [flow]: json?.data ?? [] })))
        .catch(() => setPriceListsByFlow((prev) => ({ ...prev, [flow]: [] })));
    });
  }, [bulkRows, priceListsByFlow]);

  const enabledKeysForFlow = (flow: ServiceType) => buildEnabledKeySet(priceListsByFlow[flow] ?? []);
  const priceListLoadingForFlow = (flow: ServiceType) => !priceListsByFlow[flow];

  const availableCategories = modelOnlyLab
    ? ["3D Model"]
    : priceListLoadingForFlow(serviceType)
      ? Object.keys(CASE_HIERARCHY)
      : Object.keys(CASE_HIERARCHY).filter((cat) => isCategoryAvailable(cat, enabledKeysForFlow(serviceType)));

  // Keep the selected category valid once we know what's actually enabled.
  useEffect(() => {
    if (modelOnlyLab || priceListLoadingForFlow(serviceType) || availableCategories.length === 0) return;
    if (!availableCategories.includes(category)) {
      setCategory(availableCategories[0]);
      setSubTypeData({});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- availableCategories is derived each render from priceListsByFlow/serviceType, already covered
  }, [availableCategories, category, modelOnlyLab, serviceType]);

  // Keep the selected serviceType valid as the enabled-flow set loads/changes
  useEffect(() => {
    if (!enabledServiceTypes.includes(serviceType)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- derived from a fetch result (enabledServiceTypes), not local render state
      setServiceType(enabledServiceTypes[0] ?? "design_only");
    }
  }, [enabledServiceTypes, serviceType]);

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
    if (!check.isValid) {
      window.alert(check.error);
      return;
    }

    setSingleFile(file);
    setIsUploading(true);
    setUploadProgress(0);

    uploadFileWithXHR(
      file,
      labName,
      (progress) => {
        setUploadProgress(progress);
      },
      (res) => {
        setUploadProgress(100);
        setUploadedFileUrl(res.fileUrl);
        setUploadedFile(res);
        setTimeout(() => setIsUploading(false), 500);
      },
      (err) => {
        console.error('Immediate upload error:', err);
        setIsUploading(false);
        setUploadProgress(0);
      }
    );
  };

  const handleReferenceImagesSelect = async (files: File[]) => {
    const remainingSlots = MAX_REFERENCE_IMAGES - referenceImages.length;
    if (remainingSlots <= 0) {
      toast.error(`You can attach at most ${MAX_REFERENCE_IMAGES} reference images.`);
      return;
    }

    const candidates = files.slice(0, remainingSlots);
    if (files.length > remainingSlots) {
      toast.warning(`Only ${remainingSlots} more reference image(s) can be added (max ${MAX_REFERENCE_IMAGES}).`);
    }

    const validFiles: File[] = [];
    for (const file of candidates) {
      if (!file.type.startsWith("image/")) {
        toast.warning(`Skipped "${file.name}": only image files are allowed.`);
        continue;
      }
      const check = validateFile(file);
      if (!check.isValid) {
        toast.warning(`Skipped "${file.name}": ${check.error}`);
        continue;
      }
      validFiles.push(file);
    }

    if (validFiles.length === 0) return;

    setIsUploadingReferenceImages(true);
    setReferenceImagesUploadProgress(0);

    const uploadedResults: Array<{ fileUrl: string; fileName: string; fileSize: number; fileType: string }> = [];

    try {
      for (let i = 0; i < validFiles.length; i++) {
        const file = validFiles[i];
        const onFileProgress = (pct: number) => {
          const baseProgress = (i / validFiles.length) * 100;
          const fileContribution = (pct / 100) * (100 / validFiles.length);
          setReferenceImagesUploadProgress(Math.round(baseProgress + fileContribution));
        };

        await new Promise<void>((resolve, reject) => {
          uploadFileWithXHR(
            file,
            labName,
            onFileProgress,
            (res) => {
              uploadedResults.push(res);
              resolve();
            },
            (err) => reject(new Error(`Failed to upload ${file.name}: ${err}`)),
          );
        });
      }

      setReferenceImages((prev) => [...prev, ...uploadedResults]);
      toast.success(`Attached ${validFiles.length} reference image(s).`);
    } catch (err: any) {
      toast.error(err.message || "Failed to upload one or more reference images.");
    } finally {
      setIsUploadingReferenceImages(false);
      if (referenceImagesRef.current) referenceImagesRef.current.value = "";
    }
  };

  const handleLibraryFileSelect = async (file: File) => {
    const check = validateTeethLibraryFile(file);
    if (!check.isValid) {
      window.alert(check.error);
      return;
    }

    setIsLibraryUploading(true);
    setLibraryUploadProgress(0);

    uploadFileWithXHR(
      file,
      labName,
      (progress) => {
        setLibraryUploadProgress(progress);
      },
      (res) => {
        setLibraryUploadProgress(100);
        setUploadedLibraryFile(res);
        setTimeout(() => setIsLibraryUploading(false), 500);
      },
      (err) => {
        console.error('Library upload error:', err);
        setIsLibraryUploading(false);
        setLibraryUploadProgress(0);
      }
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

  // Filters the currently-loaded `cases` by the applied snapshot. "Apply" runs
  // this alone (no request); "Fetch" runs it over the fresh server result. The
  // text match here is best-effort on the loaded row (case #, category, first
  // file name, sub-type values) — "Fetch" is what matches files past the first.
  const filtered = useMemo(() => {
    const f = appliedFilters;
    const s = f.search.toLowerCase();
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
      const createdAtDate = c.createdAt ? new Date(c.createdAt).toISOString().split('T')[0] : "";
      const matchesFrom = !f.from || createdAtDate >= f.from;
      const matchesTo = !f.to || createdAtDate <= f.to;
      const matchesSince = rowMatchesSince(c, f.since);
      return matchesSearch && matchesStatus && matchesType && matchesFrom && matchesTo && matchesSince;
    });
  }, [cases, appliedFilters]);

  const handleSubmit = async () => {
    if (isSubmittingLockRef.current || submitCooldown || isSubmitting) return;

    if (!hasAllRequiredCaseFields(category, subTypeData, notes, teeth, uploadedFile, crownBridgeTeeth, modelRequired)) {
      setShowErrors(true);
      toast.error("Please complete all required fields, select teeth, upload a file, and specify whether a model is required.");
      return;
    }

    if (preferredTeethLibrary === "other" && !uploadedLibraryFile) {
      toast.error("Please upload your custom teeth library file.");
      return;
    }

    isSubmittingLockRef.current = true;
    setIsSubmitting(true);
    setSubmitCooldown(true);
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = setTimeout(() => {
      setSubmitCooldown(false);
    }, 5000);

    const formData = new FormData();
    const caseData = {
      serviceType,
      category,
      subTypeData: {
        ...subTypeData,
        modelRequired,
        teeth,
        toothSystem,
        notes,
        milling: milling.details,
        ...(isImplantFamily(category) && subTypeData.caseType2 !== "None" ? { crownBridgeTeeth } : {}),
      },
      ...millingPayload(milling),
      uploadedFile,
      referenceImages,
      preferredTeethLibrary,
      teethLibraryFileUrl: uploadedLibraryFile?.fileUrl || null,
      teethLibraryFileName: uploadedLibraryFile?.fileName || null,
    };

    formData.append('cases', JSON.stringify(caseData));

    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        toast.success("Case submitted successfully!");
        setUploadOpen(false);
        setNotes("");
        setMilling(EMPTY_MILLING_FIELDS);
        setTeeth([]);
        setCrownBridgeTeeth([]);
        setModelRequired(null);
        setShowErrors(false);
        setServiceType("design_only");
        setCategory("Crown & Bridge");
        setSubTypeData({});
        setSingleFile(null);
        setUploadedFileUrl(null);
        setUploadedFile(null);
        setReferenceImages([]);
        setPreferredTeethLibrary("default");
        setUploadedLibraryFile(null);
        fetchCases();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to submit case.");
        console.error('Failed to submit single case');
      }
    } catch (error) {
      toast.error("An error occurred during submission.");
      console.error('Single submit error:', error);
    } finally {
      isSubmittingLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  const onBulkFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const pickedFiles = Array.from(files).slice(0, 10);

    // Validate all picked files first
    for (const f of pickedFiles) {
      const check = validateFile(f);
      if (!check.isValid) {
        window.alert(`File "${f.name}": ${check.error}`);
        return;
      }
    }

    // First, set the rows with uploading status
    const rows: BulkRow[] = pickedFiles.map((f) => {
      const caseId = crypto.randomUUID();
      return {
        fileName: f.name,
        file: f,
        serviceType: enabledServiceTypes[0] ?? "design_only",
        category: modelOnlyLab ? "3D Model" : "Crown & Bridge",
        subTypeData: {},
        modelRequired: null,
        teeth: [],
        toothSystem: "USA",
        notes: "",
        milling: EMPTY_MILLING_FIELDS,
        uploadProgress: 0,
        uploadedUrl: null,
        isUploading: true,
        caseId,
      };
    });

    setBulkRows(rows);

    // Then start uploads immediately
    rows.forEach((row) => {
      uploadFileWithXHR(
        row.file,
        labName,
        (progress) => {
          setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, uploadProgress: progress } : r));
        },
        (res) => {
          setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, uploadProgress: 100, isUploading: false, uploadedUrl: res.fileUrl, uploadedFile: res } : r));
        },
        (err) => {
          console.error(`Immediate bulk upload error for ${row.fileName}:`, err);
          setBulkRows((prev) => prev.map((r) => r.caseId === row.caseId ? { ...r, isUploading: false, uploadProgress: 0 } : r));
        }
      );
    });
  };

  const updateBulkRow = (i: number, patch: Partial<BulkRow>) =>
    setBulkRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));

  const removeBulkRow = (i: number) =>
    setBulkRows((prev) => prev.filter((_, idx) => idx !== i));

  const handleBulkSubmit = async () => {
    if (isBulkSubmittingLockRef.current || submitCooldown || isSubmitting) return;

    if (bulkRows.length === 0) return;

    const hasInvalidRow = bulkRows.some((row) => !hasAllRequiredCaseFields(row.category, row.subTypeData, row.notes, row.teeth, row.uploadedFile, undefined, row.modelRequired))
    if (hasInvalidRow) {
      toast.error("Complete category, case type, teeth selection, file upload, and the Model Required choice for every case.");
      return;
    }

    isBulkSubmittingLockRef.current = true;
    setIsSubmitting(true);
    setSubmitCooldown(true);
    if (cooldownTimerRef.current) {
      clearTimeout(cooldownTimerRef.current);
    }
    cooldownTimerRef.current = setTimeout(() => {
      setSubmitCooldown(false);
    }, 5000);

    const formData = new FormData();

    const casesData = bulkRows.map(row => ({
      serviceType: row.serviceType,
      category: row.category,
      subTypeData: {
        ...row.subTypeData,
        modelRequired: row.modelRequired,
        teeth: row.teeth,
        toothSystem: row.toothSystem,
        notes: row.notes,
        milling: row.milling.details,
      },
      ...millingPayload(row.milling),
      uploadedFile: row.uploadedFile,
    }));

    formData.append('cases', JSON.stringify(casesData));

    try {
      const res = await fetch('/api/cases', {
        method: 'POST',
        body: formData,
      });

      if (res.ok) {
        toast.success("Cases submitted successfully!");
        const addedCount = bulkRows.length;
        setBulkRows([]);
        if (bulkFileRef.current) bulkFileRef.current.value = "";
        setUploadOpen(false);
        fetchCases();
      } else {
        const err = await res.json().catch(() => ({}));
        toast.error(err.error || "Failed to submit bulk cases.");
        console.error('Failed to submit bulk cases');
      }
    } catch (error) {
      toast.error("An error occurred during submission.");
      console.error('Bulk submit error:', error);
    } finally {
      isBulkSubmittingLockRef.current = false;
      setIsSubmitting(false);
    }
  };

  // Helper function to remove the extension from file name
  const removeExtensionFromString = (str: string) => {
    if (str.lastIndexOf(".") > 0) {
      return str.substring(0, str.lastIndexOf("."));
    }
    return str;
  };

  return (
    
      <div className="space-y-4 animate-fade-in">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-xl font-semibold text-foreground">Cases</h1>
            <p className="text-xs text-muted-foreground mt-0.5">
              {matchCount !== null ? `${matchCount} match · ` : ""}{filtered.length} shown{hasMore ? " · more available" : ""}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="outline"
              size="sm"
              className="h-8 text-xs gap-1.5"
              onClick={() => {
                const headers = ["Case Name", "Case #", "Category", "Type / Restoration", "Teeth / Arch Selection", "Unit Count", "Numbering System", "Status", "Due Date", "Created At"]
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
                    c.dueDate ? new Date(c.dueDate).toLocaleDateString("en-IN") : "—",
                    c.createdAt ? new Date(c.createdAt).toLocaleDateString("en-IN") : "—",
                  ]
                })
                const date = new Date().toISOString().split("T")[0]
                downloadCSV(headers, rows, `my-cases-${date}.csv`)
              }}
            >
              <Download className="h-3.5 w-3.5" /> Export
            </Button>
            {bulk.selectMode ? (
              <>
                <Button size="sm" className="h-8 text-xs gap-1.5" disabled={bulk.selected.size === 0} onClick={() => setBulkDialogOpen(true)}>
                  <FileArchive className="h-3.5 w-3.5" /> Download ({bulk.selected.size})
                </Button>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer whitespace-nowrap">
                  <input type="checkbox" checked={hideDownloaded} onChange={(e) => setHideDownloaded(e.target.checked)} />
                  Hide downloaded
                </label>
                <Button variant="outline" size="sm" className="h-8 text-xs" onClick={bulk.exit}>Cancel</Button>
              </>
            ) : (
              <Button variant="outline" size="sm" className="h-8 text-xs gap-1.5" onClick={() => bulk.setSelectMode(true)}>
                <FileArchive className="h-3.5 w-3.5" /> Download outputs
              </Button>
            )}
            <Dialog open={uploadOpen} onOpenChange={(val) => {
              if (isSubmitting || isUploading || isLibraryUploading) return;
              setUploadOpen(val);
            }}>
              <DialogTrigger asChild>
                <Button size="sm" className="h-8 text-xs"><Plus className="h-3.5 w-3.5 mr-1.5" />Add New Case</Button>
              </DialogTrigger>
              <DialogContent
                className="sm:max-w-3xl"
                style={{ maxHeight: "85vh", overflowY: "auto" }}
                onPointerDownOutside={(e) => {
                  if (isSubmitting || isUploading || isLibraryUploading) e.preventDefault();
                }}
                onEscapeKeyDown={(e) => {
                  if (isSubmitting || isUploading || isLibraryUploading) e.preventDefault();
                }}
              >
                <DialogHeader>
                  <DialogTitle>Submit New Case</DialogTitle>
                </DialogHeader>
                <Tabs defaultValue="single" className="mt-2">
                  <TabsList className="grid w-full grid-cols-3">
                    <TabsTrigger value="single">Single Case</TabsTrigger>
                    <TabsTrigger value="bulk">Bulk Upload</TabsTrigger>
                    <TabsTrigger value="xml">3Shape Auto Upload</TabsTrigger>
                  </TabsList>

                  <TabsContent value="single" className="space-y-5 mt-4">
                    {/* Drag and Drop / Fast Upload Area */}
                    <div className="space-y-2">
                      <Label>Case File <Req /></Label>
                      <input
                        ref={singleFileRef}
                        type="file"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleSingleFileReplace(file);
                        }}
                      />
                      {isUploading ? (
                        <div className="border-2 border-dashed rounded-lg p-6 text-center border-emerald-500 bg-emerald-50/10">
                          <div className="space-y-2">
                            <Upload className="h-6 w-6 mx-auto text-emerald-600 animate-pulse" />
                            <p className="text-sm font-medium text-foreground">Uploading... {uploadProgress}%</p>
                            <div className="w-full bg-muted rounded-full h-1.5 max-w-xs mx-auto">
                              <div className="bg-emerald-600 h-1.5 rounded-full transition-all duration-300" style={{ width: `${uploadProgress}%` }}></div>
                            </div>
                          </div>
                        </div>
                      ) : uploadedFileUrl ? (
                        <div className="flex items-center justify-between p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg shadow-sm">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="p-2 bg-emerald-500/20 text-emerald-600 rounded-md shrink-0">
                              <FileArchive className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <p className="text-sm font-semibold text-foreground truncate max-w-[280px] lg:max-w-[400px]">
                                {singleFile?.name}
                              </p>
                              <div className="flex items-center gap-2 mt-0.5">
                                <p className="text-xs text-muted-foreground">
                                  ({singleFile ? (singleFile.size / 1024 / 1024).toFixed(2) : 0} MB)
                                </p>
                                <span className="inline-flex items-center text-[10px] font-bold text-emerald-600 px-1.5 py-0.5 bg-emerald-500/20 rounded">
                                  ✓ Uploaded
                                </span>
                              </div>
                            </div>
                          </div>
                          <div className="flex gap-2 shrink-0">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                singleFileRef.current?.click();
                              }}
                              className="h-9 text-xs flex items-center gap-1.5 border-emerald-500/30 text-emerald-600 hover:bg-emerald-600 hover:text-white bg-white font-medium"
                            >
                              <RefreshCw className="h-3.5 w-3.5" /> Replace File
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              onClick={async (e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (uploadedFile) {
                                  await handleDeleteUploadedFile(uploadedFile.fileUrl);
                                }
                                setSingleFile(null);
                                setUploadedFileUrl(null);
                                setUploadedFile(null);
                              }}
                              className="h-9 w-9 text-zinc-500 hover:text-red-500 hover:bg-red-50"
                            >
                              <X className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <label
                          className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors block border-border hover:border-emerald-800"
                          onDragOver={(e) => e.preventDefault()}
                          onDrop={(e) => {
                            e.preventDefault();
                            const file = e.dataTransfer.files?.[0];
                            if (file) handleFileSelect(file);
                          }}
                        >
                          <input
                            type="file"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (file) handleFileSelect(file);
                            }}
                          />
                          <div>
                            <Upload className="h-6 w-6 mx-auto text-muted-foreground mb-1" />
                            <p className="text-sm font-medium text-foreground">Drop file here or click to upload</p>
                            <p className="text-xs text-muted-foreground mt-0.5">
                              {serviceType === "milling_only"
                                ? "Upload your manufacture-ready design file, not a raw scan — this goes straight to milling (Max 2GB)"
                                : "PNG, JPG, MP4, PDF, ZIP, DOC, DOCX, TXT (Max 2GB)"}
                            </p>
                          </div>
                        </label>
                      )}
                    </div>

                    <Missing show={showErrors && !uploadedFile}>Missing: please upload a case file.</Missing>

                    {/* Reference Images (optional, up to 5) */}
                    <div className="space-y-2">
                      <Label>
                        Reference Images (optional)
                        {referenceImages.length > 0 ? ` — ${referenceImages.length}/${MAX_REFERENCE_IMAGES}` : ""}
                      </Label>
                      <input
                        ref={referenceImagesRef}
                        type="file"
                        accept="image/*"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          const files = e.target.files ? Array.from(e.target.files) : [];
                          if (files.length > 0) handleReferenceImagesSelect(files);
                        }}
                      />
                      {referenceImages.length > 0 && (
                        <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                          {referenceImages.map((img, idx) => (
                            <div key={idx} className="relative group aspect-square rounded-md overflow-hidden border border-zinc-200 bg-zinc-50">
                              <img src={img.fileUrl} alt={img.fileName} className="w-full h-full object-cover" />
                              <button
                                type="button"
                                onClick={async (e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  await handleDeleteUploadedFile(img.fileUrl);
                                  setReferenceImages((prev) => prev.filter((_, i) => i !== idx));
                                }}
                                className="absolute top-1 right-1 h-5 w-5 flex items-center justify-center rounded-full bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                              >
                                <X className="h-3 w-3" />
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                      {isUploadingReferenceImages ? (
                        <div className="border-2 border-dashed rounded-lg p-4 text-center border-emerald-500 bg-emerald-50/10">
                          <p className="text-xs font-medium text-foreground">Uploading... {referenceImagesUploadProgress}%</p>
                        </div>
                      ) : referenceImages.length < MAX_REFERENCE_IMAGES ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => referenceImagesRef.current?.click()}
                          className="h-8 text-xs flex items-center gap-1.5"
                        >
                          <Upload className="h-3 w-3" /> Add Reference Images
                        </Button>
                      ) : null}
                    </div>

                    {enabledServiceTypes.length > 1 && (
                      <div className="space-y-2">
                        <Label>Service Type</Label>
                        <RadioGroup
                          value={serviceType}
                          onValueChange={(v) => setServiceType(v as ServiceType)}
                          className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1"
                        >
                          {enabledServiceTypes.map((flow) => (
                            <label
                              key={flow}
                              htmlFor={`client-service-${flow}`}
                              className={`flex items-start gap-2 rounded-md border p-2.5 cursor-pointer transition-colors ${serviceType === flow ? "border-emerald-600 bg-emerald-50" : "border-border"
                                }`}
                            >
                              <RadioGroupItem value={flow} id={`client-service-${flow}`} className="mt-0.5" />
                              <span>
                                <span className="block text-xs font-semibold text-foreground">{SERVICE_TYPE_COPY[flow].label}</span>
                                <span className="block text-[11px] text-muted-foreground">{SERVICE_TYPE_COPY[flow].description}</span>
                              </span>
                            </label>
                          ))}
                        </RadioGroup>
                      </div>
                    )}

                    {isImplantFamily(category) ? (
                      <>
                        <div className="space-y-2">
                          <Label>Category <Req /></Label>
                          <Select value={category} onValueChange={(v) => { setCategory(v); setSubTypeData(initialSubTypeData(v)); }}>
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue /></SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              {availableCategories.map((cat) => (
                                <SelectItem key={cat} value={cat} className="focus:bg-emerald-700 focus:text-white">
                                  {cat}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>

                        {category !== "Implant Bars" ? (
                        <div className="space-y-2">
                          <Label>Sub Type 1</Label>
                          <Select
                            value={subTypeData["caseType1"] || ""}
                            onValueChange={(v) => setSubTypeData({ ...subTypeData, caseType1: v })}
                          >
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Sub Type 1" /></SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              {CASE_HIERARCHY["Implants"].fields[0].options
                                .filter((opt) => priceListLoadingForFlow(serviceType) || isFieldOptionEnabled("Implants", "caseType1", opt, enabledKeysForFlow(serviceType)))
                                .map((opt) => (
                                  <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                    {opt}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </div>
                        ) : (
                        <div className="space-y-2">
                          <Label>Arch <Req /></Label>
                          <Select value={subTypeData["arch"] || ""} onValueChange={(v) => setSubTypeData({ ...subTypeData, arch: v })}>
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Arch" /></SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              {CASE_HIERARCHY["Implant Bars"].fields[1].options.map((opt) => (
                                <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">{opt}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Missing show={showErrors && !subTypeData["arch"]}>Missing: please select an arch.</Missing>
                        </div>
                        )}

                        <div className="space-y-2">
                          <Label>Tooth Selection ({toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                          <ToothChart selected={teeth} onChange={setTeeth} system={toothSystem} onChangeSystem={setToothSystem} />
                          <Missing show={showErrors && teeth.length === 0}>Missing: please select at least one tooth.</Missing>
                        </div>

                        <div className="space-y-2">
                          <Label>Model Required? <Req /></Label>
                          <RadioGroup value={modelRequired ?? undefined} onValueChange={(v) => setModelRequired(v as "yes" | "no")} className="flex gap-6 pt-2">
                            <div className="flex items-center gap-2"><RadioGroupItem value="yes" id="m-yes" /><Label htmlFor="m-yes" className="font-normal">Yes</Label></div>
                            <div className="flex items-center gap-2"><RadioGroupItem value="no" id="m-no" /><Label htmlFor="m-no" className="font-normal">No</Label></div>
                          </RadioGroup>
                          <Missing show={showErrors && !modelRequired}>Missing: please choose whether a model is required.</Missing>
                        </div>

                        <div className="space-y-2">
                          <Label>Preferred Teeth Library</Label>
                          <Select value={preferredTeethLibrary} onValueChange={setPreferredTeethLibrary}>
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900">
                              <SelectValue placeholder="Select Preferred Teeth Library" />
                            </SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              <SelectItem value="default" className="focus:bg-emerald-700 focus:text-white">Default Teeth Library</SelectItem>
                              <SelectItem value="other" className="focus:bg-emerald-700 focus:text-white">Other Teeth Library</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {preferredTeethLibrary === "other" && (
                          <div className="space-y-2">
                            <Label>Teeth Library File (.dme or .zip, max 2GB)</Label>
                            <input
                              ref={libraryFileRef}
                              type="file"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) handleLibraryFileSelect(file);
                              }}
                            />
                            {isLibraryUploading ? (
                              <div className="border-2 border-dashed rounded-lg p-6 text-center border-emerald-500 bg-emerald-50/10">
                                <div className="space-y-2">
                                  <Upload className="h-6 w-6 mx-auto text-emerald-600 animate-pulse" />
                                  <p className="text-sm font-medium text-foreground">Uploading Teeth Library... {libraryUploadProgress}%</p>
                                  <div className="w-full bg-muted rounded-full h-1.5 max-w-xs mx-auto">
                                    <div className="bg-emerald-600 h-1.5 rounded-full transition-all duration-300" style={{ width: `${libraryUploadProgress}%` }}></div>
                                  </div>
                                </div>
                              </div>
                            ) : uploadedLibraryFile ? (
                              <div className="flex items-center justify-between p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg shadow-sm">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="p-2 bg-emerald-500/20 text-emerald-600 rounded-md shrink-0">
                                    <FileArchive className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-sm font-semibold text-foreground truncate max-w-[280px] lg:max-w-[400px]">
                                      {uploadedLibraryFile.fileName}
                                    </p>
                                    <div className="flex items-center gap-2 mt-0.5">
                                      <p className="text-xs text-muted-foreground">
                                        ({(uploadedLibraryFile.fileSize / 1024 / 1024).toFixed(2)} MB)
                                      </p>
                                      <span className="inline-flex items-center text-[10px] font-bold text-emerald-600 px-1.5 py-0.5 bg-emerald-500/20 rounded">
                                        ✓ Uploaded
                                      </span>
                                    </div>
                                  </div>
                                </div>
                                <div className="flex gap-2 shrink-0">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      libraryFileRef.current?.click();
                                    }}
                                    className="h-9 text-xs flex items-center gap-1.5 border-emerald-500/30 text-emerald-600 hover:bg-emerald-600 hover:text-white bg-white font-medium"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" /> Replace
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={async (e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      await handleDeleteUploadedFile(uploadedLibraryFile.fileUrl);
                                      setUploadedLibraryFile(null);
                                    }}
                                    className="h-9 w-9 text-zinc-500 hover:text-red-500 hover:bg-red-50"
                                  >
                                    <X className="h-4 w-4" />
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <label className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors block border-border hover:border-emerald-800">
                                <input
                                  type="file"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleLibraryFileSelect(file);
                                  }}
                                />
                                <div>
                                  <Upload className="h-6 w-6 mx-auto text-muted-foreground mb-1" />
                                  <p className="text-sm font-medium text-foreground">Click to upload Custom Teeth Library</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">ZIP or DME (Max 2GB)</p>
                                </div>
                              </label>
                            )}
                          </div>
                        )}

                        <div className="space-y-2">
                          <Label>Crown & Bridge type (optional)</Label>
                          <Select
                            value={subTypeData["caseType2"] || "None"}
                            onValueChange={(v) => {
                              setSubTypeData({ ...subTypeData, caseType2: v });
                              if (v === "None") setCrownBridgeTeeth([]);
                            }}
                          >
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Crown & Bridge type" /></SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              {CASE_HIERARCHY["Implants"].fields[1].options
                                .filter((opt) => priceListLoadingForFlow(serviceType) || isFieldOptionEnabled("Implants", "caseType2", opt, enabledKeysForFlow(serviceType)))
                                .map((opt) => (
                                  <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                    {opt}
                                  </SelectItem>
                                ))}
                            </SelectContent>
                          </Select>
                        </div>

                        {subTypeData.caseType2 && subTypeData.caseType2 !== "None" && (
                          <div className="space-y-2">
                            <Label>Teeth for Crown & Bridge Selection ({toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                            <ToothChart selected={crownBridgeTeeth} onChange={setCrownBridgeTeeth} system={toothSystem} onChangeSystem={setToothSystem} />
                            {crownBridgeTeeth.length === 0 && (
                              <p className="text-[11px] text-amber-600">
                                Not required to submit, but the design team will need this — consider selecting the attachment teeth before sending.
                              </p>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="grid grid-cols-2 gap-4">
                          <div className="space-y-2">
                            <Label>Category <Req /></Label>
                            <Select value={category} onValueChange={(v) => { setCategory(v); setSubTypeData(initialSubTypeData(v)); }}>
                              <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue /></SelectTrigger>
                              <SelectContent className="bg-emerald-800 text-white">
                                {availableCategories.map((cat) => (
                                  <SelectItem key={cat} value={cat} className="focus:bg-emerald-700 focus:text-white">
                                    {cat}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                          {category !== "3D Model" && (
                            <div className="space-y-2">
                              <Label>Model Required? <Req /></Label>
                              <RadioGroup value={modelRequired ?? undefined} onValueChange={(v) => setModelRequired(v as "yes" | "no")} className="flex gap-6 pt-2">
                                <div className="flex items-center gap-2"><RadioGroupItem value="yes" id="m-yes" /><Label htmlFor="m-yes" className="font-normal">Yes</Label></div>
                                <div className="flex items-center gap-2"><RadioGroupItem value="no" id="m-no" /><Label htmlFor="m-no" className="font-normal">No</Label></div>
                              </RadioGroup>
                              <Missing show={showErrors && !modelRequired}>Missing: please choose whether a model is required.</Missing>
                            </div>
                          )}
                        </div>

                        {/* Dynamic Fields */}
                        {CASE_HIERARCHY[category as keyof typeof CASE_HIERARCHY]?.fields.map((field) => (
                          field.name === "die" ? (
                            <div className="space-y-2 pt-1" key={field.name}>
                              <div className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  id="client-case-die-checkbox"
                                  disabled={isSubmitting || (!priceListLoadingForFlow(serviceType) && !isFieldOptionEnabled(category, "die", "Yes", enabledKeysForFlow(serviceType)))}
                                  checked={subTypeData.die === "Yes"}
                                  onChange={(e) => {
                                    const isChecked = e.target.checked
                                    setSubTypeData({ ...subTypeData, die: isChecked ? "Yes" : "No" })
                                    if (!isChecked) setTeeth([])
                                  }}
                                  className="h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                />
                                <Label htmlFor="client-case-die-checkbox" className="text-xs font-semibold text-gray-700 cursor-pointer select-none">
                                  Die (per tooth)
                                </Label>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-2" key={field.name}>
                              <Label>{field.label}{!(field as { optional?: boolean }).optional && <Req />}</Label>
                              <Select
                                value={subTypeData[field.name] || ""}
                                onValueChange={(v) => {
                                  setSubTypeData({ ...subTypeData, [field.name]: v });
                                  if (field.name === "die" && v !== "Yes") setTeeth([]);
                                }}
                              >
                                <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder={`Select ${field.label}`} /></SelectTrigger>
                                <SelectContent className="bg-emerald-800 text-white">
                                  {field.options
                                    .filter((opt) => priceListLoadingForFlow(serviceType) || isFieldOptionEnabled(category, field.name, opt, enabledKeysForFlow(serviceType)))
                                    .map((opt) => (
                                      <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                        {opt}
                                      </SelectItem>
                                    ))}
                                </SelectContent>
                              </Select>
                              <Missing show={showErrors && !(field as { optional?: boolean }).optional && !subTypeData[field.name]}>Missing: please select {field.label}.</Missing>
                            </div>
                          )
                        ))}

                        {category === "3D Model" ? (
                          subTypeData.die === "Yes" && (
                            <div className="space-y-2 animate-in fade-in duration-200">
                              <Label>Die Selection ({toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                              <ToothChart selected={teeth} onChange={setTeeth} system={toothSystem} onChangeSystem={setToothSystem} />
                            </div>
                          )
                        ) : (
                          <div className="space-y-2">
                            <Label>Tooth Selection ({toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                            <ToothChart selected={teeth} onChange={setTeeth} system={toothSystem} onChangeSystem={setToothSystem} />
                            <Missing show={showErrors && teeth.length === 0}>Missing: please select at least one tooth.</Missing>
                          </div>
                        )}

                        <div className="space-y-2">
                          <Label>Preferred Teeth Library</Label>
                          <Select value={preferredTeethLibrary} onValueChange={setPreferredTeethLibrary}>
                            <SelectTrigger className="bg-emerald-800 text-white hover:bg-emerald-900">
                              <SelectValue placeholder="Select Preferred Teeth Library" />
                            </SelectTrigger>
                            <SelectContent className="bg-emerald-800 text-white">
                              <SelectItem value="default" className="focus:bg-emerald-700 focus:text-white">Default Teeth Library</SelectItem>
                              <SelectItem value="other" className="focus:bg-emerald-700 focus:text-white">Other Teeth Library</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>

                        {preferredTeethLibrary === "other" && (
                          <div className="space-y-2">
                            <Label>Teeth Library File (.dme or .zip, max 2GB)</Label>
                            <input
                              ref={libraryFileRef}
                              type="file"
                              className="hidden"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) handleLibraryFileSelect(file);
                              }}
                            />
                            {isLibraryUploading ? (
                              <div className="border-2 border-dashed rounded-lg p-6 text-center border-emerald-500 bg-emerald-50/10">
                                <div className="space-y-2">
                                  <Upload className="h-6 w-6 mx-auto text-emerald-600 animate-pulse" />
                                  <p className="text-sm font-medium text-foreground">Uploading Teeth Library... {libraryUploadProgress}%</p>
                                  <div className="w-full bg-muted rounded-full h-1.5 max-w-xs mx-auto">
                                    <div className="bg-emerald-600 h-1.5 rounded-full transition-all duration-300" style={{ width: `${libraryUploadProgress}%` }}></div>
                                  </div>
                                </div>
                              </div>
                            ) : uploadedLibraryFile ? (
                              <div className="flex items-center justify-between p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg shadow-sm">
                                <div className="flex items-center gap-3 min-w-0">
                                  <div className="p-2 bg-emerald-500/20 text-emerald-600 rounded-md shrink-0">
                                    <FileArchive className="h-5 w-5" />
                                  </div>
                                  <div className="min-w-0">
                                    <p className="text-sm font-semibold text-foreground truncate max-w-[280px] lg:max-w-[400px]">
                                      {uploadedLibraryFile.fileName}
                                    </p>
                                    <div className="flex items-center gap-2 mt-0.5">
                                      <p className="text-xs text-muted-foreground">
                                        ({(uploadedLibraryFile.fileSize / 1024 / 1024).toFixed(2)} MB)
                                      </p>
                                      <span className="inline-flex items-center text-[10px] font-bold text-emerald-600 px-1.5 py-0.5 bg-emerald-500/20 rounded">
                                        ✓ Uploaded
                                      </span>
                                    </div>
                                  </div>
                                </div>
                                <div className="flex gap-2 shrink-0">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={(e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      libraryFileRef.current?.click();
                                    }}
                                    className="h-9 text-xs flex items-center gap-1.5 border-emerald-500/30 text-emerald-600 hover:bg-emerald-600 hover:text-white bg-white font-medium"
                                  >
                                    <RefreshCw className="h-3.5 w-3.5" /> Replace
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    onClick={async (e) => {
                                      e.preventDefault();
                                      e.stopPropagation();
                                      await handleDeleteUploadedFile(uploadedLibraryFile.fileUrl);
                                      setUploadedLibraryFile(null);
                                    }}
                                    className="h-9 w-9 text-zinc-500 hover:text-red-500 hover:bg-red-50"
                                  >
                                    <X className="h-4 w-4" />
                                  </Button>
                                </div>
                              </div>
                            ) : (
                              <label className="border-2 border-dashed rounded-lg p-6 text-center cursor-pointer transition-colors block border-border hover:border-emerald-800">
                                <input
                                  type="file"
                                  className="hidden"
                                  onChange={(e) => {
                                    const file = e.target.files?.[0];
                                    if (file) handleLibraryFileSelect(file);
                                  }}
                                />
                                <div>
                                  <Upload className="h-6 w-6 mx-auto text-muted-foreground mb-1" />
                                  <p className="text-sm font-medium text-foreground">Click to upload Custom Teeth Library</p>
                                  <p className="text-xs text-muted-foreground mt-0.5">ZIP or DME (Max 2GB)</p>
                                </div>
                              </label>
                            )}
                          </div>
                        )}
                      </>
                    )}

                    {isMilled(serviceType) && <MillingFields value={milling} onChange={setMilling} labAddress={labAddress} />}

                    <div className="space-y-2">
                      <Label>Additional Notes</Label>
                      <Textarea placeholder="Special instructions, shade reference, occlusion notes…" value={notes} onChange={(e) => setNotes(e.target.value)} />
                    </div>
                    <Button
                      className="w-full bg-emerald-800 text-white hover:bg-emerald-900 font-semibold h-9 rounded-md text-xs mt-2 flex items-center justify-center gap-1.5"
                      onClick={handleSubmit}
                      disabled={isSubmitting || isUploading || isLibraryUploading || submitCooldown}
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          Submitting...
                        </>
                      ) : isUploading || isLibraryUploading ? (
                        "Uploading Files..."
                      ) : (
                        "Submit Case"
                      )}
                    </Button>
                  </TabsContent>

                  <TabsContent value="bulk" className="space-y-4 mt-4">
                    {bulkRows.length === 0 ? (
                      <label
                        className="border-2 border-dashed border-border rounded-lg p-10 text-center cursor-pointer hover:border-primary/50 transition-colors block"
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={(e) => {
                          e.preventDefault();
                          onBulkFiles(e.dataTransfer.files);
                        }}
                      >
                        <input
                          ref={bulkFileRef}
                          type="file"
                          multiple
                          className="hidden"
                          onChange={(e) => onBulkFiles(e.target.files)}
                        />
                        <Upload className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                        <p className="text-sm font-medium text-foreground">Select up to 10 case files</p>
                        <p className="text-xs text-muted-foreground mt-1">PNG, JPG, MP4, PDF, ZIP, DOC, DOCX, TXT — one row per file (Max 2GB)</p>
                      </label>
                    ) : (
                      <>
                        <input
                          ref={bulkRowFileRef}
                          type="file"
                          className="hidden"
                          onChange={(e) => {
                            const file = e.target.files?.[0];
                            if (file && replacingBulkRowIndex !== null) {
                              handleBulkRowFileReplace(replacingBulkRowIndex, file);
                              setReplacingBulkRowIndex(null);
                            }
                          }}
                        />
                        <div className="flex items-center justify-between">
                          <p className="text-sm font-medium text-foreground">{bulkRows.length} cases ready</p>
                          <div className="flex gap-2">
                            <Button variant="ghost" size="sm" onClick={() => setBulkRows([])}>Clear</Button>
                          </div>
                        </div>
                        <div className="space-y-3">
                          {bulkRows.map((row, i) => (
                            <Card key={i} className="shadow-sm">
                              <CardContent className="p-4 space-y-3">
                                <div className="flex items-center justify-between">
                                  <div className="flex items-center gap-2 min-w-0 flex-wrap">
                                    <FileArchive className="h-4 w-4 text-emerald-600 shrink-0" />
                                    <p className="text-sm font-medium text-foreground truncate">{row.fileName}</p>
                                    {row.uploadedUrl && <span className="text-emerald-600 text-xs flex items-center font-semibold ml-1">✓ Uploaded</span>}
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      title="Replace Case File"
                                      className="h-6 w-6 text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50 rounded ml-1"
                                      onClick={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        setReplacingBulkRowIndex(i);
                                        setTimeout(() => bulkRowFileRef.current?.click(), 50);
                                      }}
                                    >
                                      <RefreshCw className="h-3 w-3" />
                                    </Button>
                                  </div>
                                  <div className="flex items-center shrink-0">
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="h-7 w-7 text-zinc-500 hover:text-red-500 hover:bg-red-50"
                                      onClick={async () => {
                                        if (row.uploadedFile) {
                                          await handleDeleteUploadedFile(row.uploadedFile.fileUrl);
                                        }
                                        removeBulkRow(i);
                                      }}
                                    >
                                      <X className="h-4 w-4" />
                                    </Button>
                                  </div>
                                </div>
                                {row.isUploading && (
                                  <div className="space-y-1">
                                    <div className="w-full bg-muted rounded-full h-1">
                                      <div className="bg-emerald-600 h-1 rounded-full transition-all duration-300" style={{ width: `${row.uploadProgress}%` }}></div>
                                    </div>
                                    <p className="text-[10px] text-muted-foreground text-right">Uploading... {row.uploadProgress}%</p>
                                  </div>
                                )}
                                <div className="space-y-1">
                                  <Label className="text-xs">Service Type</Label>
                                  <Select value={row.serviceType} onValueChange={(v) => updateBulkRow(i, { serviceType: v as ServiceType })}>
                                    <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue /></SelectTrigger>
                                    <SelectContent className="bg-emerald-800 text-white">
                                      {enabledServiceTypes.map((flow) => (
                                        <SelectItem key={flow} value={flow} className="focus:bg-emerald-700 focus:text-white">
                                          {SERVICE_TYPE_COPY[flow].label}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                                <div className="grid grid-cols-2 gap-3">
                                  <div className="space-y-1">
                                    <Label className="text-xs">Category <Req /></Label>
                                    <Select value={row.category} onValueChange={(v) => updateBulkRow(i, { category: v, subTypeData: initialSubTypeData(v) })}>
                                      <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue /></SelectTrigger>
                                      <SelectContent className="bg-emerald-800 text-white">
                                        {(modelOnlyLab
                                          ? ["3D Model"]
                                          : priceListLoadingForFlow(row.serviceType)
                                            ? Object.keys(CASE_HIERARCHY)
                                            : Object.keys(CASE_HIERARCHY).filter((cat) => isCategoryAvailable(cat, enabledKeysForFlow(row.serviceType)))
                                        ).map((cat) => (
                                          <SelectItem key={cat} value={cat} className="focus:bg-emerald-700 focus:text-white">
                                            {cat}
                                          </SelectItem>
                                        ))}
                                      </SelectContent>
                                    </Select>
                                  </div>
                                  {row.category !== "3D Model" && (
                                    <div className="space-y-1">
                                      <Label className="text-xs">Model Required? <Req /></Label>
                                      <RadioGroup value={row.modelRequired ?? undefined} onValueChange={(v) => updateBulkRow(i, { modelRequired: v as "yes" | "no" })} className="flex gap-4 items-center pt-1">
                                        <div className="flex items-center gap-1.5"><RadioGroupItem value="yes" id={`bm-yes-${i}`} /><Label htmlFor={`bm-yes-${i}`} className="text-xs">Yes</Label></div>
                                        <div className="flex items-center gap-1.5"><RadioGroupItem value="no" id={`bm-no-${i}`} /><Label htmlFor={`bm-no-${i}`} className="text-xs">No</Label></div>
                                      </RadioGroup>
                                    </div>
                                  )}
                                </div>

                                {/* Dynamic Fields */}
                                {isImplantFamily(row.category) ? (
                                  <>
                                    {row.category !== "Implant Bars" ? (
                                    <div className="space-y-1">
                                      <Label className="text-xs">Sub Type 1</Label>
                                      <Select
                                        value={row.subTypeData["caseType1"] || ""}
                                        onValueChange={(v) => updateBulkRow(i, { subTypeData: { ...row.subTypeData, caseType1: v } })}
                                      >
                                        <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Sub Type 1" /></SelectTrigger>
                                        <SelectContent className="bg-emerald-800 text-white">
                                          {CASE_HIERARCHY["Implants"].fields[0].options
                                            .filter((opt) => priceListLoadingForFlow(row.serviceType) || isFieldOptionEnabled("Implants", "caseType1", opt, enabledKeysForFlow(row.serviceType)))
                                            .map((opt) => (
                                              <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                                {opt}
                                              </SelectItem>
                                            ))}
                                        </SelectContent>
                                      </Select>
                                    </div>
                                    ) : (
                                    <div className="space-y-1">
                                      <Label className="text-xs">Arch <Req /></Label>
                                      <Select value={row.subTypeData["arch"] || ""} onValueChange={(v) => updateBulkRow(i, { subTypeData: { ...row.subTypeData, arch: v } })}>
                                        <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Arch" /></SelectTrigger>
                                        <SelectContent className="bg-emerald-800 text-white">
                                          {CASE_HIERARCHY["Implant Bars"].fields[1].options.map((opt) => (
                                            <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">{opt}</SelectItem>
                                          ))}
                                        </SelectContent>
                                      </Select>
                                    </div>
                                    )}

                                    <div className="space-y-1">
                                      <Label className="text-xs">Teeth for Implant ({row.toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                                      <ToothChart selected={row.teeth} onChange={(t) => updateBulkRow(i, { teeth: t })} system={row.toothSystem} onChangeSystem={(sys) => updateBulkRow(i, { toothSystem: sys })} />
                                    </div>

                                    <div className="space-y-1">
                                      <Label className="text-xs">Crown & Bridge type (optional)</Label>
                                      <Select
                                        value={row.subTypeData["caseType2"] || "None"}
                                        onValueChange={(v) => {
                                          const nextSubTypeData: Record<string, any> = { ...row.subTypeData, caseType2: v };
                                          if (v === "None") {
                                            delete nextSubTypeData.crownBridgeTeeth;
                                          }
                                          updateBulkRow(i, { subTypeData: nextSubTypeData });
                                        }}
                                      >
                                        <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder="Select Crown & Bridge type" /></SelectTrigger>
                                        <SelectContent className="bg-emerald-800 text-white">
                                          {CASE_HIERARCHY["Implants"].fields[1].options
                                            .filter((opt) => priceListLoadingForFlow(row.serviceType) || isFieldOptionEnabled("Implants", "caseType2", opt, enabledKeysForFlow(row.serviceType)))
                                            .map((opt) => (
                                              <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                                {opt}
                                              </SelectItem>
                                            ))}
                                        </SelectContent>
                                      </Select>
                                    </div>

                                    {row.subTypeData.caseType2 && row.subTypeData.caseType2 !== "None" && (
                                      <div className="space-y-1">
                                        <Label className="text-xs">Teeth for Crown & Bridge ({row.toothSystem === "USA" ? "USA Universal Numbering" : "FDI Numbering System"})</Label>
                                        <ToothChart
                                          selected={row.subTypeData.crownBridgeTeeth || []}
                                          onChange={(t) => updateBulkRow(i, { subTypeData: { ...row.subTypeData, crownBridgeTeeth: t } })}
                                          system={row.toothSystem}
                                          onChangeSystem={(sys) => updateBulkRow(i, { toothSystem: sys })}
                                        />
                                        {(!row.subTypeData.crownBridgeTeeth || row.subTypeData.crownBridgeTeeth.length === 0) && (
                                          <p className="text-[10px] text-amber-600">
                                            Not required to submit, but the design team will need this.
                                          </p>
                                        )}
                                      </div>
                                    )}
                                  </>
                                ) : (
                                  <>
                                    {CASE_HIERARCHY[row.category as keyof typeof CASE_HIERARCHY]?.fields.map((field) => (
                                      field.name === "die" ? (
                                        <div className="space-y-1 pt-1" key={field.name}>
                                          <div className="flex items-center gap-2">
                                            <input
                                              type="checkbox"
                                              id={`bulk-die-checkbox-${i}`}
                                              disabled={isSubmitting || (!priceListLoadingForFlow(row.serviceType) && !isFieldOptionEnabled(row.category, "die", "Yes", enabledKeysForFlow(row.serviceType)))}
                                              checked={row.subTypeData.die === "Yes"}
                                              onChange={(e) => {
                                                const isChecked = e.target.checked
                                                const nextSubTypeData = { ...row.subTypeData, die: isChecked ? "Yes" : "No" };
                                                const updates: Partial<BulkRow> = { subTypeData: nextSubTypeData };
                                                if (!isChecked) updates.teeth = [];
                                                updateBulkRow(i, updates);
                                              }}
                                              className="h-4 w-4 rounded border-gray-300 text-emerald-600 focus:ring-emerald-500 cursor-pointer"
                                            />
                                            <Label htmlFor={`bulk-die-checkbox-${i}`} className="text-xs font-semibold text-gray-700 cursor-pointer select-none">
                                              Die (per tooth)
                                            </Label>
                                          </div>
                                        </div>
                                      ) : (
                                        <div className="space-y-1" key={field.name}>
                                          <Label className="text-xs">{field.label}{!(field as { optional?: boolean }).optional && <Req />}</Label>
                                          <Select
                                            value={row.subTypeData[field.name] || ""}
                                            onValueChange={(v) => {
                                              const nextSubTypeData = { ...row.subTypeData, [field.name]: v };
                                              const updates: Partial<BulkRow> = { subTypeData: nextSubTypeData };
                                              if (field.name === "die" && v !== "Yes") updates.teeth = [];
                                              updateBulkRow(i, updates);
                                            }}
                                          >
                                            <SelectTrigger className="h-9 bg-emerald-800 text-white hover:bg-emerald-900"><SelectValue placeholder={`Select ${field.label}`} /></SelectTrigger>
                                            <SelectContent className="bg-emerald-800 text-white">
                                              {field.options
                                                .filter((opt) => priceListLoadingForFlow(row.serviceType) || isFieldOptionEnabled(row.category, field.name, opt, enabledKeysForFlow(row.serviceType)))
                                                .map((opt) => (
                                                  <SelectItem key={opt} value={opt} className="focus:bg-emerald-700 focus:text-white">
                                                    {opt}
                                                  </SelectItem>
                                                ))}
                                            </SelectContent>
                                          </Select>
                                        </div>
                                      )
                                    ))}
                                    {row.category === "3D Model"
                                      ? row.subTypeData.die === "Yes" && (
                                        <ToothChart selected={row.teeth} onChange={(t) => updateBulkRow(i, { teeth: t })} system={row.toothSystem} onChangeSystem={(sys) => updateBulkRow(i, { toothSystem: sys })} />
                                      )
                                      : (
                                        <ToothChart selected={row.teeth} onChange={(t) => updateBulkRow(i, { teeth: t })} system={row.toothSystem} onChangeSystem={(sys) => updateBulkRow(i, { toothSystem: sys })} />
                                      )}
                                  </>
                                )}
                                {isMilled(row.serviceType) && (
                                  <MillingFields value={row.milling} onChange={(v) => updateBulkRow(i, { milling: v })} labAddress={labAddress} idPrefix={`bulk-${row.caseId}`} />
                                )}
                                <Textarea
                                  value={row.notes}
                                  onChange={(e) => updateBulkRow(i, { notes: e.target.value })}
                                  placeholder="Notes for this case…"
                                  className="min-h-60px"
                                />
                              </CardContent>
                            </Card>
                          ))}
                        </div>
                        <Button
                          className="w-full bg-emerald-800 text-white hover:bg-emerald-900 font-semibold h-9 rounded-md text-xs mt-2 flex items-center justify-center gap-1.5"
                          onClick={handleBulkSubmit}
                          disabled={isSubmitting || submitCooldown || bulkRows.some(row => row.isUploading)}
                        >
                          {isSubmitting ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Submitting...
                            </>
                          ) : (
                            "Submit All Cases"
                          )}
                        </Button>
                      </>
                    )}
                  </TabsContent>

                  {/* forceMount so uploads/drafts survive a tab switch; the
                      dialog still unmounts it on close for a fresh start. */}
                  <TabsContent
                    value="xml"
                    forceMount
                    className="mt-4 data-[state=inactive]:hidden"
                  >
                    <ThreeShapeImport
                      labAddress={labAddress}
                      onSubmitted={() => {
                                        fetchCases();
                      }}
                      onClose={() => setUploadOpen(false)}
                    />
                  </TabsContent>
                </Tabs>
              </DialogContent>
            </Dialog>
          </div>
        </div>

        {/* Filters */}
        <Card className="shadow-card border-border/50">
          <CardContent className="p-3 space-y-2">
            <div className="flex flex-col lg:flex-row gap-2">
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  className="pl-9 h-8 text-xs"
                  placeholder="Search by case #, type or file name..."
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
            </div>
            <div className="flex gap-1 flex-wrap">
              {[{ key: "All", label: "All" }, ...LAB_STATUS_FILTERS].map((o) => (
                <Button key={o.key} variant={statusFilter === o.key ? "default" : "outline"} size="sm" className="h-7 text-[10px] px-2" onClick={() => setStatusFilter(o.key)}>
                  {o.label}
                </Button>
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
                <Button size="sm" variant="secondary" className="h-8 text-xs" onClick={() => applyFilters()}>
                  Apply
                </Button>
                <Button size="sm" className="h-8 text-xs gap-1.5" onClick={() => void runFetch()} disabled={isFetching}>
                  {isFetching ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                  Fetch
                </Button>
                <Button size="sm" variant="outline" className="h-8 text-xs" onClick={clearFilters} disabled={isFetching}>
                  Clear
                </Button>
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
                    {bulk.selectMode && (
                      <th className="px-3.5 py-2 w-8">
                        <input
                          type="checkbox"
                          title="Select all loaded cases ready for download"
                          checked={filtered.filter(needsDownload).length > 0 && filtered.filter(needsDownload).every((c) => bulk.selected.has(c.id))}
                          onChange={(e) => bulk.setAll(e.target.checked ? filtered.filter(needsDownload).map((c) => c.id) : [])}
                        />
                      </th>
                    )}
                    {["Case ID", "Case Name", "Type", "Case Sub Type", "Teeth", "Status", "Designer", "CreatedAt", "Actions"].map((h) => (
                      <th key={h} className="text-left text-xs font-semibold text-muted-foreground px-3.5 py-2">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {isLoading ? (
                    Array.from({ length: 5 }).map((_, idx) => (
                      <tr key={idx} className="animate-pulse">
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-20"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-20"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-24"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-28"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-12"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-5.5 bg-muted rounded-full w-20"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-20"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-3.5 bg-muted rounded w-16"></div></td>
                        <td className="px-3.5 py-2.5"><div className="h-6 bg-muted rounded w-24"></div></td>
                      </tr>
                    ))
                  ) : (
                    (bulk.selectMode && hideDownloaded ? filtered.filter((c) => !c.clientOutputDownloadedAt) : filtered).map((c) => {
                      const toothNumbers = getOrderedTeeth(c.category, c.subTypeData);
                      const toothSystem = c.subTypeData?.toothSystem || "USA";
                      const restoration = isModelCategory(c.category)
                        ? formatModelSummary(c.subTypeData)
                        : c.subTypeData
                        ? Object.entries(c.subTypeData)
                          .filter(([k, v]) => k !== 'teeth' && k !== 'crownBridgeTeeth' && k !== 'toothSystem' && k !== 'notes' && k !== 'modelRequired' && typeof v === 'string' && v && v.toLowerCase() !== 'none')
                          .map(([, v]) => v)
                          .join(" - ")
                        : c.category || "—";

                      const createdAtFormatted = c.createdAt
                        ? new Date(c.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
                        : "—";

                      return (
                        <tr
                          key={c.id}
                          className={`cursor-pointer transition-colors border-l-2 ${c.status === "on_hold" ? "bg-red-50 hover:bg-red-100/80 border-l-red-500" : c.status === "submitted_to_client" ? "bg-amber-500/[0.04] hover:bg-amber-500/[0.08] border-l-amber-500 font-medium" : "hover:bg-muted/10 border-l-transparent"}`}
                          onClick={() => router.push(`/client/cases/${c.id}`)}
                        >
                          {bulk.selectMode && (
                            <td className="px-3.5 py-2 w-8" onClick={(e) => e.stopPropagation()}>
                              <input
                                type="checkbox"
                                disabled={!isOutputDownloadable(c)}
                                title={isOutputDownloadable(c) ? undefined : "Output not available yet"}
                                checked={bulk.selected.has(c.id)}
                                onChange={() => bulk.toggle(c.id)}
                              />
                            </td>
                          )}
                          <td className="px-3.5 py-2">
                            <div className="flex items-center gap-1.5">
                              <Link
                                href={`/client/cases/${c.id}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={(e) => e.stopPropagation()}
                                className="font-semibold text-[11px] text-slate-800 hover:underline hover:text-primary"
                              >
                                {c.caseNumber || c.id}
                              </Link>
                              {c.clientOutputDownloadedAt && (
                                <span
                                  className="rounded bg-emerald-50 px-1.5 py-0.5 text-[9px] font-medium text-emerald-700"
                                  title={`Outputs downloaded on ${new Date(c.clientOutputDownloadedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}
                                >
                                  Downloaded
                                </span>
                              )}
                              {(() => {
                                const hasUnreadChat = Boolean(c.hasUnreadChat);
                                const todayCount = (c as any).todayMessagesCount || 0;
                                if (!hasUnreadChat && todayCount === 0) return null;
                                return (
                                  <span className="relative inline-flex items-center shrink-0" title={hasUnreadChat ? "New Messages" : `${todayCount} messages today`}>
                                    <MessageSquare className={`h-3.5 w-3.5 shrink-0 ${hasUnreadChat ? "text-emerald-500" : "text-slate-400"}`} />
                                    {hasUnreadChat ? (
                                      <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                                        <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-emerald-500"></span>
                                      </span>
                                    ) : (
                                      <span className="absolute -top-1.5 -right-1.5 min-w-3 h-3 px-0.5 flex items-center justify-center rounded-full bg-red-500 text-white text-[8px] font-bold border border-white leading-none">
                                        {todayCount}
                                      </span>
                                    )}
                                  </span>
                                );
                              })()}
                            </div>
                          </td>
                          <td className="px-3.5 py-2 text-[11px] text-muted-foreground whitespace-nowrap">
                            {removeExtensionFromString(c.scanFileName || "—")}
                          </td>
                          <td className="px-3.5 py-2 text-[11px] text-muted-foreground whitespace-nowrap">{c.category}</td>
                          <td className="px-3.5 py-2 text-[11px] text-foreground font-semibold">{restoration || "—"}</td>
                          <td className="px-3.5 py-2 text-[10px] text-muted-foreground">
                            {hasImplantTeeth(c.category) ? (
                              <div className="flex flex-col">
                                <span>Imp: {toothNumbers.length ? `#${toothNumbers.join(", #")}` : "—"}</span>
                                {(() => {
                                  const cbToothNumbers = c.subTypeData?.crownBridgeTeeth || [];
                                  return cbToothNumbers.length > 0 && (
                                    <span>C&B: #{cbToothNumbers.join(", #")}</span>
                                  );
                                })()}
                              </div>
                            ) : (
                              toothNumbers.length ? `#${toothNumbers.join(", #")} (${toothSystem === "USA" ? "Universal" : toothSystem})` : "—"
                            )}
                          </td>
                          <td className="px-3.5 py-2">
                            <div className="scale-90 origin-left flex items-center gap-1.5">
                              <StatusBadge status={c.status} serviceType={c.serviceType ?? "design_only"} />
                              {(c.serviceType === "design_milling" || c.serviceType === "milling_only") && (
                                <span title={c.serviceType === "milling_only" ? "Milling Only" : "Design + Milling"} className="inline-flex items-center justify-center h-4 w-4 rounded-full bg-primary/10 text-primary shrink-0">
                                  <Factory className="h-2.5 w-2.5" />
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="px-3.5 py-2 text-[11px] text-muted-foreground whitespace-nowrap">{c.designerName || "—"}</td>
                          <td className="px-3.5 py-2 text-[11px] text-muted-foreground whitespace-nowrap">{createdAtFormatted}</td>
                          <td className="px-3.5 py-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              {HOLDABLE_STATUSES.includes(c.status) && (
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold gap-1"
                                  onClick={(e) => { e.stopPropagation(); openHoldDialog(c.id); }}
                                >
                                  <PauseCircle className="h-3.5 w-3.5" /> Put on Hold
                                </Button>
                              )}
                              {canClientCancelCase(c.status) && (
                                <Button
                                  size="sm"
                                  variant="destructive"
                                  className="h-7 text-[10px] px-2 py-0.5 font-semibold gap-1"
                                  onClick={(e) => { e.stopPropagation(); openCancelDialog(c.id, c.caseNumber ?? null); }}
                                >
                                  <Ban className="h-3.5 w-3.5" /> Cancel
                                </Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                  {!isLoading && !isFetching && filtered.length === 0 && (
                    <tr><td colSpan={bulk.selectMode ? 10 : 9} className="px-3.5 py-8 text-center text-xs text-muted-foreground">No cases match your filters</td></tr>
                  )}
                </tbody>
              </table>
            </div>
            {!isLoading && hasMore && (
              <div className="p-3 border-t border-border/50 flex justify-center">
                <Button variant="outline" size="sm" className="h-8 text-xs gap-1.5"
                  onClick={handleLoadMore} disabled={isLoadingMore}>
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

        <Dialog open={!!holdCaseId} onOpenChange={(open) => { if (!open && !isHoldSubmitting) setHoldCaseId(null); }}>
          <DialogContent className="sm:max-w-[480px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">⏸ Put Case on Hold</DialogTitle>
              <p className="text-xs text-muted-foreground">Please specify the reason before putting this case on hold.</p>
            </DialogHeader>

            <div className="grid gap-4 py-2">
              <div className="space-y-2">
                <Label htmlFor="cases-hold-reason-select">Hold Reason</Label>
                <Select value={holdReasonSelect} onValueChange={setHoldReasonSelect}>
                  <SelectTrigger id="cases-hold-reason-select" className="w-full">
                    <SelectValue placeholder="Select a hold reason..." />
                  </SelectTrigger>
                  <SelectContent>
                    {HOLD_REASONS.map((reason) => (
                      <SelectItem key={reason} value={reason}>{reason}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {holdReasonSelect === "Other (please specify)" && (
                <div className="space-y-2">
                  <Label htmlFor="cases-hold-custom-reason">Specify details</Label>
                  <Textarea
                    id="cases-hold-custom-reason"
                    value={holdCustomReason}
                    onChange={(e) => setHoldCustomReason(e.target.value)}
                    placeholder="Please specify other hold reason details..."
                    className="min-h-[100px]"
                  />
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 mt-2">
              <Button variant="outline" onClick={() => setHoldCaseId(null)} disabled={isHoldSubmitting}>
                Cancel
              </Button>
              <Button
                onClick={handleConfirmHold}
                disabled={isHoldSubmitting || !holdReasonSelect || (holdReasonSelect === "Other (please specify)" && !holdCustomReason.trim())}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
              >
                {isHoldSubmitting ? "Putting on hold..." : "Confirm"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={!!cancelCase} onOpenChange={(open) => { if (!open && !isCancelSubmitting) setCancelCase(null); }}>
          <DialogContent className="sm:max-w-[480px]">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">🚫 Cancel Case</DialogTitle>
              <p className="text-xs text-muted-foreground">
                Are you sure you want to cancel case {cancelCase?.caseNumber || ""}? This stops all work on the case and cannot be undone.
              </p>
            </DialogHeader>

            <div className="grid gap-4 py-2">
              <div className="space-y-2">
                <Label htmlFor="cases-cancel-reason">
                  Cancellation Reason <span className="font-normal text-muted-foreground">(optional)</span>
                </Label>
                <Textarea
                  id="cases-cancel-reason"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Add a note about why this case is being cancelled..."
                  className="min-h-[100px]"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 mt-2">
              <Button variant="outline" onClick={() => setCancelCase(null)} disabled={isCancelSubmitting}>
                Keep Case
              </Button>
              <Button
                onClick={handleConfirmCancel}
                disabled={isCancelSubmitting}
                className="bg-red-600 hover:bg-red-700 text-white"
              >
                {isCancelSubmitting ? "Cancelling..." : "Yes, Cancel Case"}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        <BulkDownloadDialog
          open={bulkDialogOpen}
          onOpenChange={setBulkDialogOpen}
          scope="client_output"
          caseIds={Array.from(bulk.selected)}
          onStarted={bulk.exit}
        />
      </div>

  );
}
