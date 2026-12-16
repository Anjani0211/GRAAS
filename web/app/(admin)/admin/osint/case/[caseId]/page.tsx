"use client";

import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AdminHeader } from "@/components/layout/admin-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  useOsintInvestigation,
  useOsintAddEvidence,
  useOsintPatchEvidence,
  useOsintDeleteEvidence,
  useOsintPatchDraft,
  useOsintFinalize,
  useOsintSubmitLe,
  useOsintRunTool,
  useOsintDeleteTool,
} from "@/lib/queries";
import { API_BASE, osintApi, downloadReport, SENIOR_ANALYST_ROLE_LIST, type GrassReportDownloadFormat } from "@/lib/api";
import type { GraphNode, GraphLink, ClusterAlertType } from "@/lib/types";
import { describeEnrichment, simulateOcrFromFileName } from "@/lib/osint-utils";
import { categoryConfig, statusConfig, cn } from "@/lib/utils";
import { useAuthStore } from "@/lib/store";
import { resolveRefreshedScreenshotHref, screenshotHref } from "@/lib/screenshot-links";
import { DispatchPanel } from "@/components/osint/dispatch-panel";
import { AssistPanel } from "@/components/osint/assist-panel";

// Dynamically imported to avoid SSR issues with canvas
const ForceGraph2D = dynamic(() => import("react-force-graph-2d"), { ssr: false });

import type {
  OsintConfidence,
  OsintEntity,
  OsintEntityType,
  OsintEnrichment,
  OsintCluster,
  OsintHashRecord,
  OsintCustomTool,
  OsintRunEvent,
  OsintRunStage,
  OsintToolKind,
  OsintInvestigation as OsintInvestigationT,
} from "@/lib/types";
import { useQueryClient } from "@tanstack/react-query";
import {
  Loader2,
  ArrowLeft,
  Play,
  RotateCw,
  CheckCircle2,
  AlertCircle,
  Lock,
  Bot,
  Radar,
  Network,
  FileText,
  Trash2,
  Sparkles,
  Shield,
  Hash,
  Phone as PhoneIcon,
  Link2,
  Globe,
  Wallet,
  MessageSquare,
  UserRound,
  BadgeCheck,
  Eye,
  Download,
  Printer,
  Plus,
  Wrench,
  FileSearch,
  Database,
  Paperclip,
  Clock,
  ChevronDown,
  ArrowRight,
  Info,
  AlertTriangle,
  Maximize2,
  Minimize2,
  EyeOff,
  Fish,
  Zap,
  IndianRupee,
  ExternalLink,
  Share2,
  Mail,
  Briefcase,
  CircleDot,
  Check,
  X,
} from "lucide-react";

type StageStatus = "idle" | "running" | "queued" | "completed" | "failed";

type PipelineLog = {
  id: string;
  ts: string;
  level: "info" | "success" | "error" | "warn";
  stage: OsintRunStage;
  message: string;
  thumbnailB64?: string;
  toolName?: string;
  callId?: string;
};

const STAGES: Array<{ id: OsintRunStage; label: string; icon: typeof Lock; blurb: string }> = [
  {
    id: "intake",
    label: "Secure Intake & Hashing",
    icon: Lock,
    blurb: "Append-only SHA-256 manifest; chain of custody locked under BSA §63.",
  },
  {
    id: "parse",
    label: "Multimodal Parsing",
    icon: Bot,
    blurb: "Forensic entity extraction with Pydantic-style schema validation.",
  },
  {
    id: "osint",
    label: "OSINT Enrichment",
    icon: Radar,
    blurb: "Live enrichment via WhoisXML & VirusTotal with confidence grading.",
  },
  {
    id: "correlation",
    label: "Correlation & Graph Analysis",
    icon: Network,
    blurb: "Cross-case cluster detection and modus-operandi classification.",
  },
  {
    id: "report",
    label: "Report Generation & HITL",
    icon: FileText,
    blurb: "GRASSReport v1.0 auto-composed; analyst badge required before LE dispatch.",
  },
];

const LE_OPTIONS = [
  "State Cyber Crime Police Station",
  "District Cyber Cell",
  "NCRP / 1930 portal (reference)",
  "CERT-In",
  "Interpol (cross-border)",
];

const CONFIDENCE_META: Record<OsintConfidence, { cls: string; dot: string }> = {
  VERIFIED: { cls: "border-emerald-300 bg-emerald-50 text-emerald-800", dot: "bg-emerald-500" },
  HIGH: { cls: "border-blue-300 bg-blue-50 text-blue-800", dot: "bg-blue-500" },
  MEDIUM: { cls: "border-amber-300 bg-amber-50 text-amber-800", dot: "bg-amber-500" },
  LOW: { cls: "border-gray-300 bg-gray-50 text-gray-700", dot: "bg-gray-400" },
  UNVERIFIED: { cls: "border-red-300 bg-red-50 text-red-700", dot: "bg-red-500" },
};

const ENTITY_META: Record<OsintEntityType, { label: string; plural: string; icon: typeof PhoneIcon }> = {
  phone: { label: "Phone", plural: "Phones", icon: PhoneIcon },
  upi: { label: "UPI ID", plural: "UPI IDs", icon: IndianRupee },
  email: { label: "Email", plural: "Emails", icon: Mail },
  url: { label: "URL", plural: "URLs", icon: Link2 },
  domain: { label: "Domain", plural: "Domains", icon: Globe },
  ipv4: { label: "IPv4", plural: "IPs", icon: Network },
  wallet: { label: "Crypto wallet", plural: "Wallets", icon: Wallet },
  telegram: { label: "Telegram", plural: "Telegram", icon: MessageSquare },
  username: { label: "Username", plural: "Usernames", icon: UserRound },
};

/** Always shown in the Entity Counts box (others appear only when present). */
const CORE_ENTITY_TYPES: OsintEntityType[] = ["phone", "upi", "email", "url", "domain"];

const TOOL_OPTIONS: Array<{ kind: OsintToolKind; label: string; placeholder: string; icon: typeof Globe }> = [
  { kind: "whois", label: "WHOIS domain lookup", placeholder: "example.com", icon: Globe },
  { kind: "ip", label: "IP reputation (VirusTotal)", placeholder: "8.8.8.8", icon: Network },
  { kind: "urlscan", label: "URL / domain reputation (VirusTotal)", placeholder: "https://bad.example.com", icon: Link2 },
  { kind: "shodan", label: "Shodan (stub)", placeholder: "apache 2.4 country:IN", icon: Radar },
];

function shortHash(h: string): string {
  return h && h.length > 16 ? `${h.slice(0, 8)}…${h.slice(-6)}` : h || "";
}

function nowIso() {
  return new Date().toISOString();
}

/** Minimal safe markdown renderer for the GRASSReport subset (headings, bold, tables, bullets, code). */
function renderMarkdown(md: string): string {
  if (!md) return "";
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

  const inline = (s: string) =>
    escape(s)
      .replace(/`([^`]+)`/g, '<code class="rounded bg-secondary px-1 py-0.5 text-[11px]">$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");

  const lines = md.split(/\r?\n/);
  const out: string[] = [];
  let inTable = false;
  let inCode = false;
  let inList = false;

  const closeList = () => {
    if (inList) {
      out.push("</ul>");
      inList = false;
    }
  };
  const closeTable = () => {
    if (inTable) {
      out.push("</tbody></table></div>");
      inTable = false;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    if (line.startsWith("```")) {
      closeList();
      closeTable();
      if (inCode) {
        out.push("</code></pre>");
      } else {
        out.push('<pre class="mt-2 overflow-auto rounded-lg border border-border bg-secondary/60 p-3 text-[11px]"><code>');
      }
      inCode = !inCode;
      continue;
    }
    if (inCode) {
      out.push(escape(line));
      continue;
    }

    if (/^#{1,3}\s/.test(line)) {
      closeList();
      closeTable();
      const level = line.match(/^#{1,3}/)![0].length;
      const text = line.replace(/^#{1,3}\s+/, "");
      const size =
        level === 1 ? "text-xl font-bold mt-4" : level === 2 ? "text-base font-bold mt-4 text-foreground" : "text-sm font-semibold mt-3 text-foreground";
      out.push(`<h${level} class="${size}">${inline(text)}</h${level}>`);
      continue;
    }

    if (line.startsWith("|") && line.endsWith("|")) {
      const isSeparator = /^\|\s*[:-]+\s*(\|\s*[:-]+\s*)+\|$/.test(line);
      if (isSeparator) continue;
      const cells = line
        .slice(1, -1)
        .split("|")
        .map((c) => c.trim());
      if (!inTable) {
        closeList();
        out.push('<div class="my-3 overflow-x-auto rounded-lg border border-border"><table class="w-full min-w-[520px] text-xs"><thead class="bg-secondary/40 text-left"><tr>');
        for (const c of cells) out.push(`<th class="px-3 py-2 font-medium text-muted-foreground">${inline(c)}</th>`);
        out.push("</tr></thead><tbody>");
        inTable = true;
      } else {
        out.push('<tr class="border-t border-border/60">');
        for (const c of cells) out.push(`<td class="px-3 py-2 align-top">${inline(c)}</td>`);
        out.push("</tr>");
      }
      continue;
    } else if (inTable) {
      closeTable();
    }

    if (line.startsWith("- ")) {
      if (!inList) {
        out.push('<ul class="ml-5 list-disc space-y-1 text-sm">');
        inList = true;
      }
      out.push(`<li>${inline(line.slice(2))}</li>`);
      continue;
    } else if (inList && line.trim() === "") {
      closeList();
      continue;
    } else if (inList) {
      closeList();
    }

    if (line.trim() === "") {
      out.push("");
    } else {
      out.push(`<p class="mt-2 text-sm leading-6">${inline(line)}</p>`);
    }
  }
  closeList();
  closeTable();
  if (inCode) out.push("</code></pre>");
  return out.join("\n");
}

export default function OsintCaseWorkspacePage() {
  const params = useParams();
  const search = useSearchParams();
  const caseId = String(params.caseId ?? "");
  const qc = useQueryClient();
  const { user } = useAuthStore();
  const canFinalize = user ? SENIOR_ANALYST_ROLE_LIST.includes(user.role) : false;
  const [reportExportErr, setReportExportErr] = useState<string | null>(null);

  const runReportDownload = useCallback(
    async (format: GrassReportDownloadFormat) => {
      setReportExportErr(null);
      try {
        await downloadReport(caseId, format);
      } catch (err) {
        setReportExportErr(err instanceof Error ? err.message : "Report download failed");
      }
    },
    [caseId],
  );

  // Graph state
  const [selectedGraphNode, setSelectedGraphNode] = useState<GraphNode | null>(null);
  const [showGraph, setShowGraph] = useState(true);
  const [graphExpanded, setGraphExpanded] = useState(false);
  const graphQuery = useQuery({
    queryKey: ["osint-graph", caseId],
    queryFn: () => osintApi.getGraph(caseId),
    enabled: showGraph && !!caseId,
    staleTime: 60_000,
  });

  // react-force-graph mutates link.source/target into node objects. Build a stable
  // copy once per fetch: rebuilding per render left links bound to stale node
  // objects (every edge collapsed onto the centre) and restarted the simulation.
  const forceGraphData = useMemo(() => {
    const g = graphQuery.data;
    if (!g) return { nodes: [], links: [] };
    const ids = new Set(g.nodes.map((n) => n.id));
    return {
      nodes: g.nodes.map((n) => ({ ...n })),
      links: g.links
        .filter((l) => ids.has(String(l.source)) && ids.has(String(l.target)))
        .map((l) => ({ ...l })),
    };
  }, [graphQuery.data]);

  // Size the canvas to its box; without an explicit width it takes the full
  // window width and pushes the page layout off-screen.
  // Callback ref: the box mounts only once both the case and the graph have loaded.
  const [graphBoxEl, setGraphBoxEl] = useState<HTMLDivElement | null>(null);
  const graphFgRef = useRef<GraphInstance | null>(null);
  const [graphWidth, setGraphWidth] = useState(0);
  useEffect(() => {
    if (!graphBoxEl) return;
    const measure = () => setGraphWidth(Math.max(280, Math.floor(graphBoxEl.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(graphBoxEl);
    return () => ro.disconnect();
  }, [graphBoxEl]);

  // Fit once per dataset when the layout settles; refit when the box changes size.
  // (Fitting on every engine stop would yank the view while the analyst drags nodes.)
  const graphFittedRef = useRef(false);
  useEffect(() => {
    graphFittedRef.current = false;
  }, [forceGraphData]);
  useEffect(() => {
    if (!graphFittedRef.current) return;
    const t = window.setTimeout(() => graphFgRef.current?.zoomToFit?.(400, 48), 80);
    return () => window.clearTimeout(t);
  }, [graphExpanded, graphWidth]);
  const onGraphEngineStop = useCallback(() => {
    if (graphFittedRef.current) return;
    graphFittedRef.current = true;
    graphFgRef.current?.zoomToFit?.(400, 48);
  }, []);

  const graphNodeCount = forceGraphData.nodes.length;
  const [hoveredGraphNodeId, setHoveredGraphNodeId] = useState<string | null>(null);

  // Spread nodes out: the default forces pack a 100+ node star into a tight ball.
  const setGraphInstance = useCallback((inst: GraphInstance | null) => {
    graphFgRef.current = inst;
    if (!inst) return;
    inst.d3Force?.("charge")?.strength?.(-60);
    inst.d3Force?.("link")?.distance?.(70);
    inst.d3ReheatSimulation?.();
  }, []);
  const selectedGraphNodeId = selectedGraphNode?.id;
  const paintGraphNode = useCallback(
    (node: unknown, ctx: CanvasRenderingContext2D, scale: number) => {
      const n = node as GraphNode & { x?: number; y?: number };
      if (n.x == null || n.y == null) return;
      const isCase = n.type === "Case";
      const selected = selectedGraphNodeId === n.id;
      const hovered = hoveredGraphNodeId === n.id;
      const color = NODE_COLORS[n.type] ?? DEFAULT_NODE_COLOR;
      const r = isCase ? 9 : 5;

      ctx.beginPath();
      ctx.arc(n.x, n.y, r + 3, 0, 2 * Math.PI);
      ctx.fillStyle = `${color}2e`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.lineWidth = (selected ? 2.5 : 1.5) / scale;
      ctx.strokeStyle = selected ? "#0f172a" : "#ffffff";
      ctx.stroke();

      // Labels only where they stay readable: the case, the selection/hover, small graphs, or deep zoom.
      if (!(isCase || selected || hovered || graphNodeCount <= 24 || scale >= 3)) return;
      const raw = isCase ? `Case · ${n.label}` : n.label;
      const text = raw.length > 32 ? `${raw.slice(0, 31)}…` : raw;
      const fontSize = (isCase ? 12 : 10.5) / scale;
      ctx.font = `${isCase ? 600 : 500} ${fontSize}px Inter, ui-sans-serif, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      const y = n.y + r + 4 / scale;
      const w = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.fillRect(n.x - w / 2 - 3 / scale, y - 1 / scale, w + 6 / scale, fontSize + 3 / scale);
      ctx.fillStyle = isCase ? "#0f172a" : "#334155";
      ctx.fillText(text, n.x, y);
    },
    [selectedGraphNodeId, hoveredGraphNodeId, graphNodeCount],
  );
  const paintGraphPointer = useCallback((node: unknown, color: string, ctx: CanvasRenderingContext2D) => {
    const n = node as GraphNode & { x?: number; y?: number };
    if (n.x == null || n.y == null) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(n.x, n.y, n.type === "Case" ? 12 : 8, 0, 2 * Math.PI);
    ctx.fill();
  }, []);

  const { data, isLoading, isError, error } = useOsintInvestigation(caseId);
  const caseData = data?.case;
  const inv: OsintInvestigationT | undefined = data?.investigation;
  const screenshotQuery = useQuery({
    queryKey: ["osintAgentScreenshots", caseId, inv?.lastRunId || ""],
    queryFn: () => osintApi.getAgentScreenshots(caseId, inv?.lastRunId || undefined),
    enabled: !!caseId && !!inv?.lastRunId,
    staleTime: 15_000,
  });
  const addEv = useOsintAddEvidence();
  const patchEv = useOsintPatchEvidence();
  const delEv = useOsintDeleteEvidence();
  const patchDraft = useOsintPatchDraft();
  const finalize = useOsintFinalize();
  const submitLe = useOsintSubmitLe();
  const runTool = useOsintRunTool();
  const delTool = useOsintDeleteTool();

  const screenshotPathByCallId = useMemo(() => {
    const map = new Map<string, string>();
    for (const shot of screenshotQuery.data?.screenshots ?? []) {
      map.set(shot.callId, screenshotHref(API_BASE, shot.downloadPath));
    }
    return map;
  }, [screenshotQuery.data?.screenshots]);
  const openFullScreenshot = useCallback(
    async (callId: string) => {
      const fresh = await screenshotQuery.refetch();
      const href = resolveRefreshedScreenshotHref(
        callId,
        API_BASE,
        fresh.data?.screenshots,
        screenshotPathByCallId,
      );
      if (!href) return;
      window.open(href, "_blank", "noopener,noreferrer");
    },
    [screenshotPathByCallId, screenshotQuery],
  );

  // Editable drafts (for manual edits before finalise/submit)
  const [draftText, setDraftText] = useState("");
  const [finalText, setFinalText] = useState("");
  const evidenceFileInputRef = useRef<HTMLInputElement>(null);

  // Live pipeline overlay (during streaming run)
  const [pipelineStatus, setPipelineStatus] = useState<StageStatus>("idle");
  const [stageStatus, setStageStatus] = useState<Record<OsintRunStage, StageStatus>>({
    intake: "idle",
    parse: "idle",
    osint: "idle",
    correlation: "idle",
    report: "idle",
  });
  const [logs, setLogs] = useState<PipelineLog[]>([]);
  const abortRef = useRef<AbortController | null>(null);

  // LE handoff
  const [leAgency, setLeAgency] = useState(LE_OPTIONS[0]);
  const [leDistrict, setLeDistrict] = useState("");
  const [leRef, setLeRef] = useState("");
  const [analystId, setAnalystId] = useState("");

  // Report view mode (inline preview vs editable source)
  const [reportView, setReportView] = useState<"preview" | "source">("preview");

  // Add-tool form
  const [toolKind, setToolKind] = useState<OsintToolKind>("whois");
  const [toolQuery, setToolQuery] = useState("");
  const [toolAttach, setToolAttach] = useState(true);

  const stageRefs = {
    intake: useRef<HTMLDivElement>(null),
    parse: useRef<HTMLDivElement>(null),
    osint: useRef<HTMLDivElement>(null),
    correlation: useRef<HTMLDivElement>(null),
    report: useRef<HTMLDivElement>(null),
  } as const;

  // Stage accordions + panel toggles
  const [openStages, setOpenStages] = useState<Set<OsintRunStage>>(() => new Set<OsintRunStage>(["parse"]));
  const toggleStage = useCallback((id: OsintRunStage) => {
    setOpenStages((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);
  const openAndScrollToStage = useCallback(
    (id: OsintRunStage) => {
      setOpenStages((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
      window.setTimeout(() => stageRefs[id].current?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
    },
    // stageRefs is stable (refs are mutable)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const [showEntityList, setShowEntityList] = useState(false);
  const [showInvalidList, setShowInvalidList] = useState(false);
  const [liveExpanded, setLiveExpanded] = useState(false);
  const now = useNow(60_000);

  // Sync editable fields from server truth
  useEffect(() => {
    if (inv) {
      setDraftText(inv.draftReport || inv.reportMarkdown || "");
      setFinalText(inv.finalReport || "");
    }
  }, [inv?.draftReport, inv?.finalReport, inv?.reportMarkdown, caseId]);

  // If we come back to a completed run, reflect its status
  useEffect(() => {
    if (!inv) return;
    if (inv.lastRunStatus === "completed" && pipelineStatus === "idle") {
      setStageStatus({
        intake: "completed",
        parse: "completed",
        osint: "completed",
        correlation: "completed",
        report: "completed",
      });
      setPipelineStatus("completed");
    }
  }, [inv?.lastRunStatus]);

  const pushLog = useCallback(
    (
      stage: OsintRunStage,
      message: string,
      level: PipelineLog["level"] = "info",
      extra?: Pick<PipelineLog, "thumbnailB64" | "toolName">,
      callId?: string,
    ) => {
      setLogs((prev) =>
        [
          {
            id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
            ts: nowIso(),
            stage,
            level,
            message,
            thumbnailB64: extra?.thumbnailB64,
            toolName: extra?.toolName,
            callId,
          },
          ...prev,
        ].slice(0, 120),
      );
    },
    [],
  );

  const setStage = useCallback(
    (id: OsintRunStage, status: StageStatus) => {
      setStageStatus((prev) => ({ ...prev, [id]: status }));
      if (status === "running") {
        setOpenStages((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
        stageRefs[id].current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    },
    // stageRefs is stable (refs are mutable)
    [],
  );

  const runInvestigation = useCallback(async () => {
    if (!caseData || pipelineStatus === "running" || pipelineStatus === "queued") return;
    abortRef.current?.abort();
    abortRef.current = new AbortController();

    setPipelineStatus("running");
    setStageStatus({ intake: "idle", parse: "idle", osint: "idle", correlation: "idle", report: "idle" });
    setLogs([]);

    try {
      await osintApi.runInvestigation(
        caseId,
        (event: OsintRunEvent) => {
          switch (event.type) {
            case "run_started":
              pushLog("intake", `Run ${event.runId.slice(0, 8)} started`, "info");
              break;
            case "stage_started":
              setStage(event.stage, "running");
              pushLog(event.stage, `Stage ${event.stage} started.`, "info");
              break;
            case "stage_log":
              pushLog(event.stage, event.message, event.level);
              break;
            case "stage_completed":
              setStage(event.stage, "completed");
              pushLog(event.stage, `Stage ${event.stage} completed.`, "success");
              break;
            case "stage_failed":
              setStage(event.stage, "failed");
              pushLog(event.stage, event.message, "error");
              break;
            case "stage_skipped":
              pushLog(event.stage, `Skipped (${event.reason})`, "warn");
              break;
            case "run_queued":
              setPipelineStatus("queued");
              pushLog("intake", `Queued (job ${event.jobId}, ${event.priority}) — polling for completion…`, "warn");
              break;
            case "agent_iteration":
              pushLog("osint", `AI iteration ${event.iterNum}: ${event.toolName} — ${event.reasoning}`, "info");
              break;
            case "agent_screenshot":
              pushLog(
                "osint",
                `Screenshot captured for ${event.toolName} (${event.callId.slice(0, 8)}...)`,
                "success",
                { thumbnailB64: event.thumbnailB64, toolName: event.toolName },
                event.callId,
              );
              break;
            case "agent_new_lead":
              pushLog("osint", `New lead: ${event.entityType} ${event.entity} (from ${event.foundIn.slice(0, 8)}...)`, "warn");
              break;
            case "agent_complete":
              pushLog("report", `Agent complete: ${event.exitReason} after ${event.totalCalls} calls. ${event.summary}`, "success");
              break;
            case "done":
              setPipelineStatus("completed");
              pushLog("report", "Pipeline finished. Report persisted.", "success");
              qc.setQueryData(["osintInvestigation", caseId], (prev: unknown) => {
                if (!prev || typeof prev !== "object") return prev;
                return { ...(prev as Record<string, unknown>), investigation: event.investigation };
              });
              qc.invalidateQueries({ queryKey: ["osintInvestigation", caseId] });
              qc.invalidateQueries({ queryKey: ["osintAgentScreenshots", caseId] });
              break;
            case "error":
              setPipelineStatus("failed");
              pushLog("report", event.message, "error");
              break;
          }
        },
        abortRef.current.signal,
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Pipeline crashed";
      setPipelineStatus("failed");
      pushLog("report", msg, "error");
    }
  }, [caseData, caseId, pipelineStatus, pushLog, qc, setStage]);

  // Auto-start via ?autostart=1 (from case page / queue)
  const didAutoStartRef = useRef(false);
  useEffect(() => {
    if (didAutoStartRef.current) return;
    if (!caseData || !inv) return;
    if (search?.get("autostart") === "1" && pipelineStatus === "idle") {
      didAutoStartRef.current = true;
      void runInvestigation();
    }
  }, [caseData, inv, pipelineStatus, runInvestigation, search]);

  useEffect(() => {
    if (pipelineStatus !== "queued") return;
    const id = window.setInterval(() => {
      void qc.invalidateQueries({ queryKey: ["osintInvestigation", caseId] });
    }, 2500);
    return () => clearInterval(id);
  }, [pipelineStatus, caseId, qc]);

  useEffect(() => {
    if (pipelineStatus !== "queued" || !inv) return;
    if (inv.lastRunStatus === "completed") {
      setPipelineStatus("completed");
      setStageStatus({
        intake: "completed",
        parse: "completed",
        osint: "completed",
        correlation: "completed",
        report: "completed",
      });
      void qc.invalidateQueries({ queryKey: ["osintInvestigation", caseId] });
    } else if (inv.lastRunStatus === "failed") {
      setPipelineStatus("failed");
      void qc.invalidateQueries({ queryKey: ["osintInvestigation", caseId] });
    }
  }, [pipelineStatus, inv, inv?.lastRunStatus, caseId, qc]);

  const [lastToolNote, setLastToolNote] = useState<string | null>(null);

  const onAddTool = useCallback(() => {
    if (!toolQuery.trim()) return;
    setLastToolNote(null);
    runTool.mutate(
      { caseId, kind: toolKind, query: toolQuery.trim(), attach: toolAttach },
      {
        onSuccess: (data) => {
          setToolQuery("");
          if (data.provider === "mock" || (data.tool?.result as { mock?: boolean } | undefined)?.mock) {
            setLastToolNote(
              "Demo/mock result — API key missing. Do not treat this as live OSINT; clear before finalizing reports.",
            );
          } else {
            setLastToolNote(`Live provider: ${data.provider}`);
          }
        },
      },
    );
  }, [caseId, runTool, toolAttach, toolKind, toolQuery]);

  const handlePrint = useCallback(() => {
    if (typeof window === "undefined") return;
    const html = renderMarkdown(inv?.reportMarkdown || draftText);
    const w = window.open("", "_blank", "width=900,height=1000");
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>${inv?.reportJson && typeof inv.reportJson === "object" ? (inv.reportJson as Record<string, unknown>).case_id ?? "GRASSReport" : "GRASSReport"}</title>
<style>
  body { font: 14px/1.55 -apple-system,BlinkMacSystemFont,'Segoe UI',Inter,sans-serif; color: #0a0a0a; margin: 32px; max-width: 900px; }
  h1 { font-size: 22px; }
  h2 { font-size: 16px; margin-top: 18px; border-top: 1px solid #eee; padding-top: 12px; }
  h3 { font-size: 14px; margin-top: 12px; }
  table { border-collapse: collapse; width: 100%; margin-top: 8px; font-size: 12px; }
  th, td { border: 1px solid #e5e7eb; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f8fafc; }
  code { background: #f1f5f9; padding: 1px 4px; border-radius: 4px; font-size: 12px; }
  pre { background: #f1f5f9; padding: 10px; border-radius: 6px; overflow: auto; }
  ul { padding-left: 20px; }
</style></head><body>${html}</body></html>`);
    w.document.close();
    setTimeout(() => {
      w.focus();
      w.print();
    }, 250);
  }, [inv?.reportMarkdown, draftText, inv?.reportJson]);


  if (isLoading || !caseData || !inv) {
    return (
      <>
        <AdminHeader title="OSINT workspace" />
        <div className="flex justify-center py-24">
          <Loader2 className="size-10 animate-spin text-primary" />
        </div>
      </>
    );
  }

  if (isError) {
    return (
      <>
        <AdminHeader title="OSINT workspace" />
        <p className="px-6 py-12 text-sm text-red-600 sm:px-8">
          {error instanceof Error ? error.message : "Failed to load"}
        </p>
      </>
    );
  }

  const catLabel = categoryConfig[caseData.category]?.label ?? caseData.category;
  const statusMeta = statusConfig[caseData.status];
  const completedStages = Object.values(stageStatus).filter((s) => s === "completed").length;
  const progressPct = Math.round((completedStages / STAGES.length) * 100);
  const hasReport = !!(inv.reportMarkdown && inv.reportMarkdown.trim().length > 0);
  const isBusy = pipelineStatus === "running" || pipelineStatus === "queued";
  const hasPriorRun = Boolean(inv.lastRunAt) || pipelineStatus === "completed" || pipelineStatus === "failed";
  const lastRunFailed = pipelineStatus === "failed" || (pipelineStatus === "idle" && inv.lastRunStatus === "failed");
  const lastUpdatedIso = inv.lastRunAt || caseData.updatedAt;
  const entities = inv.entities ?? [];
  const invalidCount = inv.invalidEntities?.length ?? 0;
  const entityCounts = countEntities(entities);
  const enrichmentCount = inv.enrichments?.length ?? 0;
  const clusterCount = inv.clusters?.length ?? 0;

  const stageSummary: Record<OsintRunStage, string | undefined> = {
    intake: inv.evidenceItems.length
      ? `${inv.evidenceItems.length} file${inv.evidenceItems.length === 1 ? "" : "s"}`
      : undefined,
    parse: entities.length ? `${entities.length} entities` : undefined,
    osint: enrichmentCount ? `${enrichmentCount} lookups` : undefined,
    correlation: clusterCount
      ? `${clusterCount} alert${clusterCount === 1 ? "" : "s"}`
      : inv.modusOperandi?.code,
    report: hasReport ? "Report ready" : undefined,
  };

  const activity: ActivityEntry[] =
    logs.length > 0
      ? logs.map((log, i) => ({
          id: log.id,
          level: pipelineStatus === "running" && i === 0 && log.level === "info" ? "running" : log.level,
          title: log.message,
          detail: STAGES.find((s) => s.id === log.stage)?.label,
          ts: log.ts,
          thumbnailB64: log.thumbnailB64,
          toolName: log.toolName,
          callId: log.callId,
        }))
      : summarizeLastRun(inv);

  const pipelineLabel = isBusy
    ? pipelineStatus === "queued"
      ? "Queued"
      : "Running"
    : pipelineStatus === "completed"
      ? "Complete"
      : lastRunFailed
        ? "Last run failed"
        : "Not started";

  const graphData = graphQuery.data;
  const graphHeight = graphExpanded ? 680 : 420;
  const graphTypeCounts = forceGraphData.nodes.reduce<Record<string, number>>((acc, n) => {
    acc[n.type] = (acc[n.type] ?? 0) + 1;
    return acc;
  }, {});

  return (
    <>
      <AdminHeader title={`OSINT · ${caseData.caseNumber}`} />
      <div className="mx-auto max-w-[1440px] px-4 pb-12 pt-4 sm:px-6 lg:px-8">
        {/* ── Page header ── */}
        <Link
          href="/admin/osint"
          className="inline-flex items-center gap-1.5 rounded-md text-sm font-medium text-foreground/80 transition-colors duration-200 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ArrowLeft className="size-4" />
          Back to Queue
        </Link>

        <div className="mt-4 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-2xl bg-primary-soft/60 text-primary ring-1 ring-primary/10">
              <FileSearch className="size-7" aria-hidden />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-[28px]">
                  OSINT · {caseData.caseNumber}
                </h1>
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold",
                    statusMeta?.bg ?? "bg-secondary",
                    statusMeta?.color ?? "text-foreground",
                  )}
                >
                  <span className="size-2 rounded-full bg-current" aria-hidden />
                  {statusMeta?.label ?? caseData.status}
                </span>
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
                <span>{catLabel} Investigation</span>
                <span aria-hidden className="text-muted-foreground/40">|</span>
                <span>Created: {formatDateTime(caseData.createdAt)}</span>
                <span aria-hidden className="text-muted-foreground/40">|</span>
                <Link
                  href={`/admin/case/${caseData.id}`}
                  className="font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Case record
                </Link>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isBusy ? (
              <Button disabled className="h-11 gap-2 rounded-xl px-5">
                <Loader2 className="animate-spin" />
                {pipelineStatus === "queued" ? "Queued…" : "Running…"}
              </Button>
            ) : hasPriorRun ? (
              <>
                <Button variant="outline" onClick={runInvestigation} className="h-11 gap-2 rounded-xl px-5">
                  <RotateCw />
                  {lastRunFailed ? "Retry Investigation" : "Re-run Investigation"}
                </Button>
                {hasReport && (
                  <Button onClick={() => openAndScrollToStage("report")} className="h-11 gap-2 rounded-xl px-5">
                    <FileText />
                    View Report
                  </Button>
                )}
              </>
            ) : (
              <Button onClick={runInvestigation} className="h-11 gap-2 rounded-xl px-5">
                <Play />
                Start Investigation
              </Button>
            )}
          </div>
        </div>

        {/* ── KPI cards ── */}
        <div className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <StatCard
            icon={Database}
            label="Pipeline Progress"
            value={
              <>
                {completedStages} <span className="text-muted-foreground">/ {STAGES.length}</span>
              </>
            }
            sub="Stages completed"
          >
            <div
              className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary"
              role="progressbar"
              aria-label="Pipeline progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPct}
            >
              <div
                className={cn(
                  "h-full rounded-full transition-all duration-500",
                  lastRunFailed ? "bg-red-500" : "bg-primary",
                )}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </StatCard>
          <StatCard icon={Paperclip} label="Evidence" value={inv.evidenceItems.length} sub="Files collected" />
          <StatCard
            icon={Network}
            label="Entities"
            value={entities.length}
            sub={invalidCount ? `Identified · ${invalidCount} need review` : "Identified"}
          />
          <StatCard
            icon={Clock}
            label="Last Updated"
            value={timeAgo(lastUpdatedIso, now)}
            sub={formatDateTime(lastUpdatedIso)}
          />
        </div>

        <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="min-w-0 space-y-6">
            {/* ── Pipeline stepper ── */}
            <Card className="border-primary/10 bg-primary-soft/25">
              <CardContent className="flex flex-col gap-5 p-5 md:flex-row md:items-center md:gap-8">
                <div className="shrink-0">
                  <h2 className="text-base font-semibold text-foreground">GRASS Investigation Pipeline</h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {progressPct}% · {pipelineLabel}
                  </p>
                </div>
                <ol className="flex flex-1 items-start">
                  {STAGES.map((s, i) => {
                    const st = stageStatus[s.id];
                    return (
                      <li key={s.id} className="relative flex flex-1 justify-center">
                        {i < STAGES.length - 1 && (
                          <span
                            aria-hidden
                            className={cn(
                              "absolute left-[calc(50%+22px)] right-[calc(-50%+22px)] top-4 h-0.5 rounded-full",
                              st === "completed" ? "bg-emerald-400" : "bg-slate-300/80",
                            )}
                          />
                        )}
                        <button
                          type="button"
                          onClick={() => openAndScrollToStage(s.id)}
                          aria-label={`Stage ${i + 1}: ${s.label} — ${STAGE_STATUS_META[st].label}`}
                          className="group flex cursor-pointer flex-col items-center gap-2 rounded-lg px-1 text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <StepDot index={i + 1} status={st} />
                          <span className="hidden max-w-[9rem] text-xs font-medium leading-snug text-foreground/80 transition-colors duration-200 group-hover:text-primary sm:block">
                            {s.label}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ol>
              </CardContent>
            </Card>

            {/* ── Stage accordions ── */}
            <Card className="border-black/[0.06]">
              <CardContent className="space-y-3 p-3 sm:p-4">
                {/* Stage 1: Intake */}
                <StageAccordion
                  ref={stageRefs.intake}
                  index={1}
                  stage={STAGES[0]}
                  status={stageStatus.intake}
                  open={openStages.has("intake")}
                  onToggle={() => toggleStage("intake")}
                  summary={stageSummary.intake}
                >
                  <div className="space-y-4">
                    <div className="flex flex-col gap-3 rounded-xl border border-dashed border-border bg-secondary/30 p-4 sm:flex-row sm:items-center">
                      <input
                        ref={evidenceFileInputRef}
                        type="file"
                        className="sr-only"
                        accept="image/*,audio/*,video/*,.pdf,.txt"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) addEv.mutate({ caseId, file: f });
                          e.target.value = "";
                        }}
                      />
                      <div className="flex-1 space-y-1">
                        <Label className="text-xs">Add evidence (stored in MinIO / SHA-256 chain)</Label>
                        <p className="text-[11px] text-muted-foreground">
                          Upload a forensic copy (EXIF preserved). OCR uses a stripped copy only.
                        </p>
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        disabled={addEv.isPending}
                        onClick={() => evidenceFileInputRef.current?.click()}
                      >
                        {addEv.isPending ? <Loader2 className="animate-spin" /> : <Paperclip />}
                        Choose file…
                      </Button>
                    </div>

                    {inv.evidenceItems.length === 0 ? (
                      <p className="rounded-xl border border-dashed border-border bg-secondary/20 p-4 text-sm text-muted-foreground">
                        No evidence uploaded. The pipeline will still run against the case description, but
                        attaching screenshots / OCR dramatically improves extraction quality.
                      </p>
                    ) : (
                      <div className="space-y-3">
                        {inv.evidenceItems.map((ev) => {
                          const h = inv.hashManifest?.find((x) => x.evidenceId === ev.id);
                          return (
                            <EvidenceRow
                              key={ev.id}
                              ev={ev}
                              hash={h}
                              caseId={caseId}
                              patchEv={patchEv}
                              delEv={delEv}
                            />
                          );
                        })}
                      </div>
                    )}

                    {inv.hashManifest && inv.hashManifest.length > 0 && (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs text-emerald-900">
                        <p className="font-semibold">Hash manifest sealed</p>
                        <p className="mt-0.5">
                          {inv.hashManifest.length} file{inv.hashManifest.length === 1 ? "" : "s"} locked; any
                          post-intake modification will invalidate this chain of custody.
                        </p>
                      </div>
                    )}
                  </div>
                </StageAccordion>

                {/* Stage 2: Parsing */}
                <StageAccordion
                  ref={stageRefs.parse}
                  index={2}
                  stage={STAGES[1]}
                  status={stageStatus.parse}
                  open={openStages.has("parse")}
                  onToggle={() => toggleStage("parse")}
                  summary={stageSummary.parse}
                >
                  {entities.length === 0 && invalidCount === 0 && !inv.geminiSummary && stageStatus.parse === "idle" ? (
                    <EmptyStage label="Will appear after Stage 1 completes." />
                  ) : (
                    <div className="space-y-4">
                      <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-[1.3fr_1.7fr_0.75fr_0.85fr]">
                        <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4">
                          <p className="flex flex-wrap items-center gap-x-2 text-sm font-semibold text-foreground">
                            <Sparkles className="size-4 text-primary" aria-hidden />
                            Incident Summary
                            <span className="text-xs font-normal text-muted-foreground">
                              ({inv.parserUsed === "gemini" ? "AI parser" : "Regex fallback"})
                            </span>
                          </p>
                          <p className="mt-2 line-clamp-4 text-sm leading-relaxed text-foreground/90">
                            {inv.geminiSummary || "No AI summary for this run."}
                          </p>
                          {entities.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setShowEntityList((v) => !v)}
                              aria-expanded={showEntityList}
                              className="mt-2 inline-flex cursor-pointer items-center gap-1 rounded text-xs font-semibold text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                              {showEntityList ? "Hide details" : "View details"}
                              <ArrowRight
                                className={cn("size-3.5 transition-transform duration-200", showEntityList && "rotate-90")}
                                aria-hidden
                              />
                            </button>
                          )}
                        </div>

                        <div className="rounded-xl border border-border bg-card p-4">
                          <p className="text-sm font-semibold text-foreground">Entity Counts</p>
                          <ul className="mt-3 grid grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))] gap-x-3 gap-y-3">
                            {entityCounts.map(({ type, count }) => {
                              const M = ENTITY_META[type];
                              return (
                                <li key={type} className="min-w-0">
                                  <p className="flex items-center gap-1.5 text-base font-semibold text-primary">
                                    <M.icon className="size-4" aria-hidden />
                                    {count}
                                  </p>
                                  <p className="mt-0.5 break-words text-xs text-muted-foreground">{M.plural}</p>
                                </li>
                              );
                            })}
                          </ul>
                        </div>

                        <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-4">
                          <p className="text-sm font-semibold text-emerald-700">Valid Entities</p>
                          <p className="mt-3 flex items-center gap-2 text-2xl font-bold text-foreground">
                            <CheckCircle2 className="size-6 text-emerald-600" aria-hidden />
                            {entities.length}
                          </p>
                        </div>

                        <div className="rounded-xl border border-border bg-card p-4">
                          <p className="text-sm font-semibold text-foreground">Invalid Entities</p>
                          <p className="mt-2 flex items-center gap-2 text-2xl font-bold text-foreground">
                            <AlertTriangle
                              className={cn("size-6", invalidCount ? "text-red-500" : "text-muted-foreground/50")}
                              aria-hidden
                            />
                            {invalidCount}
                          </p>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="mt-2 h-7 px-2.5 text-xs"
                            disabled={invalidCount === 0}
                            onClick={() => setShowInvalidList((v) => !v)}
                            aria-expanded={showInvalidList}
                          >
                            {showInvalidList ? "Hide invalid" : `Review Invalid (${invalidCount})`}
                          </Button>
                        </div>
                      </div>

                      {showEntityList && entities.length > 0 && (
                        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                          {entities.map((e) => (
                            <EntityCard key={e.id} entity={e} />
                          ))}
                        </div>
                      )}

                      {showInvalidList && invalidCount > 0 && (
                        <div className="space-y-2 rounded-xl border border-amber-200 bg-amber-50 p-4">
                          <p className="text-xs text-amber-800">
                            These values were extracted but failed format validation. They are stored and must be
                            reviewed by an analyst before they can be used.
                          </p>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {inv.invalidEntities.map((e) => (
                              <EntityCard key={e.id} entity={e} flaggedInvalid />
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </StageAccordion>

                {/* Stage 3: OSINT enrichment + analyst tools */}
                <StageAccordion
                  ref={stageRefs.osint}
                  index={3}
                  stage={STAGES[2]}
                  status={stageStatus.osint}
                  open={openStages.has("osint")}
                  onToggle={() => toggleStage("osint")}
                  summary={stageSummary.osint}
                >
                  <div className="space-y-5">
                    {enrichmentCount === 0 && stageStatus.osint === "idle" ? (
                      <EmptyStage label="Will appear after Stage 2 completes." />
                    ) : enrichmentCount === 0 ? (
                      <p className="text-sm text-muted-foreground">Nothing to enrich.</p>
                    ) : (
                      <div className="overflow-x-auto rounded-xl border border-border">
                        <table className="w-full min-w-[640px] text-sm">
                          <thead className="bg-secondary/50 text-left text-xs text-muted-foreground">
                            <tr>
                              <th className="px-3 py-2 font-medium">Entity</th>
                              <th className="px-3 py-2 font-medium">Value</th>
                              <th className="px-3 py-2 font-medium">Source</th>
                              <th className="px-3 py-2 font-medium">Confidence</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(inv.enrichments ?? []).map((r, i) => {
                              const described = describeEnrichment(r.source, r.details);
                              const c = r.confidence ?? "UNVERIFIED";
                              const meta = CONFIDENCE_META[c];
                              return (
                                <tr key={`${r.entityId}-${i}`} className="border-t border-border/70">
                                  <td className="px-3 py-2 text-xs">{described.label}</td>
                                  <td className="px-3 py-2 font-mono text-xs break-all">{described.summary}</td>
                                  <td className="px-3 py-2 text-xs text-muted-foreground">{r.source}</td>
                                  <td className="px-3 py-2">
                                    <span
                                      className={cn(
                                        "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-bold",
                                        meta.cls,
                                      )}
                                    >
                                      <span className={cn("size-1.5 rounded-full", meta.dot)} />
                                      {c}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Analyst-driven ad-hoc lookups */}
                    <div className="space-y-4 rounded-xl border border-border bg-secondary/20 p-4">
                      <div>
                        <p className="flex items-center gap-2 text-sm font-semibold text-foreground">
                          <Wrench className="size-4" aria-hidden />
                          Analyst-added OSINT tools
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          Run ad-hoc lookups against WhoisXML & VirusTotal (live, using configured API keys). Results
                          are saved on this case and optionally appended to the report.
                        </p>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-[220px_1fr_auto]">
                        <div className="space-y-1">
                          <Label htmlFor="osint-tool-kind" className="text-xs">
                            Tool
                          </Label>
                          <select
                            id="osint-tool-kind"
                            className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
                            value={toolKind}
                            onChange={(e) => setToolKind(e.target.value as OsintToolKind)}
                          >
                            {TOOL_OPTIONS.map((t) => (
                              <option key={t.kind} value={t.kind}>
                                {t.label}
                              </option>
                            ))}
                          </select>
                        </div>
                        <div className="space-y-1">
                          <Label htmlFor="osint-tool-query" className="text-xs">
                            Query
                          </Label>
                          <Input
                            id="osint-tool-query"
                            value={toolQuery}
                            onChange={(e) => setToolQuery(e.target.value)}
                            placeholder={TOOL_OPTIONS.find((t) => t.kind === toolKind)?.placeholder}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && toolQuery.trim()) {
                                e.preventDefault();
                                onAddTool();
                              }
                            }}
                          />
                        </div>
                        <div className="flex items-end">
                          <Button
                            type="button"
                            onClick={onAddTool}
                            disabled={runTool.isPending || !toolQuery.trim()}
                            className="gap-1.5"
                          >
                            {runTool.isPending ? <Loader2 className="animate-spin" /> : <Plus />}
                            Run & attach
                          </Button>
                        </div>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-muted-foreground">
                        <input type="checkbox" checked={toolAttach} onChange={(e) => setToolAttach(e.target.checked)} />
                        Append result as evidence block in the report
                      </label>
                      {runTool.isError && (
                        <p className="text-xs text-red-600">
                          {runTool.error instanceof Error ? runTool.error.message : "Tool failed"}
                        </p>
                      )}
                      {lastToolNote && (
                        <p className={cn("text-xs", lastToolNote.startsWith("Demo") ? "text-amber-700" : "text-emerald-700")}>
                          {lastToolNote}
                        </p>
                      )}
                      {(inv.customTools?.length ?? 0) > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold text-muted-foreground">
                            Previously run ({inv.customTools.length})
                          </p>
                          {inv.customTools.map((t) => (
                            <ToolResultRow
                              key={t.id}
                              tool={t}
                              onDelete={() => delTool.mutate({ caseId, toolId: t.id })}
                              deleting={delTool.isPending}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </StageAccordion>

                {/* Stage 4: Correlation */}
                <StageAccordion
                  ref={stageRefs.correlation}
                  index={4}
                  stage={STAGES[3]}
                  status={stageStatus.correlation}
                  open={openStages.has("correlation")}
                  onToggle={() => toggleStage("correlation")}
                  summary={stageSummary.correlation}
                >
                  {clusterCount === 0 && !inv.modusOperandi && stageStatus.correlation === "idle" ? (
                    <EmptyStage label="Will appear after Stage 3 completes." />
                  ) : (
                    <div className="space-y-4">
                      {inv.modusOperandi && (
                        <div className="flex items-center justify-between rounded-xl border border-border bg-secondary/30 p-3">
                          <div>
                            <p className="text-xs text-muted-foreground">Modus operandi (AI suggestion)</p>
                            <p className="mt-0.5 font-mono text-sm font-semibold">{inv.modusOperandi.code}</p>
                          </div>
                          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-bold text-primary">
                            {Math.round((inv.modusOperandi.confidence ?? 0) * 100)}%
                          </span>
                        </div>
                      )}
                      {clusterCount === 0 ? (
                        <p className="text-sm text-muted-foreground">No cluster alerts generated.</p>
                      ) : (
                        <ul className="space-y-2">
                          {inv.clusters.map((c) => (
                            <ClusterRow key={c.id} cluster={c} />
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </StageAccordion>

                {/* Stage 5: Report + HITL */}
                <StageAccordion
                  ref={stageRefs.report}
                  index={5}
                  stage={STAGES[4]}
                  status={stageStatus.report}
                  open={openStages.has("report")}
                  onToggle={() => toggleStage("report")}
                  summary={stageSummary.report}
                >
                  {!hasReport && stageStatus.report === "idle" ? (
                    <EmptyStage label="Will appear after Stage 4 completes." />
                  ) : (
                    <div className="space-y-5">
                      <div className="rounded-xl border border-blue-200 bg-blue-50/60 p-3 text-xs text-blue-900">
                        <p className="flex items-center gap-2 font-semibold">
                          <Shield className="size-3.5" aria-hidden />
                          HITL mandatory — report cannot be dispatched to law enforcement without analyst approval.
                        </p>
                      </div>

                      {hasReport && (
                        <div className="rounded-xl border border-border bg-card">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 px-4 py-2">
                            <div className="flex items-center gap-2">
                              <FileText className="size-4 text-muted-foreground" aria-hidden />
                              <span className="text-sm font-semibold">GRASSReport v1.0</span>
                              {inv.lastRunAt && (
                                <span className="text-[11px] text-muted-foreground">
                                  generated {formatDateTime(inv.lastRunAt)}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1">
                              <div className="flex rounded-md border border-border bg-secondary/30 p-0.5 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => setReportView("preview")}
                                  aria-pressed={reportView === "preview"}
                                  className={cn(
                                    "cursor-pointer rounded px-2 py-1",
                                    reportView === "preview" ? "bg-card shadow-sm" : "text-muted-foreground",
                                  )}
                                >
                                  Preview
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setReportView("source")}
                                  aria-pressed={reportView === "source"}
                                  className={cn(
                                    "cursor-pointer rounded px-2 py-1",
                                    reportView === "source" ? "bg-card shadow-sm" : "text-muted-foreground",
                                  )}
                                >
                                  Source
                                </button>
                              </div>
                              <Button type="button" size="sm" variant="outline" onClick={handlePrint} className="gap-1">
                                <Printer />
                                Print
                              </Button>
                              {canFinalize && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="gap-1"
                                    onClick={() => void runReportDownload("docx")}
                                  >
                                    <Download />
                                    Investigation DOCX
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="gap-1"
                                    onClick={() => void runReportDownload("pdf")}
                                  >
                                    <Download />
                                    Investigation PDF
                                  </Button>
                                </>
                              )}
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="gap-1"
                                onClick={() => void runReportDownload("docx/redacted")}
                              >
                                <Download />
                                Redacted DOCX
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="secondary"
                                className="gap-1"
                                onClick={() => void runReportDownload("pdf/redacted")}
                              >
                                <Download />
                                Redacted PDF
                              </Button>
                            </div>
                          </div>
                          {reportExportErr && <p className="px-4 pb-2 text-xs text-red-600">{reportExportErr}</p>}
                          {reportView === "preview" ? (
                            <div
                              className="max-h-[640px] overflow-auto p-5"
                              // eslint-disable-next-line react/no-danger
                              dangerouslySetInnerHTML={{ __html: renderMarkdown(inv.reportMarkdown || draftText) }}
                            />
                          ) : (
                            <div className="p-3">
                              <Textarea
                                aria-label="Report draft source"
                                className="min-h-[360px] font-mono text-xs"
                                value={draftText}
                                onChange={(e) => setDraftText(e.target.value)}
                              />
                              <div className="mt-2 flex justify-end">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    patchDraft.mutate({ caseId, draftReport: draftText, phase: "draft_report" })
                                  }
                                  disabled={patchDraft.isPending}
                                >
                                  Save edits to draft
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <Label htmlFor="osint-final-report">Final report</Label>
                          <div className="flex gap-2">
                            {canFinalize && (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={finalize.isPending || !hasReport}
                                onClick={() => {
                                  finalize.mutate(
                                    { caseId, finalReport: draftText || inv.reportMarkdown },
                                    {
                                      onSuccess: (res) => {
                                        setFinalText(res.investigation.finalReport);
                                      },
                                    },
                                  );
                                }}
                              >
                                {finalize.isPending ? <Loader2 className="animate-spin" /> : null}
                                Copy draft → final
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              onClick={() => patchDraft.mutate({ caseId, finalReport: finalText, phase: "final_review" })}
                              disabled={patchDraft.isPending}
                            >
                              Save final
                            </Button>
                          </div>
                        </div>
                        <Textarea
                          id="osint-final-report"
                          className="min-h-[160px] font-mono text-xs"
                          placeholder="Final report (after analyst review)."
                          value={finalText}
                          onChange={(e) => setFinalText(e.target.value)}
                        />
                      </div>

                      <DispatchPanel
                        caseId={caseId}
                        canDispatch={Boolean(inv.lastRunStatus === "completed" || hasReport)}
                        emptyHint={
                          !hasReport
                            ? "Run the investigation pipeline first — then the dispatch panel auto-routes recipients."
                            : undefined
                        }
                      />

                      <AssistPanel caseId={caseId} inlineLinks={collectAssistLinks(inv.enrichments ?? [])} />

                      <div className="space-y-3 rounded-xl border border-border bg-secondary/20 p-4">
                        <p className="text-sm font-semibold">Law-enforcement handoff (legacy)</p>
                        {inv.submittedToLeAt && (
                          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                            Submitted {formatDateTime(inv.submittedToLeAt)} to <strong>{inv.leAgency}</strong>
                            {inv.leReferenceNumber ? ` · Ref: ${inv.leReferenceNumber}` : ""}
                          </div>
                        )}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="le-agency" className="text-xs">
                              Agency
                            </Label>
                            <select
                              id="le-agency"
                              className="flex h-9 w-full rounded-lg border border-input bg-card px-3 text-sm"
                              value={leAgency}
                              onChange={(e) => setLeAgency(e.target.value)}
                            >
                              {LE_OPTIONS.map((o) => (
                                <option key={o} value={o}>
                                  {o}
                                </option>
                              ))}
                            </select>
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="le-badge" className="text-xs">
                              Analyst badge ID (HITL)
                            </Label>
                            <Input
                              id="le-badge"
                              value={analystId}
                              onChange={(e) => setAnalystId(e.target.value)}
                              placeholder="e.g. CYB-A-104"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="le-district" className="text-xs">
                              District
                            </Label>
                            <Input
                              id="le-district"
                              value={leDistrict}
                              onChange={(e) => setLeDistrict(e.target.value)}
                              placeholder="e.g. Bengaluru Urban"
                            />
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="le-ref" className="text-xs">
                              Reference
                            </Label>
                            <Input
                              id="le-ref"
                              value={leRef}
                              onChange={(e) => setLeRef(e.target.value)}
                              placeholder="FIR / portal ref"
                            />
                          </div>
                        </div>
                        <Button
                          type="button"
                          disabled={submitLe.isPending || !finalText.trim() || !analystId.trim()}
                          onClick={() =>
                            submitLe.mutate({
                              caseId,
                              leAgency,
                              leDistrict: leDistrict || undefined,
                              leReferenceNumber: leRef || undefined,
                              advanceCaseStatus: true,
                            })
                          }
                        >
                          {submitLe.isPending ? <Loader2 className="animate-spin" /> : null}
                          Approve & submit to LE
                        </Button>
                        {!analystId.trim() && (
                          <p className="text-[11px] text-amber-700">
                            Analyst badge ID is required (HITL certification block).
                          </p>
                        )}
                      </div>
                    </div>
                  )}
                </StageAccordion>
              </CardContent>
            </Card>

            {/* ── Graph Correlation ── */}
            <Card className="border-black/[0.06]">
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 pb-3">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Share2 className="size-5 text-primary" aria-hidden />
                  Graph Correlation
                </CardTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setShowGraph((v) => !v)}
                    aria-pressed={showGraph}
                    className="gap-1.5"
                  >
                    {showGraph ? <EyeOff /> : <Eye />}
                    {showGraph ? "Hide Graph" : "Show Graph"}
                  </Button>
                  <Button size="sm" variant="outline" asChild className="gap-1.5">
                    <a href={osintApi.getMaltegoExportUrl(caseId)} download>
                      <Download />
                      Maltego Export
                    </a>
                  </Button>
                  {showGraph && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="w-8 px-0"
                      onClick={() => setGraphExpanded((v) => !v)}
                      aria-label={graphExpanded ? "Shrink graph" : "Enlarge graph"}
                      title={graphExpanded ? "Shrink graph" : "Enlarge graph"}
                    >
                      {graphExpanded ? <Minimize2 /> : <Maximize2 />}
                    </Button>
                  )}
                </div>
              </CardHeader>

              {showGraph && (
                <CardContent className="space-y-4 pt-0">
                  {clusterCount > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {inv.clusters.map((cluster) => {
                        const badge = CLUSTER_BADGE[cluster.kind as ClusterAlertType] ?? {
                          label: cluster.kind,
                          cls: "bg-secondary text-foreground ring-border",
                          icon: CircleDot,
                        };
                        const n = cluster.linkedCaseNumbers?.length ?? 0;
                        return (
                          <button
                            key={cluster.id}
                            type="button"
                            title={n > 0 ? `${cluster.summary} · ${n} linked case${n === 1 ? "" : "s"}` : cluster.summary}
                            onClick={() => {
                              const found = graphData?.nodes.find((nd) => cluster.summary?.includes(nd.id));
                              if (found) setSelectedGraphNode(found);
                            }}
                            className={cn(
                              "inline-flex cursor-pointer items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ring-1 ring-inset transition-opacity duration-200 hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              badge.cls,
                            )}
                          >
                            <badge.icon className="size-3.5" aria-hidden />
                            {badge.label}
                            {n > 0 && ` (${n})`}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {graphQuery.isLoading && (
                    <div className="flex h-48 items-center justify-center">
                      <Loader2 className="size-6 animate-spin text-primary" />
                      <span className="ml-2 text-sm text-muted-foreground">Loading graph…</span>
                    </div>
                  )}

                  {graphQuery.isError && <p className="p-4 text-sm text-destructive">Failed to load graph data.</p>}

                  {graphData && (
                    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_240px]">
                      <div className="min-w-0 space-y-2">
                        <div
                          ref={setGraphBoxEl}
                          className="overflow-hidden rounded-xl border border-border bg-slate-50/70"
                          style={{ height: graphHeight }}
                        >
                          {graphData.fallback && (
                            <p className="border-b border-amber-200 bg-amber-50 px-3 py-1 text-[11px] text-amber-700">
                              Graph analysis in fallback mode — Neo4j not connected. Showing MongoDB entity data.
                            </p>
                          )}
                          {forceGraphData.nodes.length === 0 ? (
                            <div className="flex h-full items-center justify-center px-6 text-center text-sm text-muted-foreground">
                              No graph data yet — run the investigation first.
                            </div>
                          ) : (
                            graphWidth > 0 && (
                              <ForceGraph2D
                                ref={setGraphInstance as never}
                                graphData={forceGraphData}
                                nodeId="id"
                                nodeLabel={() => ""}
                                nodeCanvasObjectMode={() => "replace"}
                                nodeCanvasObject={paintGraphNode}
                                nodePointerAreaPaint={paintGraphPointer}
                                linkLabel="relationship"
                                linkColor={() => "rgba(100,116,139,0.35)"}
                                linkWidth={1}
                                cooldownTicks={120}
                                onEngineStop={onGraphEngineStop}
                                onNodeClick={(node: unknown) => setSelectedGraphNode(node as GraphNode)}
                                onNodeHover={(node: unknown) => setHoveredGraphNodeId((node as GraphNode | null)?.id ?? null)}
                                onBackgroundClick={() => setSelectedGraphNode(null)}
                                backgroundColor="transparent"
                                width={graphWidth}
                                height={graphHeight - (graphData.fallback ? 26 : 2)}
                              />
                            )
                          )}
                        </div>
                        {forceGraphData.nodes.length > 0 && (
                          <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
                            {Object.entries(graphTypeCounts).map(([type, n]) => (
                              <li key={type} className="inline-flex items-center gap-1.5">
                                <span
                                  className="size-2.5 rounded-full"
                                  style={{ backgroundColor: NODE_COLORS[type] ?? DEFAULT_NODE_COLOR }}
                                  aria-hidden
                                />
                                {NODE_TYPE_LABEL[type] ?? type} ({n})
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                      <SelectedNodePanel
                        node={selectedGraphNode}
                        graph={graphData}
                        caseId={caseId}
                        onClear={() => setSelectedGraphNode(null)}
                      />
                    </div>
                  )}
                </CardContent>
              )}
            </Card>
          </div>

          {/* ── Sidebar: live activity + legend ── */}
          <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
            <Card className="overflow-hidden border-black/[0.06]">
              <div className="flex items-center justify-between gap-2 bg-primary px-4 py-3 text-primary-foreground">
                <h2 className="text-sm font-semibold">Live Activity</h2>
                <div className="flex items-center gap-2">
                  <LivePill status={pipelineStatus} failed={lastRunFailed} />
                  <button
                    type="button"
                    onClick={() => setLiveExpanded((v) => !v)}
                    aria-label={liveExpanded ? "Collapse activity feed" : "Expand activity feed"}
                    title={liveExpanded ? "Collapse" : "Expand"}
                    className="cursor-pointer rounded-md p-1 text-primary-foreground/80 transition-colors duration-200 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                  >
                    {liveExpanded ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
                  </button>
                </div>
              </div>
              <CardContent className="p-4">
                {activity.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No pipeline activity yet. Click <strong>Start Investigation</strong> to begin.
                  </p>
                ) : (
                  <>
                    {logs.length === 0 && (
                      <p className="mb-3 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                        Last run summary
                      </p>
                    )}
                    <ol
                      className={cn(
                        "overflow-y-auto pr-1",
                        liveExpanded ? "max-h-[760px]" : "max-h-[420px]",
                      )}
                      aria-live="polite"
                    >
                      {activity.map((a, i) => (
                        <ActivityItem
                          key={a.id}
                          entry={a}
                          now={now}
                          last={i === activity.length - 1}
                          canOpenScreenshot={Boolean(a.callId && screenshotPathByCallId.get(a.callId))}
                          onOpenScreenshot={() => a.callId && void openFullScreenshot(a.callId)}
                        />
                      ))}
                    </ol>
                  </>
                )}
              </CardContent>
            </Card>

            <Card className="border-black/[0.06]">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Confidence Legend</CardTitle>
              </CardHeader>
              <CardContent className="space-y-2.5">
                {(["VERIFIED", "HIGH", "MEDIUM", "LOW", "UNVERIFIED"] as OsintConfidence[]).map((c) => (
                  <div key={c} className="flex items-center gap-2.5 text-xs font-medium text-foreground">
                    <span className={cn("size-2.5 rounded-full", CONFIDENCE_META[c].dot)} aria-hidden />
                    {c.charAt(0) + c.slice(1).toLowerCase()}
                  </div>
                ))}
              </CardContent>
            </Card>
          </aside>
        </div>
      </div>
    </>
  );
}

// ── Graph constants ──
type D3ForceLike = { strength?: (v: number) => unknown; distance?: (v: number) => unknown };
type GraphInstance = {
  zoomToFit?: (ms?: number, padding?: number) => void;
  d3Force?: (name: string) => D3ForceLike | undefined;
  d3ReheatSimulation?: () => void;
};
const DEFAULT_NODE_COLOR = "#94a3b8";
const NODE_COLORS: Record<string, string> = {
  Case: "#e11d48",
  PhoneNumber: "#2563eb",
  UpiID: "#0891b2",
  IPAddress: "#7c3aed",
  Domain: "#d97706",
  Email: "#ea580c",
  CryptoWallet: "#b91c1c",
  TelegramID: "#4f46e5",
  Username: "#64748b",
};
const NODE_TYPE_LABEL: Record<string, string> = {
  Case: "Case",
  PhoneNumber: "Phone",
  UpiID: "UPI handle",
  IPAddress: "IP address",
  Domain: "Domain / URL",
  Email: "Email",
  CryptoWallet: "Crypto wallet",
  TelegramID: "Telegram",
  Username: "Username",
};
const NODE_ICON: Record<string, typeof PhoneIcon> = {
  Case: Briefcase,
  PhoneNumber: PhoneIcon,
  UpiID: IndianRupee,
  IPAddress: Network,
  Domain: Globe,
  Email: Mail,
  CryptoWallet: Wallet,
  TelegramID: MessageSquare,
  Username: UserRound,
};

const CLUSTER_BADGE: Record<ClusterAlertType, { label: string; cls: string; icon: typeof PhoneIcon }> = {
  SHARED_UPI_CLUSTER: { label: "UPI Cluster", cls: "bg-blue-50 text-blue-700 ring-blue-200", icon: IndianRupee },
  TEMPORAL_BURST: { label: "Temporal Burst", cls: "bg-amber-50 text-amber-800 ring-amber-200", icon: Zap },
  DOMAIN_PHISHING_CAMPAIGN: { label: "Phishing Campaign", cls: "bg-orange-50 text-orange-700 ring-orange-200", icon: Fish },
  PHONE_MULE_CHAIN: { label: "Phone Mule Chain", cls: "bg-red-50 text-red-700 ring-red-200", icon: PhoneIcon },
};

const STAGE_STATUS_META: Record<StageStatus, { label: string; cls: string }> = {
  idle: { label: "Pending", cls: "bg-slate-100 text-slate-600" },
  queued: { label: "Queued", cls: "bg-amber-50 text-amber-700" },
  running: { label: "In Progress", cls: "bg-blue-50 text-blue-700" },
  completed: { label: "Complete", cls: "bg-emerald-50 text-emerald-700" },
  failed: { label: "Failed", cls: "bg-red-50 text-red-700" },
};

// ── Time helpers ──
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);
  return now;
}

function formatDateTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function timeAgo(iso: string | undefined, now: number): string {
  if (!iso) return "—";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "—";
  const sec = Math.max(0, Math.round((now - t) / 1000));
  if (sec < 45) return "just now";
  const min = Math.round(sec / 60);
  if (min < 60) return `${min} min${min === 1 ? "" : "s"} ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr} hr${hr === 1 ? "" : "s"} ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day} day${day === 1 ? "" : "s"} ago`;
  return formatDateTime(iso);
}

function countEntities(entities: OsintEntity[]): Array<{ type: OsintEntityType; count: number }> {
  const counts = new Map<OsintEntityType, number>();
  for (const e of entities) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  const extra = [...counts.keys()].filter((t) => !CORE_ENTITY_TYPES.includes(t) && ENTITY_META[t]);
  return [...CORE_ENTITY_TYPES, ...extra].map((type) => ({ type, count: counts.get(type) ?? 0 }));
}

// ── Live activity ──
type ActivityLevel = PipelineLog["level"] | "running";
type ActivityEntry = {
  id: string;
  level: ActivityLevel;
  title: string;
  detail?: string;
  ts?: string;
  thumbnailB64?: string;
  toolName?: string;
  callId?: string;
};

/** Without a live stream (page reload, queued run) the feed shows what the last run produced. */
function summarizeLastRun(inv: OsintInvestigationT): ActivityEntry[] {
  if (!inv.lastRunAt) return [];
  const ts = inv.lastRunAt;
  const out: ActivityEntry[] = [];
  if (inv.lastRunStatus === "failed") {
    out.push({ id: "run-failed", level: "error", title: "Last run failed", ts });
  }
  if (inv.reportMarkdown?.trim()) {
    out.push({ id: "report", level: "success", title: "Report generated", detail: "GRASSReport v1.0", ts });
  }
  const clusters = inv.clusters?.length ?? 0;
  out.push({
    id: "correlation",
    level: clusters ? "warn" : "success",
    title: clusters ? `Graph analysis: ${clusters} cluster alert${clusters === 1 ? "" : "s"}` : "Graph analysis complete",
    detail: inv.modusOperandi ? `Modus operandi: ${inv.modusOperandi.code}` : undefined,
    ts,
  });
  const enr = inv.enrichments?.length ?? 0;
  out.push({ id: "osint", level: "success", title: `OSINT enrichment: ${enr} lookup${enr === 1 ? "" : "s"}`, ts });
  const ents = inv.entities?.length ?? 0;
  const bad = inv.invalidEntities?.length ?? 0;
  out.push({
    id: "parse",
    level: "info",
    title: `Parsing completed: ${ents} entit${ents === 1 ? "y" : "ies"} found`,
    detail: bad ? `${bad} need analyst review` : undefined,
    ts,
  });
  if (inv.hashManifest?.length) {
    out.push({
      id: "intake",
      level: "success",
      title: "Hash manifest sealed",
      detail: `${inv.hashManifest.length} file${inv.hashManifest.length === 1 ? "" : "s"} locked`,
      ts,
    });
  }
  return out;
}

const ACTIVITY_ICON: Record<ActivityLevel, { icon: typeof Info; cls: string }> = {
  success: { icon: CheckCircle2, cls: "text-emerald-600" },
  info: { icon: Info, cls: "text-blue-600" },
  warn: { icon: AlertTriangle, cls: "text-amber-600" },
  error: { icon: AlertCircle, cls: "text-red-600" },
  running: { icon: Loader2, cls: "animate-spin text-blue-600" },
};

function ActivityItem({
  entry,
  now,
  last,
  canOpenScreenshot,
  onOpenScreenshot,
}: {
  entry: ActivityEntry;
  now: number;
  last: boolean;
  canOpenScreenshot: boolean;
  onOpenScreenshot: () => void;
}) {
  const meta = ACTIVITY_ICON[entry.level];
  return (
    <li className="relative flex gap-3 pb-4 last:pb-0">
      {!last && <span aria-hidden className="absolute bottom-0 left-[9px] top-6 w-px bg-slate-200" />}
      <span className="relative z-10 mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-card">
        <meta.icon className={cn("size-[18px]", meta.cls)} aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <p className="line-clamp-3 text-[13px] font-medium leading-snug text-foreground" title={entry.title}>
          {entry.title}
        </p>
        {entry.detail && <p className="mt-0.5 text-xs text-muted-foreground">{entry.detail}</p>}
        {entry.ts && (
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            <time dateTime={entry.ts} title={formatDateTime(entry.ts)}>
              {timeAgo(entry.ts, now)}
            </time>
          </p>
        )}
        {entry.thumbnailB64 && (
          <div className="mt-2 overflow-hidden rounded-md border border-border">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={`data:image/jpeg;base64,${entry.thumbnailB64}`}
              alt={`${entry.toolName || "Tool"} screenshot thumbnail`}
              className="h-auto w-full"
            />
          </div>
        )}
        {canOpenScreenshot && (
          <button
            type="button"
            onClick={onOpenScreenshot}
            className="mt-1.5 inline-flex cursor-pointer items-center gap-1 rounded text-xs font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open full screenshot
            <ExternalLink className="size-3" aria-hidden />
          </button>
        )}
      </div>
    </li>
  );
}

function LivePill({ status, failed }: { status: StageStatus; failed: boolean }) {
  const live = status === "running" || status === "queued";
  const label = live ? (status === "queued" ? "Queued" : "Live") : failed ? "Failed" : status === "completed" ? "Done" : "Idle";
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white">
      <span
        aria-hidden
        className={cn(
          "size-1.5 rounded-full",
          live ? "animate-pulse bg-emerald-400 motion-reduce:animate-none" : failed ? "bg-red-400" : "bg-white/60",
        )}
      />
      {label}
    </span>
  );
}

// ── Layout pieces ──
function StatCard({
  icon: Icon,
  label,
  value,
  sub,
  children,
}: {
  icon: typeof Database;
  label: string;
  value: React.ReactNode;
  sub?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className="border-black/[0.06]">
      <CardContent className="flex items-start gap-4 p-5">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-xl bg-primary-soft/50 text-primary">
          <Icon className="size-6" aria-hidden />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">{label}</p>
          <p className="mt-0.5 truncate text-2xl font-bold tracking-tight text-foreground">{value}</p>
          {sub && <p className="mt-0.5 truncate text-xs text-muted-foreground">{sub}</p>}
          {children}
        </div>
      </CardContent>
    </Card>
  );
}

function StepDot({ index, status, small }: { index: number; status: StageStatus; small?: boolean }) {
  return (
    <span
      className={cn(
        "relative z-10 flex shrink-0 items-center justify-center rounded-full font-semibold transition-colors duration-200",
        small ? "size-6 text-[11px]" : "size-8 text-sm",
        status === "completed"
          ? "bg-emerald-500 text-white"
          : status === "running"
            ? "bg-primary text-primary-foreground"
            : status === "queued"
              ? "bg-amber-500 text-white"
              : status === "failed"
                ? "bg-red-500 text-white"
                : "bg-slate-300 text-white",
      )}
      aria-hidden
    >
      {status === "completed" ? (
        <Check className={small ? "size-3.5" : "size-4"} />
      ) : status === "running" ? (
        <Loader2 className={cn("animate-spin", small ? "size-3.5" : "size-4")} />
      ) : status === "failed" ? (
        <X className={small ? "size-3.5" : "size-4"} />
      ) : (
        index
      )}
    </span>
  );
}

const StageAccordion = ({
  ref,
  index,
  stage,
  status,
  open,
  onToggle,
  summary,
  children,
}: {
  ref: React.RefObject<HTMLDivElement | null>;
  index: number;
  stage: (typeof STAGES)[number];
  status: StageStatus;
  open: boolean;
  onToggle: () => void;
  summary?: string;
  children: React.ReactNode;
}) => {
  const meta = STAGE_STATUS_META[status];
  const panelId = `stage-panel-${stage.id}`;
  return (
    <div
      ref={ref}
      className={cn(
        "scroll-mt-24 rounded-xl border bg-card transition-shadow duration-200",
        status === "running"
          ? "border-blue-300 shadow-sm shadow-blue-100"
          : status === "failed"
            ? "border-red-200"
            : "border-border",
      )}
    >
      <h3>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          aria-controls={panelId}
          className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-4 py-3 text-left transition-colors duration-200 hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <StepDot index={index} status={status} small />
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="text-[15px] font-semibold text-foreground">
              Stage {index} · {stage.label}
            </span>
            <span className={cn("inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium", meta.cls)}>
              <span className="size-1.5 rounded-full bg-current" aria-hidden />
              {meta.label}
            </span>
          </span>
          {summary && <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{summary}</span>}
          <ChevronDown
            className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-200", open && "rotate-180")}
            aria-hidden
          />
        </button>
      </h3>
      {open && (
        <div id={panelId} className="border-t border-border px-4 pb-4 pt-3">
          <p className="mb-3 text-xs text-muted-foreground">{stage.blurb}</p>
          {children}
        </div>
      )}
    </div>
  );
};

function SelectedNodePanel({
  node,
  graph,
  caseId,
  onClear,
}: {
  node: GraphNode | null;
  graph: { nodes: GraphNode[]; links: GraphLink[] };
  caseId: string;
  onClear: () => void;
}) {
  if (!node) {
    return (
      <div className="self-start rounded-xl border border-border bg-card p-4">
        <p className="text-sm font-semibold text-foreground">Selected Node</p>
        <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
          Click a node in the graph to see its type, confidence, flags and linked cases.
        </p>
      </div>
    );
  }
  const endpoint = (v: unknown) => (typeof v === "object" && v !== null ? String((v as { id?: unknown }).id) : String(v));
  const neighbours = graph.links
    .filter((l) => endpoint(l.source) === node.id || endpoint(l.target) === node.id)
    .map((l) => (endpoint(l.source) === node.id ? endpoint(l.target) : endpoint(l.source)));
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const isCase = node.type === "Case";
  const linkedCases = neighbours.filter((id) => byId.get(id)?.type === "Case" && id !== caseId);
  const Icon = NODE_ICON[node.type] ?? CircleDot;
  const conf = CONFIDENCE_META[node.confidence as OsintConfidence];
  return (
    <div className="self-start rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between">
        <p className="text-sm font-semibold text-foreground">Selected Node</p>
        <button
          type="button"
          onClick={onClear}
          aria-label="Clear selection"
          className="cursor-pointer rounded p-1 text-muted-foreground transition-colors duration-200 hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <div className="mt-3 flex items-center gap-3">
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-full text-white"
          style={{ backgroundColor: NODE_COLORS[node.type] ?? DEFAULT_NODE_COLOR }}
          aria-hidden
        >
          <Icon className="size-4" />
        </span>
        <p className="min-w-0 break-all text-sm font-semibold text-foreground">{node.label}</p>
      </div>
      <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">
        <dt className="text-muted-foreground">Type</dt>
        <dd className="font-medium text-foreground">{NODE_TYPE_LABEL[node.type] ?? node.type}</dd>
        <dt className="text-muted-foreground">Confidence</dt>
        <dd>
          <span
            className={cn(
              "inline-flex rounded-full border px-2 py-0.5 text-[10px] font-bold",
              conf?.cls ?? "border-border text-foreground",
            )}
          >
            {node.confidence || "—"}
          </span>
        </dd>
        <dt className="text-muted-foreground">Flags</dt>
        <dd className="flex flex-wrap gap-1">
          {node.flags.length === 0 ? (
            <span className="text-foreground">None</span>
          ) : (
            node.flags.map((f) => (
              <Badge key={f} variant="destructive" className="text-[10px]">
                {f}
              </Badge>
            ))
          )}
        </dd>
        <dt className="text-muted-foreground">{isCase ? "Entities" : "Linked cases"}</dt>
        <dd className="font-medium text-foreground">{isCase ? neighbours.length : node.caseCount ?? linkedCases.length}</dd>
      </dl>
      {!isCase && linkedCases.length > 0 && (
        <ul className="mt-3 space-y-1 border-t border-border pt-3">
          {linkedCases.slice(0, 5).map((id) => (
            <li key={id}>
              <Link
                href={`/admin/osint/case/${encodeURIComponent(id)}`}
                className="font-mono text-[11px] text-primary underline-offset-2 hover:underline"
              >
                {id}
              </Link>
            </li>
          ))}
          {linkedCases.length > 5 && (
            <li className="text-[11px] text-muted-foreground">+{linkedCases.length - 5} more</li>
          )}
        </ul>
      )}
    </div>
  );
}

function collectAssistLinks(enrichments: OsintEnrichment[]): Array<{ label: string; url: string }> {
  const out: Array<{ label: string; url: string }> = [];
  const seen = new Set<string>();
  for (const en of enrichments) {
    const d = en.details ?? {};
    const links = (d.assist_links ?? d.links ?? (d.assist as { wayback_search?: string } | undefined)) as
      | Record<string, string>
      | undefined;
    if (links && typeof links === "object") {
      for (const [label, url] of Object.entries(links)) {
        if (typeof url !== "string" || !url.startsWith("http")) continue;
        if (seen.has(url)) continue;
        seen.add(url);
        out.push({ label, url });
      }
    }
    if (typeof d.archive_url === "string" && d.archive_url.startsWith("http") && !seen.has(d.archive_url)) {
      seen.add(d.archive_url);
      out.push({ label: "wayback_snapshot", url: d.archive_url });
    }
  }
  return out;
}

function EmptyStage({ label }: { label: string }) {
  return (
    <p className="rounded-xl border border-dashed border-border bg-secondary/20 p-4 text-xs text-muted-foreground">
      {label}
    </p>
  );
}

function EntityCard({ entity, flaggedInvalid }: { entity: OsintEntity; flaggedInvalid?: boolean }) {
  const Meta = ENTITY_META[entity.type] ?? { label: entity.type, icon: Hash };
  const isInvalid = flaggedInvalid || !entity.valid;
  return (
    <div
      className={cn(
        "rounded-xl border p-3 text-sm",
        isInvalid
          ? "border-amber-300 bg-amber-50/50 dark:border-amber-800 dark:bg-amber-950/20"
          : "border-border bg-card",
      )}
    >
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
          <Meta.icon className="size-3" />
          {Meta.label}
        </span>
        {isInvalid ? (
          <span className="flex items-center gap-1 text-[10px] font-semibold text-amber-600">
            <AlertCircle className="size-3.5" />
            HITL
          </span>
        ) : (
          <BadgeCheck className="size-4 text-emerald-600" />
        )}
      </div>
      <p className="mt-2 break-all font-mono text-xs">{entity.value}</p>
      <p className="mt-1 text-[11px] text-muted-foreground">
        source: <span className="font-mono">{entity.sourceFile}</span>
      </p>
    </div>
  );
}

function ClusterRow({ cluster }: { cluster: OsintCluster }) {
  return (
    <li className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-xs font-bold text-foreground">{cluster.kind}</span>
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-[10px] font-bold",
            cluster.severity === "high"
              ? "bg-red-100 text-red-700"
              : cluster.severity === "medium"
                ? "bg-amber-100 text-amber-800"
                : "bg-gray-100 text-gray-700",
          )}
        >
          {cluster.severity.toUpperCase()}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{cluster.summary}</p>
      {cluster.linkedCaseNumbers.length > 0 && (
        <p className="mt-1 text-[11px] text-muted-foreground">
          Linked cases:{" "}
          <span className="font-mono">{cluster.linkedCaseNumbers.slice(0, 8).join(", ")}</span>
          {cluster.linkedCaseNumbers.length > 8 ? ` … +${cluster.linkedCaseNumbers.length - 8}` : ""}
        </p>
      )}
    </li>
  );
}

function ToolResultRow({
  tool,
  onDelete,
  deleting,
}: {
  tool: OsintCustomTool;
  onDelete: () => void;
  deleting: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-xl border border-border bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
            {tool.kind}
          </span>
          {(tool.result as { mock?: boolean } | null)?.mock && (
            <span className="ml-1 inline-flex items-center rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-800">
              Demo / mock
            </span>
          )}
          <span className="ml-2 break-all font-mono text-xs">{tool.query}</span>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {new Date(tool.runAt).toLocaleString("en-IN")}
            {tool.attachedToReport && " · appended to report"}
          </p>
        </div>
        <div className="flex items-center gap-1">
          <Button type="button" size="sm" variant="ghost" onClick={() => setOpen((v) => !v)}>
            {open ? "Hide" : "View"}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="text-destructive"
            disabled={deleting}
            onClick={onDelete}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      {open && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-border/60 bg-secondary/40 p-2 text-[11px]">
          {JSON.stringify(tool.result, null, 2)}
        </pre>
      )}
    </div>
  );
}

function EvidenceRow({
  ev,
  hash,
  caseId,
  patchEv,
  delEv,
}: {
  ev: import("@/lib/types").OsintEvidenceItem;
  hash?: OsintHashRecord;
  caseId: string;
  patchEv: {
    mutate: (args: {
      caseId: string;
      evidenceId: string;
      ocrText?: string;
      analystNotes?: string;
    }) => void;
  };
  delEv: { mutate: (args: { caseId: string; evidenceId: string }) => void };
}) {
  const [ocr, setOcr] = useState(ev.ocrText);
  const [notes, setNotes] = useState(ev.analystNotes);

  useEffect(() => {
    setOcr(ev.ocrText);
    setNotes(ev.analystNotes);
  }, [ev.ocrText, ev.analystNotes, ev.id]);

  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-mono text-sm font-semibold">{ev.fileName}</p>
          <p className="text-[11px] text-muted-foreground">
            Ingested {new Date(ev.createdAt).toLocaleString("en-IN")}
          </p>
          {hash && (
            <p className="mt-1 text-[10px] font-mono text-emerald-700">
              SHA-256 · {shortHash(hash.sha256)}
            </p>
          )}
        </div>
        <div className="flex gap-2">
          {ev.evidenceHashId ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={async () => {
                try {
                  const r = await osintApi.downloadEvidenceHash(caseId, ev.evidenceHashId!);
                  if (r.presignedUrl) {
                    window.open(r.presignedUrl, "_blank", "noopener,noreferrer");
                  } else if (r.blob) {
                    const url = URL.createObjectURL(r.blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = ev.fileName;
                    a.click();
                    URL.revokeObjectURL(url);
                  }
                } catch {
                  /* toast optional */
                }
              }}
            >
              <Download className="size-3.5 mr-1" />
              Download
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            title="Dev only — inserts placeholder text, not real OCR"
            onClick={() => {
              if (
                !window.confirm(
                  "Insert PLACEHOLDER OCR text? This is not real extraction and can contaminate the evidence trail. Prefer real vision OCR or paste verified text.",
                )
              ) {
                return;
              }
              const t =
                ocr ||
                `[PLACEHOLDER OCR — NOT EXTRACTED]\nFile: ${ev.fileName}\n${simulateOcrFromFileName(ev.fileName)}`;
              setOcr(t);
              patchEv.mutate({ caseId, evidenceId: ev.id, ocrText: t });
            }}
          >
            <Sparkles className="size-3.5 mr-1" />
            Placeholder OCR
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-destructive"
            onClick={() => delEv.mutate({ caseId, evidenceId: ev.id })}
          >
            <Trash2 className="size-4" />
          </Button>
        </div>
      </div>
      <div className="mt-3 space-y-2">
        <Label className="text-[11px]">OCR / extracted text</Label>
        <Textarea
          rows={3}          className="text-xs"
          value={ocr}
          onChange={(e) => setOcr(e.target.value)}
          onBlur={() => patchEv.mutate({ caseId, evidenceId: ev.id, ocrText: ocr })}
          placeholder="Extracted text from image/document (used by entity extraction)."
        />
      </div>
      <div className="mt-3 space-y-2">
        <Label className="text-[11px]">Analyst notes</Label>
        <Textarea
          rows={2}
          className="text-xs"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={() => patchEv.mutate({ caseId, evidenceId: ev.id, analystNotes: notes })}
          placeholder="Optional internal notes for this piece of evidence."
        />
      </div>
    </div>
  );
}
