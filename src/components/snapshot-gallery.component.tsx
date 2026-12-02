import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QueryTable } from "@microsoft/fabric-app-data";
import { Eye, EyeOff, Snowflake, Trash2 } from "lucide-react";

import { getFabricClient } from "@/lib/fabric-client";
import { useSemanticModelQuery } from "@/hooks/use-semantic-model-query";
import { useAuth } from "@/hooks/auth.context";
import {
    latestSnapshots,
    recentEventsLast24Hours,
    snapshotPayloadChunk,
    snapshotPayloadIndexes,
} from "@/queries";
import {
    listSavedSnapshots,
    deleteSavedSnapshot,
    saveSnapshot,
    type SavedSnapshotRecord,
} from "@/services/saved-snapshot.service";
import { describeRayfinError } from "@/lib/rayfin-client";

interface SnapshotRow {
    cameraId: string;
    receivedAtUtc: string;
    sourceTopic: string;
    controlTopic: string;
    contentType: string;
    peakToPeakDisplacementThreshold: number | null;
    peakToPeakDisplacement: number | null;
    imagePayloadLength: number;
    chunkCount: number;
    imagePayloadBase64: string;
    encodedPayloadLength: number;
    decodedPayloadLength: number | null;
    payloadLengthMatches: boolean;
}

type TimeZoneOption = {
    value: string;
    label: string;
};

const TIME_ZONE_OPTIONS: TimeZoneOption[] = [
    { value: "Etc/GMT+12", label: "UTC-12:00 (AoE)" },
    { value: "Etc/GMT+11", label: "UTC-11:00 (NUT)" },
    { value: "Etc/GMT+10", label: "UTC-10:00 (HST)" },
    { value: "Etc/GMT+9", label: "UTC-09:00 (AKST)" },
    { value: "Etc/GMT+8", label: "UTC-08:00 (PST)" },
    { value: "Etc/GMT+7", label: "UTC-07:00 (MST)" },
    { value: "Etc/GMT+6", label: "UTC-06:00 (CST)" },
    { value: "Etc/GMT+5", label: "UTC-05:00 (EST)" },
    { value: "Etc/GMT+4", label: "UTC-04:00 (AST)" },
    { value: "Etc/GMT+3", label: "UTC-03:00 (BRT)" },
    { value: "Etc/GMT+2", label: "UTC-02:00 (GST)" },
    { value: "Etc/GMT+1", label: "UTC-01:00 (CVT)" },
    { value: "UTC", label: "UTC+00:00 (UTC)" },
    { value: "Europe/Amsterdam", label: "UTC+01:00 (CET)" },
    { value: "Etc/GMT-2", label: "UTC+02:00 (EET)" },
    { value: "Etc/GMT-3", label: "UTC+03:00 (MSK)" },
    { value: "Etc/GMT-4", label: "UTC+04:00 (GST)" },
    { value: "Etc/GMT-5", label: "UTC+05:00 (PKT)" },
    { value: "Etc/GMT-6", label: "UTC+06:00 (BST)" },
    { value: "Etc/GMT-7", label: "UTC+07:00 (WIB)" },
    { value: "Etc/GMT-8", label: "UTC+08:00 (CST)" },
    { value: "Etc/GMT-9", label: "UTC+09:00 (JST)" },
    { value: "Etc/GMT-10", label: "UTC+10:00 (AEST)" },
    { value: "Etc/GMT-11", label: "UTC+11:00 (SBT)" },
];

const DEFAULT_TIME_ZONE = "Europe/Amsterdam";
const TIME_ZONE_PREFERENCE_KEY = "snapshot-gallery-time-zone";

function formatSnapshotAge(receivedAtUtc: string, nowMs: number): string {
    const snapshotDate = parseModelUtcTimestamp(receivedAtUtc);
    if (!snapshotDate) {
        return "unknown";
    }

    const snapshotMs = snapshotDate.getTime();
    const elapsedSeconds = Math.max(0, Math.floor((nowMs - snapshotMs) / 1000));
    const hours = Math.floor(elapsedSeconds / 3600);
    const minutes = Math.floor((elapsedSeconds % 3600) / 60);
    const seconds = elapsedSeconds % 60;

    if (hours > 0) {
        return `${hours.toString().padStart(2, "0")}:${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
    }

    return `${minutes.toString().padStart(2, "0")}:${seconds.toString().padStart(2, "0")}`;
}

function formatDisplacement(value: number | null): string {
    if (value == null) return "-";
    const formattedValue = Number.isInteger(value) ? String(value) : value.toFixed(2);
    return `${formattedValue} µm`;
}

function toBarPercent(value: number | null, scaleMax: number): number {
    if (value == null || scaleMax <= 0) return 0;
    return Math.max(0, Math.min(100, (value / scaleMax) * 100));
}

function normalizeSearchText(value: unknown): string {
    return String(value ?? "").trim().toLowerCase();
}

function formatCameraName(cameraId: string | number, controlTopic: string): string {
    const namespaceParts = controlTopic
        .split("/")
        .map((value) => value.trim())
        .filter((value) => value.length > 0);
    const buildingLineSensor = namespaceParts.slice(-3);

    return buildingLineSensor.length === 3 && buildingLineSensor.every((value) => value && value !== "-")
        ? buildingLineSensor.join("/")
        : `Camera ${cameraId}`;
}

function buildSavedSnapshotSearchText(item: SavedSnapshotRecord): string {
    return [
        item.id,
        item.cameraId,
        item.receivedAtUtc,
        item.sourceTopic,
        item.controlTopic,
        item.universalNamespace,
        item.contentType,
        item.imagePayloadLength,
        item.peakToPeakDisplacementThreshold,
        item.peakToPeakDisplacement,
        item.imagePayloadBase64,
        item.note,
        item.addedByName,
        item.addedByEmail ?? "",
        item.addedAt,
    ].map(normalizeSearchText).join(" ");
}

interface SnapshotMetadataRow {
    cameraId: number;
    receivedAtUtc: string;
    imagePayloadLength: number;
}

interface SnapshotImageProps {
    base64: string;
    contentType: string;
    alt: string;
    className?: string;
}

type SnapshotPayloadRow = Omit<
    SnapshotRow,
    "encodedPayloadLength" | "decodedPayloadLength" | "payloadLengthMatches"
>;

export type GalleryViewMode = "live" | "saved";

interface SnapshotGalleryProps {
    viewMode: GalleryViewMode;
}

interface SnapshotChunkRow {
    row: unknown[];
    chunkIndex: number;
}

interface RecentEventRow {
    cameraId: string;
    receivedAtUtc: string;
    peakToPeakDisplacementThreshold: number | null;
    peakToPeakDisplacement: number | null;
}

interface CachedPayload {
    receivedAtUtc: string;
    row: SnapshotRow;
}

const REFRESH_INTERVAL_MS = 10000;
const REFRESH_INTERVAL_OPTIONS = [
    { seconds: 10, label: "10 seconds" },
    { seconds: 30, label: "30 seconds" },
    { seconds: 60, label: "60 seconds" },
    { seconds: 5 * 60, label: "5 minutes" },
    { seconds: 15 * 60, label: "15 minutes" },
    { seconds: 30 * 60, label: "30 minutes" },
];
const DISPLACEMENT_VISUALS_PREFERENCE_KEY = "snapshot-gallery-show-displacement-visuals";
const HIDDEN_CAMERA_IDS_PREFERENCE_KEY = "snapshot-gallery-hidden-camera-ids";
const HIDDEN_CAMERA_NAMES_PREFERENCE_KEY = "snapshot-gallery-hidden-camera-names";
const MAX_PARALLEL_FABRIC_QUERIES = 2;

async function mapWithConcurrency<T, TResult>(
    items: T[],
    mapper: (item: T) => Promise<TResult>,
    concurrency: number,
): Promise<TResult[]> {
    const results: TResult[] = [];
    let nextIndex = 0;

    async function worker(): Promise<void> {
        while (nextIndex < items.length) {
            const currentIndex = nextIndex;
            nextIndex += 1;
            results[currentIndex] = await mapper(items[currentIndex]);
        }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
    return results;
}

function normalizeColumnName(name: string): string {
    const bracketMatch = name.match(/\[([^\]]+)\]$/);
    if (bracketMatch) {
        return bracketMatch[1].trim().toLowerCase();
    }

    return name.replaceAll("[", "").replaceAll("]", "").replaceAll('"', "").replaceAll("'", "").trim().toLowerCase();
}

function parseModelUtcTimestamp(timestamp: string): Date | null {
    const normalized = timestamp.endsWith("Z") ? timestamp : `${timestamp}Z`;
    const date = new Date(normalized);

    return Number.isNaN(date.getTime()) ? null : date;
}

function getColumnIndex(columns: QueryTable["columns"], expected: string): number {
    const normalizedExpected = expected.trim().toLowerCase();

    return columns.findIndex((column) => normalizeColumnName(column.name) === normalizedExpected);
}

function toSnapshotMetadataRows(table: QueryTable): SnapshotMetadataRow[] {
    const cameraIdIndex = getColumnIndex(table.columns, "cameraId");
    const receivedAtUtcIndex = getColumnIndex(table.columns, "receivedAtUtc");
    const imagePayloadLengthIndex = getColumnIndex(table.columns, "imagePayloadLength");
    if (
        cameraIdIndex === -1
        || receivedAtUtcIndex === -1
        || imagePayloadLengthIndex === -1
    ) {
        return [];
    }

    return table.rows
        .map((row) => {
            const cameraId = Number(row[cameraIdIndex]);
            if (Number.isNaN(cameraId)) return null;

            return {
                cameraId,
                receivedAtUtc: String(row[receivedAtUtcIndex] ?? ""),
                imagePayloadLength: Number(row[imagePayloadLengthIndex] ?? 0),
            };
        })
        .filter((row): row is SnapshotMetadataRow => row !== null);
}

function toRecentEventRows(table: QueryTable): RecentEventRow[] {
    const cameraIdIndex = getColumnIndex(table.columns, "cameraId");
    const receivedAtUtcIndex = getColumnIndex(table.columns, "receivedAtUtc");
    const peakToPeakDisplacementThresholdIndex = getColumnIndex(table.columns, "peakToPeakDisplacementThreshold");
    const peakToPeakDisplacementIndex = getColumnIndex(table.columns, "peakToPeakDisplacement");

    if (
        cameraIdIndex === -1
        || receivedAtUtcIndex === -1
        || peakToPeakDisplacementThresholdIndex === -1
        || peakToPeakDisplacementIndex === -1
    ) {
        return [];
    }

    const dedupedRows = new Map<string, RecentEventRow>();

    table.rows.forEach((row) => {
        const cameraId = Number(row[cameraIdIndex]);
        if (Number.isNaN(cameraId)) return;

        const eventRow = {
            cameraId: String(cameraId),
            receivedAtUtc: String(row[receivedAtUtcIndex] ?? ""),
            peakToPeakDisplacementThreshold: asNumberOrNull(row[peakToPeakDisplacementThresholdIndex]),
            peakToPeakDisplacement: asNumberOrNull(row[peakToPeakDisplacementIndex]),
        } satisfies RecentEventRow;

        dedupedRows.set(
            `${eventRow.cameraId}|${eventRow.receivedAtUtc}|${eventRow.peakToPeakDisplacementThreshold ?? ""}|${eventRow.peakToPeakDisplacement ?? ""}`,
            eventRow,
        );
    });

    return [...dedupedRows.values()].sort((first, second) => {
            if (first.cameraId !== second.cameraId) {
                return Number(first.cameraId) - Number(second.cameraId);
            }

            return first.receivedAtUtc.localeCompare(second.receivedAtUtc);
        });
}

function asNumberOrNull(value: unknown): number | null {
    if (value == null) return null;
    const parsed = Number(value);
    return Number.isNaN(parsed) ? null : parsed;
}

function toPayloadRow(table: QueryTable): SnapshotPayloadRow | null {
    const cameraIdIndex = getColumnIndex(table.columns, "cameraId");
    const receivedAtUtcIndex = getColumnIndex(table.columns, "receivedAtUtc");
    const sourceTopicIndex = getColumnIndex(table.columns, "sourceTopic");
    const controlTopicIndex = getColumnIndex(table.columns, "controlTopic");
    const contentTypeIndex = getColumnIndex(table.columns, "contentType");
    const peakToPeakDisplacementThresholdIndex = getColumnIndex(table.columns, "peakToPeakDisplacementThreshold");
    const peakToPeakDisplacementIndex = getColumnIndex(table.columns, "peakToPeakDisplacement");
    const imagePayloadLengthIndex = getColumnIndex(table.columns, "imagePayloadLength");
    const chunkIndexIndex = getColumnIndex(table.columns, "ChunkIndex");
    const chunkBase64Index = getColumnIndex(table.columns, "ChunkBase64");

    if (
        cameraIdIndex === -1
        || receivedAtUtcIndex === -1
        || sourceTopicIndex === -1
        || controlTopicIndex === -1
        || contentTypeIndex === -1
        || peakToPeakDisplacementThresholdIndex === -1
        || peakToPeakDisplacementIndex === -1
        || imagePayloadLengthIndex === -1
        || chunkIndexIndex === -1
        || chunkBase64Index === -1
    ) {
        return null;
    }

    const chunkRows: SnapshotChunkRow[] = table.rows
        .map((row) => {
            const chunkIndex = Number(row[chunkIndexIndex]);
            if (Number.isNaN(chunkIndex)) return null;

            const chunkBase64 = String(row[chunkBase64Index] ?? "").trim();
            if (!chunkBase64) return null;

            return { row, chunkIndex };
        })
        .filter((entry): entry is SnapshotChunkRow => entry !== null)
        .sort((first, second) => first.chunkIndex - second.chunkIndex);

    if (chunkRows.length === 0) return null;

    const firstRow = chunkRows[0].row;
    const imagePayloadBase64 = chunkRows
        .map(({ row }) => String(row[chunkBase64Index] ?? "").trim())
        .join("");

    if (!imagePayloadBase64) return null;

    return {
        cameraId: String(firstRow[cameraIdIndex] ?? "Unknown"),
        receivedAtUtc: String(firstRow[receivedAtUtcIndex] ?? ""),
        sourceTopic: String(firstRow[sourceTopicIndex] ?? ""),
        controlTopic: String(firstRow[controlTopicIndex] ?? ""),
        contentType: String(firstRow[contentTypeIndex] ?? "image/jpeg"),
        peakToPeakDisplacementThreshold: asNumberOrNull(firstRow[peakToPeakDisplacementThresholdIndex]),
        peakToPeakDisplacement: asNumberOrNull(firstRow[peakToPeakDisplacementIndex]),
        imagePayloadLength: Number(firstRow[imagePayloadLengthIndex] ?? 0),
        chunkCount: chunkRows.length,
        imagePayloadBase64,
    };
}

function extractPayload(base64: string): string {
    const trimmed = base64.trim();
    if (trimmed.startsWith("data:")) {
        const payload = trimmed.split(",", 2)[1] ?? "";
        return payload;
    }

    return trimmed;
}

function cleanBase64(base64: string): string {
    return extractPayload(base64).replace(/\s/g, "");
}

function resolveImageContentType(contentType: string): string {
    const normalized = contentType.trim().toLowerCase();
    return normalized.startsWith("image/") ? contentType : "image/jpeg";
}

function decodeBase64Bytes(base64: string): Uint8Array | null {
    try {
        const cleanPayload = cleanBase64(base64);
        if (!cleanPayload) {
            return null;
        }

        const binary = atob(cleanPayload);
        const bytes = new Uint8Array(binary.length);

        for (let index = 0; index < binary.length; index += 1) {
            bytes[index] = binary.charCodeAt(index);
        }

        return bytes;
    } catch {
        return null;
    }
}

function toDataUrl(base64: string, contentType: string): string | null {
    const cleanPayload = cleanBase64(base64);
    if (!cleanPayload) {
        return null;
    }

    const imageContentType = resolveImageContentType(contentType || "image/jpeg");
    return `data:${imageContentType};base64,${cleanPayload}`;
}

function formatDateTime(value: string | Date, timeZone: string): string {
    const date = typeof value === "string"
        ? parseModelUtcTimestamp(value)
        : value;

    if (!date) {
        return typeof value === "string" ? value : "unknown";
    }

    return date.toLocaleString(undefined, {
        year: "numeric",
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        timeZone,
    });
}

function SnapshotImage({ base64, contentType, alt, className }: SnapshotImageProps) {
    const imageUrl = useMemo(() => toDataUrl(base64, contentType), [base64, contentType]);

    if (!imageUrl) {
        return (
            <div className="flex h-[280px] w-full items-center justify-center bg-muted text-200 text-muted-foreground">
                Unable to decode snapshot image
            </div>
        );
    }

    return (
        <img
            src={imageUrl}
            alt={alt}
            className={className ?? "h-[280px] w-full bg-muted object-contain"}
        />
    );
}

function SavedSnapshotIntegrityNotice({ message }: { message: string }) {
    return (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-300 text-200 text-destructive">
            Saved image payload is unavailable: {message}
        </div>
    );
}

function payloadLooksTruncated(row: SnapshotRow): boolean {
    return !row.payloadLengthMatches;
}

function downloadSnapshotImage(row: {
    cameraId: string | number;
    receivedAtUtc: string;
    contentType: string;
    imagePayloadBase64: string;
}): string | null {
    const bytes = decodeBase64Bytes(row.imagePayloadBase64);
    if (!bytes) {
        return "Unable to decode image payload for download.";
    }

    const contentType = resolveImageContentType(row.contentType);
    const extension = contentType.includes("png")
        ? "png"
        : contentType.includes("webp")
            ? "webp"
            : contentType.includes("gif")
                ? "gif"
                : "jpg";

    const arrayBuffer = new ArrayBuffer(bytes.length);
    new Uint8Array(arrayBuffer).set(bytes);
    const blob = new Blob([arrayBuffer], { type: contentType });
    const objectUrl = URL.createObjectURL(blob);
    const fileName = `camera-${row.cameraId}-${row.receivedAtUtc.replace(/[:.]/g, "-")}.${extension}`;

    const anchor = document.createElement("a");
    anchor.href = objectUrl;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(objectUrl);
    return null;
}

export function SnapshotGallery({ viewMode }: SnapshotGalleryProps) {
    const { session } = useAuth();
    const { connection, query } = latestSnapshots();
    const [lastRefreshUtc, setLastRefreshUtc] = useState<Date | null>(null);
    const [rows, setRows] = useState<SnapshotRow[]>([]);
    const [payloadError, setPayloadError] = useState<string | null>(null);
    const [frozenCameraIds, setFrozenCameraIds] = useState<Record<string, boolean>>({});
    const [refreshIntervalSeconds, setRefreshIntervalSeconds] = useState<number>(10);
    const refreshIntervalMs = refreshIntervalSeconds * 1000;
    const [nextRefreshAt, setNextRefreshAt] = useState<number>(() => Date.now() + REFRESH_INTERVAL_MS);
    const [secondsUntilRefresh, setSecondsUntilRefresh] = useState<number>(Math.ceil(REFRESH_INTERVAL_MS / 1000));
    const [selectedRow, setSelectedRow] = useState<SnapshotRow | null>(null);
    const [selectedSavedSnapshot, setSelectedSavedSnapshot] = useState<SavedSnapshotRecord | null>(null);
    const [saveNote, setSaveNote] = useState("");
    const [isSaving, setIsSaving] = useState(false);
    const [savedSnapshots, setSavedSnapshots] = useState<SavedSnapshotRecord[]>([]);
    const [savedError, setSavedError] = useState<string | null>(null);
    const [isSavedLoading, setIsSavedLoading] = useState(false);
    const [savedLogSearch, setSavedLogSearch] = useState("");
    const [savedLogCameraFilter, setSavedLogCameraFilter] = useState<string>("all");
    const [savedPageSize, setSavedPageSize] = useState<number | "all">(5);
    const [savedPage, setSavedPage] = useState(1);
    const [panelNowMs, setPanelNowMs] = useState<number>(() => Date.now());
    const [latestFreshRowsByCamera, setLatestFreshRowsByCamera] = useState<Record<string, SnapshotRow>>({});
    const [frozenBaselineByCamera, setFrozenBaselineByCamera] = useState<Record<string, string>>({});
    const [pendingFrozenUpdates, setPendingFrozenUpdates] = useState<Record<string, boolean>>({});
    const [recentEventsByCamera, setRecentEventsByCamera] = useState<Record<string, RecentEventRow[]>>({});
    const [recentEventsError, setRecentEventsError] = useState<string | null>(null);
    const payloadLoadInFlight = useRef(false);
    const payloadCache = useRef<Record<string, CachedPayload>>({});
    const [detailsAutoFrozenCameraId, setDetailsAutoFrozenCameraId] = useState<string | null>(null);
    const [timeZone, setTimeZone] = useState<string>(() => {
        if (typeof window === "undefined") return DEFAULT_TIME_ZONE;

        return window.localStorage.getItem(TIME_ZONE_PREFERENCE_KEY) ?? DEFAULT_TIME_ZONE;
    });
    const [showDisplacementVisuals, setShowDisplacementVisuals] = useState<boolean>(() => {
        if (typeof window === "undefined") return false;

        const savedPreference = window.localStorage.getItem(DISPLACEMENT_VISUALS_PREFERENCE_KEY);
        return savedPreference == null ? false : savedPreference === "true";
    });
    const [hiddenCameraIds, setHiddenCameraIds] = useState<Record<string, boolean>>(() => {
        if (typeof window === "undefined") return {};

        try {
            const savedPreference = window.localStorage.getItem(HIDDEN_CAMERA_IDS_PREFERENCE_KEY);
            const parsedPreference: unknown = savedPreference ? JSON.parse(savedPreference) : {};

            if (!parsedPreference || typeof parsedPreference !== "object" || Array.isArray(parsedPreference)) {
                return {};
            }

            return Object.fromEntries(
                Object.entries(parsedPreference).filter((entry): entry is [string, boolean] => entry[1] === true),
            );
        } catch {
            return {};
        }
    });
    const [hiddenCameraNames, setHiddenCameraNames] = useState<Record<string, string>>(() => {
        if (typeof window === "undefined") return {};

        try {
            const savedPreference = window.localStorage.getItem(HIDDEN_CAMERA_NAMES_PREFERENCE_KEY);
            const parsedPreference: unknown = savedPreference ? JSON.parse(savedPreference) : {};

            if (!parsedPreference || typeof parsedPreference !== "object" || Array.isArray(parsedPreference)) {
                return {};
            }

            return Object.fromEntries(
                Object.entries(parsedPreference).filter(
                    (entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].length > 0,
                ),
            );
        } catch {
            return {};
        }
    });

    const { data, isLoading, error, refetch } = useSemanticModelQuery({
        connection,
        query,
        bypassCache: true,
        enabled: viewMode === "live",
    });

    const triggerRefresh = useCallback(async () => {
        setNextRefreshAt(Date.now() + refreshIntervalMs);
        setSecondsUntilRefresh(refreshIntervalSeconds);
        await refetch();
    }, [refreshIntervalMs, refreshIntervalSeconds, refetch]);

    useEffect(() => {
        if (data?.status === "success") {
            // The refresh timestamp is derived from the completed query result.
            // eslint-disable-next-line react-hooks/set-state-in-effect
            setLastRefreshUtc(new Date());
        }
    }, [data]);

    useEffect(() => {
        window.localStorage.setItem(DISPLACEMENT_VISUALS_PREFERENCE_KEY, String(showDisplacementVisuals));
    }, [showDisplacementVisuals]);

    useEffect(() => {
        window.localStorage.setItem(HIDDEN_CAMERA_IDS_PREFERENCE_KEY, JSON.stringify(hiddenCameraIds));
    }, [hiddenCameraIds]);

    useEffect(() => {
        window.localStorage.setItem(HIDDEN_CAMERA_NAMES_PREFERENCE_KEY, JSON.stringify(hiddenCameraNames));
    }, [hiddenCameraNames]);

    useEffect(() => {
        window.localStorage.setItem(TIME_ZONE_PREFERENCE_KEY, timeZone);
    }, [timeZone]);

    useEffect(() => {
        const timerId = window.setInterval(() => {
            void triggerRefresh();
        }, refreshIntervalMs);

        return () => window.clearInterval(timerId);
    }, [refreshIntervalMs, triggerRefresh]);

    useEffect(() => {
        const countdownId = window.setInterval(() => {
            const remainingMs = Math.max(0, nextRefreshAt - Date.now());
            setSecondsUntilRefresh(Math.ceil(remainingMs / 1000));
        }, 250);

        return () => window.clearInterval(countdownId);
    }, [nextRefreshAt]);

    useEffect(() => {
        const ageTickerId = window.setInterval(() => {
            setPanelNowMs(Date.now());
        }, 1000);

        return () => window.clearInterval(ageTickerId);
    }, []);

    const metadataRows = useMemo(() => {
        if (data?.status !== "success") return [];
        return toSnapshotMetadataRows(data.table);
    }, [data]);

    const activeMetadataRows = useMemo(() => {
        return metadataRows.filter((metadata) => !hiddenCameraIds[String(metadata.cameraId)]);
    }, [hiddenCameraIds, metadataRows]);

    useEffect(() => {
        let cancelled = false;

        async function loadPayloads() {
            if (viewMode !== "live") {
                return;
            }

            if (activeMetadataRows.length === 0) {
                setRows((currentRows) => currentRows.filter((row) => frozenCameraIds[row.cameraId]));
                setLatestFreshRowsByCamera({});
                setPendingFrozenUpdates({});
                setRecentEventsByCamera({});
                return;
            }

            setPayloadError(null);

            const payloadResults = await mapWithConcurrency(activeMetadataRows, async (metadata) => {
                const cachedPayload = payloadCache.current[String(metadata.cameraId)];
                if (cachedPayload?.receivedAtUtc === metadata.receivedAtUtc) {
                    return cachedPayload.row;
                }

                        const indexResult = await getFabricClient()
                            .semanticModel(connection)
                            .query(snapshotPayloadIndexes(metadata), { bypassCache: true });

                        if (indexResult.status !== "success") {
                            throw new Error(indexResult.error.message);
                        }

                        const chunkIndexColumn = getColumnIndex(indexResult.table.columns, "ChunkIndex");
                        const chunkIndexes = chunkIndexColumn === -1
                            ? []
                            : indexResult.table.rows
                                .map((row) => Number(row[chunkIndexColumn]))
                                .filter((chunkIndex) => Number.isFinite(chunkIndex));

                        const uniqueChunkIndexes = Array.from(new Set(chunkIndexes)).sort((first, second) => first - second);

                    const payloadResults = await mapWithConcurrency(uniqueChunkIndexes, async (chunkIndex) => {
                            const payloadQuery = snapshotPayloadChunk({
                                cameraId: metadata.cameraId,
                                receivedAtUtc: metadata.receivedAtUtc,
                                chunkIndex,
                            });

                            return getFabricClient()
                                .semanticModel(connection)
                                .query(payloadQuery, { bypassCache: true });
                    }, MAX_PARALLEL_FABRIC_QUERIES);

                    const failedPayloadResult = payloadResults.find((result) => result.status !== "success");
                    if (failedPayloadResult?.status === "error") {
                        throw new Error(failedPayloadResult.error.message);
                    }

                    const successfulPayloadResults = payloadResults.filter(
                        (result): result is Extract<typeof result, { status: "success" }> => result.status === "success",
                    );
                    const firstPayloadResult = successfulPayloadResults[0];
                    const payloadRow = firstPayloadResult
                        ? toPayloadRow({
                            ...firstPayloadResult.table,
                            rows: successfulPayloadResults.flatMap((result) => result.table.rows),
                        })
                        : null;
                    if (!payloadRow) return null;

                    const normalizedPayload = cleanBase64(payloadRow.imagePayloadBase64);
                    const decodedBytes = decodeBase64Bytes(payloadRow.imagePayloadBase64);

                    const nextRow = {
                        ...payloadRow,
                        encodedPayloadLength: normalizedPayload.length,
                        decodedPayloadLength: decodedBytes?.length ?? null,
                        payloadLengthMatches: decodedBytes?.length === payloadRow.imagePayloadLength,
                    };

                    payloadCache.current[String(metadata.cameraId)] = {
                        receivedAtUtc: metadata.receivedAtUtc,
                        row: nextRow,
                    };

                    return nextRow;
            }, MAX_PARALLEL_FABRIC_QUERIES);

            if (cancelled) return;

            const freshRows = payloadResults.filter((row): row is SnapshotRow => row !== null);

            try {
                if (!showDisplacementVisuals) {
                    setRecentEventsError(null);
                    setRecentEventsByCamera({});
                } else {
                const uniqueCameraIds = Array.from(new Set(activeMetadataRows.map((row) => row.cameraId)));

                const recentEventResults = await mapWithConcurrency(uniqueCameraIds, async (cameraId) => {
                    try {
                        const recentEventsResult = await getFabricClient()
                            .semanticModel(connection)
                            .query(recentEventsLast24Hours(cameraId), { bypassCache: true });

                        if (recentEventsResult.status !== "success") {
                            throw new Error(`Camera ${cameraId}: ${recentEventsResult.error.message}`);
                        }

                        return {
                            status: "fulfilled" as const,
                            value: toRecentEventRows(recentEventsResult.table),
                        };
                    } catch (reason) {
                        return { status: "rejected" as const, reason };
                    }
                }, MAX_PARALLEL_FABRIC_QUERIES);

                const groupedByCamera: Record<string, RecentEventRow[]> = {};
                const recentEventErrors: string[] = [];

                for (const result of recentEventResults) {
                    if (result.status === "rejected") {
                        const reasonText = result.reason instanceof Error
                            ? result.reason.message
                            : String(result.reason);
                        recentEventErrors.push(reasonText);
                        continue;
                    }

                    for (const eventRow of result.value) {
                        if (!groupedByCamera[eventRow.cameraId]) {
                            groupedByCamera[eventRow.cameraId] = [];
                        }

                        groupedByCamera[eventRow.cameraId].push(eventRow);
                    }
                }

                setRecentEventsByCamera(groupedByCamera);
                setRecentEventsError(recentEventErrors.length > 0 ? recentEventErrors.join(" | ") : null);
                }
            } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                setRecentEventsError(message);
                setRecentEventsByCamera({});
            }

            const latestByCamera: Record<string, SnapshotRow> = {};
            for (const row of freshRows) {
                latestByCamera[row.cameraId] = row;
            }
            setLatestFreshRowsByCamera(latestByCamera);

            const nextPendingFrozenUpdates: Record<string, boolean> = {};
            for (const row of freshRows) {
                if (!frozenCameraIds[row.cameraId]) continue;

                const baselineTimestamp = frozenBaselineByCamera[row.cameraId];
                if (baselineTimestamp && row.receivedAtUtc !== baselineTimestamp) {
                    nextPendingFrozenUpdates[row.cameraId] = true;
                }
            }
            setPendingFrozenUpdates(nextPendingFrozenUpdates);

            setRows((currentRows) => {
                const frozenRows = currentRows.filter((row) => frozenCameraIds[row.cameraId]);
                const nextFreshRows = freshRows.filter((row) => !frozenCameraIds[row.cameraId]);
                const mergedRows = [...nextFreshRows];

                for (const frozenRow of frozenRows) {
                    const existingIndex = mergedRows.findIndex((row) => row.cameraId === frozenRow.cameraId);
                    if (existingIndex === -1) {
                        mergedRows.push(frozenRow);
                    } else {
                        mergedRows[existingIndex] = frozenRow;
                    }
                }

                return mergedRows.sort((first, second) => {
                    return Number(first.cameraId) - Number(second.cameraId);
                });
            });
        }

        if (payloadLoadInFlight.current) {
            return () => {
                cancelled = true;
            };
        }

        payloadLoadInFlight.current = true;
        void loadPayloads().catch((err) => {
            if (!cancelled) {
                const message = err instanceof Error ? err.message : String(err);
                setPayloadError(message);
                setRows([]);
            }
        }).finally(() => {
            payloadLoadInFlight.current = false;
        });

        return () => {
            cancelled = true;
        };
    }, [activeMetadataRows, connection, frozenBaselineByCamera, frozenCameraIds, metadataRows, showDisplacementVisuals, viewMode]);

    const selectedTimeZoneLabel = TIME_ZONE_OPTIONS.find((option) => option.value === timeZone)?.label ?? timeZone;

    const statusText = lastRefreshUtc
        ? `Last refresh: ${formatDateTime(lastRefreshUtc, timeZone)} ${selectedTimeZoneLabel}`
        : "Waiting for first successful refresh";

    const visibleRows = useMemo(() => {
        return rows
            .filter((row) => !hiddenCameraIds[row.cameraId])
            .sort((first, second) => Number(first.cameraId) - Number(second.cameraId));
    }, [hiddenCameraIds, rows]);

    const hiddenCameraIdList = useMemo(() => {
        return Object.keys(hiddenCameraIds).sort((first, second) => Number(first) - Number(second));
    }, [hiddenCameraIds]);

    const currentCameraNames = useMemo(() => {
        return new Map(rows.map((row) => [row.cameraId, formatCameraName(row.cameraId, row.controlTopic)]));
    }, [rows]);

    function setCameraHidden(cameraId: string, isHidden: boolean, cameraName?: string): void {
        setHiddenCameraIds((current) => {
            const next = { ...current };

            if (isHidden) {
                next[cameraId] = true;
            } else {
                delete next[cameraId];
            }

            return next;
        });

        setHiddenCameraNames((current) => {
            const next = { ...current };

            if (isHidden && cameraName) {
                next[cameraId] = cameraName;
            } else if (!isHidden) {
                delete next[cameraId];
            }

            return next;
        });
    }

    function unhideAllCameras(): void {
        setHiddenCameraIds({});
        setHiddenCameraNames({});
    }

    function buildTimelineScaleMax(cameraEvents: RecentEventRow[]): number {
        const values = cameraEvents.flatMap((eventRow) => [
            eventRow.peakToPeakDisplacementThreshold ?? 0,
            eventRow.peakToPeakDisplacement ?? 0,
        ]);

        return Math.max(1, ...values);
    }

    interface DisplacementHistogramBin {
        label: string;
        count: number;
    }

    function buildDisplacementHistogramBins(cameraEvents: RecentEventRow[]): DisplacementHistogramBin[] {
        const counts = new Map<number, number>();

        for (const eventRow of cameraEvents) {
            if (eventRow.peakToPeakDisplacement == null || !Number.isFinite(eventRow.peakToPeakDisplacement)) {
                continue;
            }

            const roundedDisplacement = Math.round(eventRow.peakToPeakDisplacement);
            counts.set(roundedDisplacement, (counts.get(roundedDisplacement) ?? 0) + 1);
        }

        return Array.from(counts.entries())
            .sort((first, second) => first[0] - second[0])
            .map(([value, count]) => ({
                label: String(value),
                count,
            }));
    }

    function buildTimelineDotStyle(
        eventRow: RecentEventRow,
        cameraEvents: RecentEventRow[],
        eventIndex: number,
        scaleMax: number,
    ) {
        const eventTimeMs = Date.parse(eventRow.receivedAtUtc);
        const startMs = panelNowMs - 24 * 60 * 60 * 1000;
        const leftPercent = Number.isFinite(eventTimeMs)
            ? Math.max(0, Math.min(100, ((eventTimeMs - startMs) / (24 * 60 * 60 * 1000)) * 100))
            : (cameraEvents.length > 1 ? (eventIndex / (cameraEvents.length - 1)) * 100 : 100);

        const bottomPercent = Math.max(0, Math.min(100, ((eventRow.peakToPeakDisplacement ?? 0) / scaleMax) * 100));

        return {
            leftPercent,
            bottomPercent,
        };
    }

    function buildThresholdTracePath(cameraEvents: RecentEventRow[], scaleMax: number): string | null {
        if (cameraEvents.length === 0) {
            return null;
        }

        const startMs = panelNowMs - 24 * 60 * 60 * 1000;
        const width = 100;

        const points = cameraEvents
            .map((eventRow, eventIndex) => {
                const eventTimeMs = Date.parse(eventRow.receivedAtUtc);
                const x = Number.isFinite(eventTimeMs)
                    ? Math.max(0, Math.min(width, ((eventTimeMs - startMs) / (24 * 60 * 60 * 1000)) * width))
                    : (cameraEvents.length > 1 ? (eventIndex / (cameraEvents.length - 1)) * width : width);
                const y = 100 - Math.max(0, Math.min(100, ((eventRow.peakToPeakDisplacementThreshold ?? 0) / scaleMax) * 100));

                return { x, y };
            })
            .sort((first, second) => first.x - second.x);

        const firstPoint = points[0];
        if (!firstPoint) {
            return null;
        }

        const commands: string[] = [`M ${firstPoint.x.toFixed(2)} ${firstPoint.y.toFixed(2)}`];

        for (let index = 1; index < points.length; index += 1) {
            const previousPoint = points[index - 1];
            const point = points[index];
            commands.push(`H ${point.x.toFixed(2)}`);
            commands.push(`V ${point.y.toFixed(2)}`);

            if (index === points.length - 1 && previousPoint.y !== point.y) {
                commands.push(`H ${point.x.toFixed(2)}`);
            }
        }

        return commands.join(" ");
    }

    const currentUserId = session?.user?.id ?? "";
    const currentUserDisplayName = session?.user?.email ?? "Unknown";

    const refreshSavedSnapshots = useCallback(async (signal?: AbortSignal): Promise<void> => {
        if (!currentUserId) {
            setSavedSnapshots([]);
            return;
        }

        setIsSavedLoading(true);
        setSavedError(null);

        try {
            const saved = await listSavedSnapshots(currentUserId, signal);
            if (!signal?.aborted) setSavedSnapshots(saved);
        } catch (err) {
            if (!signal?.aborted) setSavedError(describeRayfinError(err, "load saved snapshots"));
        } finally {
            if (!signal?.aborted) setIsSavedLoading(false);
        }
    }, [currentUserId]);

    useEffect(() => {
        if (viewMode !== "saved") return;
        const controller = new AbortController();
        // Async saved-record loading intentionally updates state from this effect.
        // eslint-disable-next-line react-hooks/set-state-in-effect
        void refreshSavedSnapshots(controller.signal);
        return () => controller.abort();
    }, [viewMode, refreshSavedSnapshots]);

    const savedCameraOptions = useMemo(() => {
        const uniqueCameraIds = new Set(
            savedSnapshots
                .filter((item) => !hiddenCameraIds[String(item.cameraId)])
                .map((item) => String(item.cameraId)),
        );
        return Array.from(uniqueCameraIds).sort((first, second) => Number(first) - Number(second));
    }, [hiddenCameraIds, savedSnapshots]);

    const savedCameraNames = useMemo(() => {
        return new Map(
            savedSnapshots.map((item) => [
                String(item.cameraId),
                formatCameraName(item.cameraId, item.controlTopic),
            ]),
        );
    }, [savedSnapshots]);

    const filteredSavedSnapshots = useMemo(() => {
        const searchTerm = savedLogSearch.trim().toLowerCase();

        return savedSnapshots.filter((item) => {
            if (hiddenCameraIds[String(item.cameraId)]) {
                return false;
            }

            if (savedLogCameraFilter !== "all" && String(item.cameraId) !== savedLogCameraFilter) {
                return false;
            }

            if (!searchTerm) {
                return true;
            }

            return buildSavedSnapshotSearchText(item).includes(searchTerm);
        });
    }, [hiddenCameraIds, savedLogCameraFilter, savedLogSearch, savedSnapshots]);

    const savedPageCount = savedPageSize === "all"
        ? 1
        : Math.max(1, Math.ceil(filteredSavedSnapshots.length / savedPageSize));
    const currentSavedPage = Math.min(savedPage, savedPageCount);
    const paginatedSavedSnapshots = savedPageSize === "all"
        ? filteredSavedSnapshots
        : filteredSavedSnapshots.slice(
            (currentSavedPage - 1) * savedPageSize,
            currentSavedPage * savedPageSize,
        );

    function toggleFrozen(cameraId: string, isFrozen: boolean) {
        setFrozenCameraIds((current) => {
            if (!isFrozen) {
                const next = { ...current };
                delete next[cameraId];
                return next;
            }

            return {
                ...current,
                [cameraId]: true,
            };
        });

        if (isFrozen) {
            const currentRow = rows.find((row) => row.cameraId === cameraId);
            if (currentRow) {
                setFrozenBaselineByCamera((current) => ({
                    ...current,
                    [cameraId]: currentRow.receivedAtUtc,
                }));
            }
            return;
        }

        setFrozenBaselineByCamera((current) => {
            const next = { ...current };
            delete next[cameraId];
            return next;
        });

        setPendingFrozenUpdates((current) => {
            const next = { ...current };
            delete next[cameraId];
            return next;
        });

        const freshRow = latestFreshRowsByCamera[cameraId];
        if (!freshRow) return;

        setRows((currentRows) => {
            const existingIndex = currentRows.findIndex((row) => row.cameraId === cameraId);
            const nextRows = [...currentRows];

            if (existingIndex === -1) {
                nextRows.push(freshRow);
            } else {
                nextRows[existingIndex] = freshRow;
            }

            return nextRows.sort((first, second) => Number(first.cameraId) - Number(second.cameraId));
        });
    }

    function openDetails(row: SnapshotRow): void {
        if (!frozenCameraIds[row.cameraId]) {
            toggleFrozen(row.cameraId, true);
            setDetailsAutoFrozenCameraId(row.cameraId);
        } else {
            setDetailsAutoFrozenCameraId(null);
        }

        setSelectedRow(row);
        setSaveNote("");
    }

    function closeDetails(): void {
        if (isSaving) return;
        const cameraId = selectedRow?.cameraId;

        if (cameraId && detailsAutoFrozenCameraId === cameraId) {
            // Remove the temporary freeze added for the details dialog.
            toggleFrozen(cameraId, false);
        }

        setDetailsAutoFrozenCameraId(null);
        setSelectedRow(null);
        setSaveNote("");
    }

    function handleDownloadSelected(): void {
        if (!selectedRow) return;
        const errorMessage = downloadSnapshotImage(selectedRow);
        if (errorMessage) {
            setPayloadError(errorMessage);
        }
    }

    function openSavedDetails(item: SavedSnapshotRecord): void {
        setSelectedSavedSnapshot(item);
    }

    function closeSavedDetails(): void {
        setSelectedSavedSnapshot(null);
    }

    function handleDownloadSavedSelected(): void {
        if (!selectedSavedSnapshot) return;

        const errorMessage = downloadSnapshotImage({
            cameraId: selectedSavedSnapshot.cameraId,
            receivedAtUtc: selectedSavedSnapshot.receivedAtUtc,
            contentType: selectedSavedSnapshot.contentType,
            imagePayloadBase64: selectedSavedSnapshot.imagePayloadBase64,
        });

        if (errorMessage) {
            setPayloadError(errorMessage);
        }
    }

    async function handleDeleteSavedSnapshot(item: SavedSnapshotRecord): Promise<void> {
        if (!currentUserId) {
            setSavedError("Cannot delete a saved image because user identity is missing.");
            return;
        }

        if (!window.confirm(`Delete the saved image for ${formatCameraName(item.cameraId, item.controlTopic)}?`)) {
            return;
        }

        setIsSavedLoading(true);
        setSavedError(null);

        try {
            await deleteSavedSnapshot(item.id, currentUserId);
            setSavedSnapshots((current) => current.filter((saved) => saved.id !== item.id));
            setSelectedSavedSnapshot((current) => current?.id === item.id ? null : current);
        } catch (err) {
            const message = describeRayfinError(err, "delete the saved snapshot");
            setSavedError(message);
        } finally {
            setIsSavedLoading(false);
        }
    }

    async function handleSaveSelected(): Promise<void> {
        if (!selectedRow) return;
        if (!currentUserId) {
            setPayloadError("Cannot save image because user identity is missing.");
            return;
        }
        if (payloadLooksTruncated(selectedRow)) {
            setPayloadError("Cannot save a truncated payload. Wait for a complete snapshot.");
            return;
        }

        setIsSaving(true);
        setPayloadError(null);
        try {
            await saveSnapshot({
                cameraId: Number(selectedRow.cameraId),
                receivedAtUtc: selectedRow.receivedAtUtc,
                sourceTopic: selectedRow.sourceTopic,
                controlTopic: selectedRow.controlTopic,
                universalNamespace: selectedRow.controlTopic,
                contentType: selectedRow.contentType,
                imagePayloadLength: selectedRow.imagePayloadLength,
                peakToPeakDisplacementThreshold: selectedRow.peakToPeakDisplacementThreshold,
                peakToPeakDisplacement: selectedRow.peakToPeakDisplacement,
                imagePayloadBase64: selectedRow.imagePayloadBase64,
                note: saveNote,
                addedByName: currentUserDisplayName,
                addedByEmail: session?.user?.email ?? undefined,
                userId: currentUserId,
            });

            if (viewMode === "saved") await refreshSavedSnapshots();
            closeDetails();
        } catch (err) {
            const message = describeRayfinError(err, "save the snapshot");
            setPayloadError(message);
        } finally {
            setIsSaving(false);
        }
    }

    return (
        <main className="min-h-full bg-background">
            <section className="mx-auto max-w-[1400px] p-600">
                {viewMode === "live" ? (
                    <div className="mb-500 flex flex-wrap items-center justify-between gap-300 rounded-xl border bg-card p-400">
                        <div className="min-w-0 flex-1">
                            <p className="text-200 text-muted-foreground">Live snapshots from semantic model</p>
                            <p className="text-300 font-semibold text-foreground">{statusText}</p>
                            <p className="text-200 text-muted-foreground">Next refresh in {secondsUntilRefresh}s</p>
                            <p className="mt-200 text-200 text-muted-foreground">
                                Automatic refresh runs on the selected interval. Enable Freeze on a panel to keep that camera on its current image.
                            </p>
                            {hiddenCameraIdList.length > 0 ? (
                                <div className="mt-300 flex flex-wrap items-center gap-200 border-t border-border pt-200 text-200 text-muted-foreground">
                                    <span>Hidden cameras</span>
                                    {hiddenCameraIdList.map((cameraId) => (
                                        <button
                                            key={cameraId}
                                            type="button"
                                            onClick={() => setCameraHidden(cameraId, false)}
                                            className="inline-flex items-center gap-100 rounded-md border border-border bg-background px-200 py-100 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            title={`Show ${hiddenCameraNames[cameraId] ?? currentCameraNames.get(cameraId) ?? `Camera ${cameraId}`}`}
                                        >
                                            <Eye className="h-4 w-4" aria-hidden="true" />
                                            Show {hiddenCameraNames[cameraId] ?? currentCameraNames.get(cameraId) ?? `Camera ${cameraId}`}
                                        </button>
                                    ))}
                                    {hiddenCameraIdList.length > 1 ? (
                                        <button
                                            type="button"
                                            onClick={unhideAllCameras}
                                            className="rounded-md border border-border bg-background px-200 py-100 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        >
                                            Show all
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-300">
                            <label className="flex items-center gap-200 text-200 text-muted-foreground">
                                <span>Timezone</span>
                                <select
                                    value={timeZone}
                                    onChange={(event) => setTimeZone(event.target.value)}
                                    className="rounded-lg border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    {TIME_ZONE_OPTIONS.map((option) => (
                                        <option key={option.value} value={option.value}>{option.label}</option>
                                    ))}
                                </select>
                            </label>
                            <label className="flex items-center gap-200 text-200 text-muted-foreground">
                                <span>Refresh every</span>
                                <select
                                    value={refreshIntervalSeconds}
                                    onChange={(event) => {
                                        const seconds = Number(event.target.value);
                                        setRefreshIntervalSeconds(seconds);
                                        setNextRefreshAt(Date.now() + seconds * 1000);
                                        setSecondsUntilRefresh(seconds);
                                    }}
                                    className="rounded-lg border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                >
                                    {REFRESH_INTERVAL_OPTIONS.map((option) => (
                                        <option key={option.seconds} value={option.seconds}>{option.label}</option>
                                    ))}
                                </select>
                            </label>
                        </div>
                    </div>
                ) : (
                    <div className="mb-500 flex flex-wrap items-center justify-end gap-300 rounded-xl border bg-card p-400">
                        <label className="flex items-center gap-200 text-200 text-muted-foreground">
                            <span>Timezone</span>
                            <select
                                value={timeZone}
                                onChange={(event) => setTimeZone(event.target.value)}
                                className="rounded-lg border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                {TIME_ZONE_OPTIONS.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </label>
                    </div>
                )}

                {isLoading && rows.length === 0 ? (
                    viewMode === "live" ? (
                    <div className="rounded-xl border bg-card p-500 text-300 text-muted-foreground">
                        Loading the latest snapshot images...
                    </div>
                    ) : null
                ) : null}

                {error && viewMode === "live" ? (
                    <div className="rounded-xl border border-destructive bg-destructive/10 p-400 text-300 text-destructive">
                        {error.message}
                    </div>
                ) : null}

                {payloadError ? (
                    <div className="rounded-xl border border-destructive bg-destructive/10 p-400 text-300 text-destructive">
                        {payloadError}
                    </div>
                ) : null}

                {data?.status === "error" && viewMode === "live" ? (
                    <div className="rounded-xl border border-destructive bg-destructive/10 p-400 text-300 text-destructive">
                        {data.error.message}
                    </div>
                ) : null}

                {!isLoading && visibleRows.length === 0 && viewMode === "live" && rows.length === 0 ? (
                    <div className="rounded-xl border bg-card p-500 text-300 text-muted-foreground">
                        No snapshots are available yet.
                    </div>
                ) : null}

                {!isLoading && visibleRows.length === 0 && viewMode === "live" && rows.length > 0 ? (
                    <div className="rounded-xl border bg-card p-500 text-300 text-muted-foreground">
                        All available cameras are hidden. Use the controls above to show a camera again.
                    </div>
                ) : null}

                {visibleRows.length > 0 && viewMode === "live" ? (
                    <div className="grid grid-cols-1 gap-400 md:grid-cols-2 xl:grid-cols-3">
                        {visibleRows.map((row, index) => (
                            (() => {
                                const hasPendingFrozenUpdate = Boolean(pendingFrozenUpdates[row.cameraId]);

                                return (
                            <article
                                key={`${row.cameraId}-${row.receivedAtUtc}-${index}`}
                                className="overflow-hidden rounded-xl border bg-card"
                            >
                                <div className="flex flex-col gap-200 border-b border-border px-300 py-200">
                                    <p className="text-300 font-semibold text-foreground">{formatCameraName(row.cameraId, row.controlTopic)}</p>
                                    <div className="flex flex-wrap items-center gap-300">
                                        <button
                                            type="button"
                                            onClick={() => openDetails(row)}
                                            className="rounded-md border border-border bg-background px-200 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        >
                                            Details
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setShowDisplacementVisuals((current) => !current)}
                                            className="rounded-md border border-border bg-background px-200 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        >
                                            {showDisplacementVisuals ? "Hide displacement" : "Show displacement"}
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setCameraHidden(row.cameraId, true, formatCameraName(row.cameraId, row.controlTopic))}
                                            aria-label={`Hide ${formatCameraName(row.cameraId, row.controlTopic)}`}
                                            title={`Hide ${formatCameraName(row.cameraId, row.controlTopic)}`}
                                            className="inline-flex items-center rounded-md border border-border bg-background p-200 text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        >
                                            <EyeOff className="h-4 w-4" aria-hidden="true" />
                                            <span className="sr-only">Hide camera</span>
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => toggleFrozen(row.cameraId, !frozenCameraIds[row.cameraId])}
                                            aria-pressed={Boolean(frozenCameraIds[row.cameraId])}
                                            aria-label={frozenCameraIds[row.cameraId]
                                                ? `Unfreeze ${formatCameraName(row.cameraId, row.controlTopic)}`
                                                : `Freeze ${formatCameraName(row.cameraId, row.controlTopic)}`
                                            }
                                            title={frozenCameraIds[row.cameraId]
                                                ? `Unfreeze ${formatCameraName(row.cameraId, row.controlTopic)}`
                                                : `Freeze ${formatCameraName(row.cameraId, row.controlTopic)}`
                                            }
                                            className={hasPendingFrozenUpdate
                                                ? "inline-flex items-center gap-100 rounded-md border border-destructive/50 bg-destructive/10 px-200 py-100 text-200 font-semibold text-destructive hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                : frozenCameraIds[row.cameraId]
                                                    ? "inline-flex items-center gap-100 rounded-md border border-foreground bg-foreground px-200 py-100 text-200 font-semibold text-background hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                    : "inline-flex items-center gap-100 rounded-md border border-border bg-background px-200 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            }
                                        >
                                            <Snowflake className="h-4 w-4" aria-hidden="true" />
                                            <span className="sr-only">{frozenCameraIds[row.cameraId] ? "Unfreeze" : "Freeze"}</span>
                                        </button>
                                        {hasPendingFrozenUpdate ? (
                                            <span className="text-200 font-semibold text-destructive">Update ready, unfreeze to apply</span>
                                        ) : null}
                                    </div>
                                </div>
                                {payloadLooksTruncated(row) ? (
                                    <div className="flex h-[280px] w-full items-center justify-center bg-muted px-300 text-center text-200 text-muted-foreground">
                                        Image not rendered because the base64 payload length does not match the expected length.
                                    </div>
                                ) : (
                                    <button
                                        type="button"
                                        onClick={() => openDetails(row)}
                                        className="block w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                        aria-label={`Open details for ${formatCameraName(row.cameraId, row.controlTopic)}`}
                                        title="Open details"
                                    >
                                        <SnapshotImage
                                            base64={row.imagePayloadBase64}
                                            contentType={row.contentType}
                                            alt={`${formatCameraName(row.cameraId, row.controlTopic)} snapshot at ${formatDateTime(row.receivedAtUtc, timeZone)}`}
                                            className="h-[280px] w-full bg-muted object-contain transition-opacity hover:opacity-95"
                                        />
                                    </button>
                                )}
                                {payloadLooksTruncated(row) ? (
                                    <div className="border-t border-destructive/40 bg-destructive/10 px-300 py-200 text-200 text-destructive">
                                        Base64 payload appears truncated by the semantic model. Image render is unreliable.
                                    </div>
                                ) : null}
                                <div className="space-y-100 p-300 text-200">
                                    <p><span className="font-semibold">Received:</span> {formatDateTime(row.receivedAtUtc, timeZone)} {selectedTimeZoneLabel}</p>
                                    <p><span className="font-semibold">Image age:</span> {formatSnapshotAge(row.receivedAtUtc, panelNowMs)}</p>
                                    <p className="truncate"><span className="font-semibold">Source:</span> {row.sourceTopic || "-"}</p>
                                    {(() => {
                                        const universalNamespaceParts = row.controlTopic
                                            .split("/")
                                            .map((value) => value.trim())
                                            .filter((value) => value.length > 0);

                                        const [company, country, city, building, line, sensor] = [
                                            universalNamespaceParts[0] ?? "-",
                                            universalNamespaceParts[1] ?? "-",
                                            universalNamespaceParts[2] ?? "-",
                                            universalNamespaceParts[3] ?? "-",
                                            universalNamespaceParts[4] ?? "-",
                                            universalNamespaceParts[5] ?? "-",
                                        ];

                                        return (
                                            <div className="space-y-0 break-words leading-tight">
                                                <p className="mb-0"><span className="font-semibold">Universal Namespace</span></p>
                                                <p className="mb-0"><span className="font-semibold">Company:</span> {company}</p>
                                                <p className="mb-0"><span className="font-semibold">Country:</span> {country}</p>
                                                <p className="mb-0"><span className="font-semibold">City:</span> {city}</p>
                                                <p className="mb-0"><span className="font-semibold">Building:</span> {building}</p>
                                                <p className="mb-0"><span className="font-semibold">Line:</span> {line}</p>
                                                <p className="mb-0"><span className="font-semibold">Sensor:</span> {sensor}</p>
                                            </div>
                                        );
                                    })()}
                                    <p><span className="font-semibold">Image bytes:</span> {row.imagePayloadLength}</p>
                                    <p><span className="font-semibold">Chunk count:</span> {row.chunkCount}</p>
                                    {showDisplacementVisuals ? (() => {
                                        const threshold = row.peakToPeakDisplacementThreshold;
                                        const displacement = row.peakToPeakDisplacement;
                                        const scaleMax = Math.max(1, threshold ?? 0, displacement ?? 0);
                                        const exceedsThreshold = threshold != null
                                            && displacement != null
                                            && displacement > threshold;

                                        const currentPercent = toBarPercent(displacement, scaleMax);
                                        const thresholdPercent = toBarPercent(threshold, scaleMax);

                                        return (
                                            <div className="rounded-md border border-border bg-background/50 p-200">
                                                <p className="mb-100 font-semibold text-foreground">Displacement</p>

                                                <div className="mb-100">
                                                    <div className="flex h-36 flex-col items-center justify-center rounded-sm bg-muted/30 px-100 py-100">
                                                        <div className="relative mx-auto flex h-20 w-10 items-end rounded-sm bg-muted">
                                                            <div
                                                                className={exceedsThreshold ? "w-full rounded-sm bg-destructive" : "w-full rounded-sm bg-foreground"}
                                                                style={{ height: `${currentPercent}%` }}
                                                            />
                                                            {threshold != null ? (
                                                                <span
                                                                    className="pointer-events-none absolute left-0 right-0 border-t-2 border-muted-foreground"
                                                                    style={{ bottom: `${thresholdPercent}%` }}
                                                                    aria-hidden="true"
                                                                />
                                                            ) : null}
                                                        </div>
                                                        <p className="mt-100 text-center text-100 text-muted-foreground">Current / Threshold</p>
                                                        <p className={exceedsThreshold ? "text-center text-destructive" : "text-center text-foreground"}>
                                                            {formatDisplacement(displacement)} / {formatDisplacement(threshold)}
                                                        </p>
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })() : null}
                                    {showDisplacementVisuals ? (() => {
                                        const cameraEvents = recentEventsByCamera[row.cameraId] ?? [];
                                        const scaleMax = buildTimelineScaleMax(cameraEvents);
                                        const thresholdTracePath = buildThresholdTracePath(cameraEvents, scaleMax);

                                        return (
                                            <div className="rounded-md border border-border bg-background/50 p-200">
                                                <div className="mb-100 flex items-center justify-between gap-200">
                                                    <p className="font-semibold text-foreground">24H Device Timeline</p>
                                                    <p className="text-100 text-muted-foreground">{cameraEvents.length} events</p>
                                                </div>

                                                {recentEventsError ? (
                                                    <p className="mb-100 text-100 text-destructive">Timeline unavailable: {recentEventsError}</p>
                                                ) : null}

                                                <div className="relative h-24 overflow-hidden rounded-md border border-border bg-muted/30">
                                                    <svg className="pointer-events-none absolute inset-0 h-full w-full" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                                                        {thresholdTracePath ? (
                                                            <path
                                                                d={thresholdTracePath}
                                                                fill="none"
                                                                stroke="currentColor"
                                                                strokeDasharray="3 2"
                                                                className="text-foreground/70"
                                                                strokeWidth="1.5"
                                                            />
                                                        ) : null}
                                                    </svg>
                                                    <div className="absolute inset-x-0 bottom-0 border-t border-border/60" />
                                                    {cameraEvents.length === 0 ? (
                                                        <div className="absolute inset-0 flex items-center justify-center text-100 text-muted-foreground">
                                                            No events in the last 24 hours
                                                        </div>
                                                    ) : (
                                                        cameraEvents.map((eventRow, eventIndex) => {
                                                            const dotStyle = buildTimelineDotStyle(eventRow, cameraEvents, eventIndex, scaleMax);
                                                            const displacement = eventRow.peakToPeakDisplacement ?? 0;
                                                            const threshold = eventRow.peakToPeakDisplacementThreshold;

                                                            return (
                                                                <div
                                                                    key={`${eventRow.cameraId}-${eventRow.receivedAtUtc}-${eventIndex}`}
                                                                    className="group absolute"
                                                                    style={{ left: `${dotStyle.leftPercent}%`, bottom: `${dotStyle.bottomPercent}%`, transform: "translate(-50%, 50%)" }}
                                                                    title={`${formatDateTime(eventRow.receivedAtUtc, timeZone)} ${selectedTimeZoneLabel} • displacement ${formatDisplacement(eventRow.peakToPeakDisplacement)} • threshold ${formatDisplacement(threshold)}`}
                                                                >
                                                                    <span className={displacement >= (threshold ?? Number.POSITIVE_INFINITY)
                                                                        ? "block h-3 w-3 rounded-full bg-destructive shadow"
                                                                        : "block h-3 w-3 rounded-full bg-foreground shadow"
                                                                    } />
                                                                    <span className="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 rounded bg-background px-100 py-50 text-100 text-foreground opacity-0 shadow group-hover:opacity-100">
                                                                        {formatDisplacement(displacement)} / {formatDisplacement(threshold)}
                                                                    </span>
                                                                </div>
                                                            );
                                                        })
                                                    )}
                                                </div>
                                                <div className="mt-100 flex items-center justify-between text-100 text-muted-foreground">
                                                    <span>24h ago</span>
                                                    <span>Now</span>
                                                </div>
                                            </div>
                                        );
                                    })() : null}
                                    {showDisplacementVisuals ? (() => {
                                        const cameraEvents = recentEventsByCamera[row.cameraId] ?? [];
                                        const histogramBins = buildDisplacementHistogramBins(cameraEvents);

                                        return (
                                            <div className="rounded-md border border-border bg-background/50 p-200">
                                                <p className="mb-100 font-semibold text-foreground">Displacement Histogram</p>
                                                <div className="h-36 overflow-auto rounded-sm border border-border/50 bg-muted/20">
                                                    {histogramBins.length === 0 ? (
                                                        <div className="flex h-full items-center justify-center text-100 text-muted-foreground">No events</div>
                                                    ) : (
                                                        <table className="w-full table-fixed text-[11px] leading-tight">
                                                            <thead className="bg-muted/30 text-left text-muted-foreground">
                                                                <tr>
                                                                    <th className="px-100 py-[1px] font-semibold">Displacement (µm)</th>
                                                                    <th className="px-100 py-[1px] text-right font-semibold">Count</th>
                                                                </tr>
                                                            </thead>
                                                            <tbody>
                                                                {histogramBins.map((item) => (
                                                                    <tr key={`${row.cameraId}-hist-row-${item.label}`} className="border-t border-border/40">
                                                                        <td className="px-100 py-[1px] text-foreground">{item.label}</td>
                                                                        <td className="px-100 py-[1px] text-right text-foreground">{item.count}</td>
                                                                    </tr>
                                                                ))}
                                                            </tbody>
                                                        </table>
                                                    )}
                                                </div>
                                            </div>
                                        );
                                    })() : null}
                                    <p>
                                        <span className="font-semibold">Base64 length:</span> {row.encodedPayloadLength}
                                    </p>
                                    <p>
                                        <span className="font-semibold">Decoded bytes:</span> {row.decodedPayloadLength ?? "unavailable"}
                                    </p>
                                    <p className={row.payloadLengthMatches ? "text-foreground" : "text-destructive"}>
                                        <span className="font-semibold">Decoded byte check:</span> {row.payloadLengthMatches ? "match" : "mismatch"}
                                    </p>
                                </div>
                            </article>
                                );
                            })()
                        ))}
                    </div>
                ) : null}

                {viewMode === "saved" ? (
                <section>
                    <div className="mb-300 flex items-center justify-between">
                        <h2 className="text-400 font-semibold text-foreground">Saved Image Notes</h2>
                        {isSavedLoading ? (
                            <span className="text-200 text-muted-foreground">Loading saved items...</span>
                        ) : null}
                    </div>

                    <div className="mb-300 grid grid-cols-1 gap-300 rounded-xl border bg-card p-400 md:grid-cols-[minmax(0,1.5fr)_minmax(0,260px)]">
                        <label className="flex flex-col gap-100 text-200 text-muted-foreground">
                            <span className="font-semibold text-foreground">Search all logs</span>
                            <input
                                value={savedLogSearch}
                                onChange={(event) => {
                                    setSavedLogSearch(event.target.value);
                                    setSavedPage(1);
                                }}
                                placeholder="Search note, camera, source, control, author, date..."
                                className="rounded-lg border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                        </label>

                        <label className="flex flex-col gap-100 text-200 text-muted-foreground">
                            <span className="font-semibold text-foreground">Camera</span>
                            <select
                                value={savedLogCameraFilter}
                                onChange={(event) => {
                                    setSavedLogCameraFilter(event.target.value);
                                    setSavedPage(1);
                                }}
                                className="rounded-lg border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <option value="all">All cameras</option>
                                {savedCameraOptions.map((cameraId) => (
                                    <option key={cameraId} value={cameraId}>{savedCameraNames.get(cameraId) ?? `Camera ${cameraId}`}</option>
                                ))}
                            </select>
                        </label>

                        <fieldset className="flex flex-col gap-100 text-200 text-muted-foreground">
                            <legend className="font-semibold text-foreground">Items per page</legend>
                            <div className="inline-flex w-fit rounded-lg border border-border bg-background p-100" role="group" aria-label="Items per page">
                                {([5, 10, 15, 20, "all"] as const).map((pageSize) => {
                                    const isSelected = savedPageSize === pageSize;
                                    const label = pageSize === "all" ? "All" : String(pageSize);

                                    return (
                                        <button
                                            key={label}
                                            type="button"
                                            aria-pressed={isSelected}
                                            onClick={() => {
                                                setSavedPageSize(pageSize);
                                                setSavedPage(1);
                                            }}
                                            className={isSelected
                                                ? "min-w-10 rounded-md bg-foreground px-200 py-100 text-200 font-semibold text-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                : "min-w-10 rounded-md px-200 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            }
                                        >
                                            {label}
                                        </button>
                                    );
                                })}
                            </div>
                        </fieldset>
                    </div>

                    {savedError ? (
                        <div className="mb-300 rounded-xl border border-destructive bg-destructive/10 p-300 text-200 text-destructive">
                            {savedError}
                        </div>
                    ) : null}

                    {!isSavedLoading && !savedError && savedSnapshots.length === 0 ? (
                        <div className="rounded-xl border bg-card p-400 text-200 text-muted-foreground">
                            No saved images yet. Open a camera image and save it with your note.
                        </div>
                    ) : null}

                    {!isSavedLoading && savedSnapshots.length > 0 && filteredSavedSnapshots.length === 0 ? (
                        <div className="rounded-xl border bg-card p-400 text-200 text-muted-foreground">
                            No logs match the current filters.
                        </div>
                    ) : null}

                    {filteredSavedSnapshots.length > 0 ? (
                        <div className="space-y-400">
                    {paginatedSavedSnapshots.map((item) => (
                                <article key={item.id} className="rounded-xl border bg-card p-300">
                                    <div className="grid grid-cols-1 gap-300 lg:grid-cols-[minmax(0,380px)_1fr]">
                                        <button
                                            type="button"
                                            onClick={() => openSavedDetails(item)}
                                            className="block w-full cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            aria-label={`Open saved details for ${formatCameraName(item.cameraId, item.controlTopic)}`}
                                            title="Open saved details"
                                        >
                                            <SnapshotImage
                                                base64={item.imagePayloadBase64}
                                                contentType={item.contentType}
                                                alt={`Saved ${formatCameraName(item.cameraId, item.controlTopic)} snapshot`}
                                                className="h-[260px] w-full rounded-md bg-muted object-contain transition-opacity hover:opacity-95"
                                            />
                                        </button>
                                        <div className="space-y-100 text-200 text-foreground">
                                            {item.payloadError ? (
                                                <SavedSnapshotIntegrityNotice message={item.payloadError} />
                                            ) : null}
                                            <p><span className="font-semibold">Camera:</span> {formatCameraName(item.cameraId, item.controlTopic)}</p>
                                            <p className="break-words"><span className="font-semibold">Universal Namespace:</span> {item.universalNamespace || "-"}</p>
                                            <p><span className="font-semibold">Captured:</span> {formatDateTime(item.receivedAtUtc, timeZone)} {selectedTimeZoneLabel}</p>
                                            <p><span className="font-semibold">Displacement:</span> {formatDisplacement(item.peakToPeakDisplacement)}</p>
                                            <p><span className="font-semibold">Threshold:</span> {formatDisplacement(item.peakToPeakDisplacementThreshold)}</p>
                                            <p><span className="font-semibold">Added by:</span> {item.addedByName || "Unknown"}</p>
                                            <p><span className="font-semibold">Added at:</span> {formatDateTime(item.addedAt, timeZone)} {selectedTimeZoneLabel}</p>
                                            <div className="mt-200 rounded-md border border-border bg-muted/40 p-300">
                                                <p className="text-100 font-semibold uppercase tracking-wide text-muted-foreground">Note</p>
                                                <p className="mt-100 text-300 leading-relaxed text-foreground">
                                                    {item.note || "-"}
                                                </p>
                                            </div>
                                            <div className="flex flex-wrap gap-200 pt-200">
                                                <button
                                                    type="button"
                                                    onClick={() => openSavedDetails(item)}
                                                    className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                >
                                                    Details (read-only)
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        const errorMessage = downloadSnapshotImage({
                                                            cameraId: item.cameraId,
                                                            receivedAtUtc: item.receivedAtUtc,
                                                            contentType: item.contentType,
                                                            imagePayloadBase64: item.imagePayloadBase64,
                                                        });
                                                        if (errorMessage) setPayloadError(errorMessage);
                                                    }}
                                                    className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                >
                                                    Download Image
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => void handleDeleteSavedSnapshot(item)}
                                                    className="inline-flex items-center gap-100 rounded-md border border-destructive/40 bg-destructive/10 px-300 py-100 text-200 font-semibold text-destructive hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                >
                                                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                                                    Delete
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                </article>
                            ))}
                        </div>
                    ) : null}

                        {filteredSavedSnapshots.length > 0 ? (
                            <div className="mt-400 flex flex-wrap items-center justify-between gap-300 rounded-xl border bg-card p-300">
                                <p className="text-200 text-muted-foreground">
                                    Showing {((currentSavedPage - 1) * (savedPageSize === "all" ? filteredSavedSnapshots.length : savedPageSize)) + 1}
                                    - {Math.min(currentSavedPage * (savedPageSize === "all" ? filteredSavedSnapshots.length : savedPageSize), filteredSavedSnapshots.length)}
                                    of {filteredSavedSnapshots.length}
                                </p>
                                <div className="flex items-center gap-200">
                                    <button
                                        type="button"
                                        disabled={currentSavedPage <= 1}
                                        onClick={() => setSavedPage((page) => Math.max(1, page - 1))}
                                        className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        Previous
                                    </button>
                                    <span className="text-200 text-muted-foreground">Page {currentSavedPage} of {savedPageCount}</span>
                                    <button
                                        type="button"
                                        disabled={currentSavedPage >= savedPageCount}
                                        onClick={() => setSavedPage((page) => Math.min(savedPageCount, page + 1))}
                                        className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        Next
                                    </button>
                                </div>
                            </div>
                        ) : null}
                </section>
                ) : null}

                {viewMode === "live" ? (
                    null
                ) : null}
            </section>

            {selectedRow ? (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-400">
                    <div className="max-h-[95vh] w-full max-w-[1200px] overflow-auto rounded-xl border bg-card p-400">
                        {pendingFrozenUpdates[selectedRow.cameraId] ? (
                            <div className="mb-300 rounded-md border border-amber-400 bg-amber-100/50 p-300 text-200 text-amber-900">
                                A newer image is available. This page will refresh when you return to the main page.
                            </div>
                        ) : null}

                        <div className="mb-300 flex items-center justify-between">
                            <h2 className="text-400 font-semibold text-foreground">
                                {formatCameraName(selectedRow.cameraId, selectedRow.controlTopic)} - {formatDateTime(selectedRow.receivedAtUtc, timeZone)} {selectedTimeZoneLabel}
                            </h2>
                            <button
                                type="button"
                                onClick={closeDetails}
                                className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                Close
                            </button>
                        </div>

                        {payloadLooksTruncated(selectedRow) ? (
                            <div className="mb-300 rounded-md border border-destructive bg-destructive/10 p-300 text-200 text-destructive">
                                This payload is incomplete, so it cannot be reliably previewed or saved.
                            </div>
                        ) : (
                            <SnapshotImage
                                base64={selectedRow.imagePayloadBase64}
                                contentType={selectedRow.contentType}
                                alt={`${formatCameraName(selectedRow.cameraId, selectedRow.controlTopic)} detail view`}
                                className="mb-300 h-[68vh] w-full rounded-md bg-muted object-contain"
                            />
                        )}

                        <div className="text-200 text-muted-foreground">
                            <p><span className="font-semibold text-foreground">Added by:</span> {currentUserDisplayName}</p>
                            <p>Download the selected image or save it with notes.</p>
                        </div>

                        <label className="mt-300 flex flex-col gap-100 text-200 text-foreground">
                            <span className="font-semibold">Notes</span>
                            <textarea
                                value={saveNote}
                                onChange={(event) => setSaveNote(event.target.value)}
                                placeholder="Add your notes for this image"
                                className="min-h-[120px] rounded-md border border-border bg-background px-300 py-200 text-200 text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            />
                        </label>

                        <div className="mt-300 flex flex-wrap gap-200">
                            <button
                                type="button"
                                onClick={handleDownloadSelected}
                                className="rounded-md border border-border bg-background px-300 py-200 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                Download Selected Image
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleSaveSelected()}
                                disabled={isSaving || payloadLooksTruncated(selectedRow)}
                                className="rounded-md border border-border bg-foreground px-300 py-200 text-200 font-semibold text-background disabled:opacity-60"
                            >
                                {isSaving ? "Saving..." : "Save To Notes List"}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}

            {selectedSavedSnapshot ? (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-400">
                    <div className="max-h-[95vh] w-full max-w-[1200px] overflow-auto rounded-xl border bg-card p-400">
                        <div className="mb-300 flex items-center justify-between">
                            <h2 className="text-400 font-semibold text-foreground">
                                {formatCameraName(selectedSavedSnapshot.cameraId, selectedSavedSnapshot.controlTopic)} - {formatDateTime(selectedSavedSnapshot.receivedAtUtc, timeZone)} {selectedTimeZoneLabel}
                            </h2>
                            <button
                                type="button"
                                onClick={closeSavedDetails}
                                className="rounded-md border border-border bg-background px-300 py-100 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                Close
                            </button>
                        </div>

                        <SnapshotImage
                            base64={selectedSavedSnapshot.imagePayloadBase64}
                            contentType={selectedSavedSnapshot.contentType}
                            alt={`Saved ${formatCameraName(selectedSavedSnapshot.cameraId, selectedSavedSnapshot.controlTopic)} detail view`}
                            className="mb-300 h-[68vh] w-full rounded-md bg-muted object-contain"
                        />

                        {selectedSavedSnapshot.payloadError ? (
                            <SavedSnapshotIntegrityNotice message={selectedSavedSnapshot.payloadError} />
                        ) : null}

                        <div className="space-y-100 text-200 text-foreground">
                            <p><span className="font-semibold">Camera:</span> {formatCameraName(selectedSavedSnapshot.cameraId, selectedSavedSnapshot.controlTopic)}</p>
                            <p className="break-words"><span className="font-semibold">Universal Namespace:</span> {selectedSavedSnapshot.universalNamespace || "-"}</p>
                            <p><span className="font-semibold">Captured:</span> {formatDateTime(selectedSavedSnapshot.receivedAtUtc, timeZone)} {selectedTimeZoneLabel}</p>
                            <p><span className="font-semibold">Displacement:</span> {formatDisplacement(selectedSavedSnapshot.peakToPeakDisplacement)}</p>
                            <p><span className="font-semibold">Threshold:</span> {formatDisplacement(selectedSavedSnapshot.peakToPeakDisplacementThreshold)}</p>
                            <p><span className="font-semibold">Added by:</span> {selectedSavedSnapshot.addedByName || "Unknown"}</p>
                            <p><span className="font-semibold">Added at:</span> {formatDateTime(selectedSavedSnapshot.addedAt, timeZone)} {selectedTimeZoneLabel}</p>
                            <p><span className="font-semibold">Source:</span> {selectedSavedSnapshot.sourceTopic || "-"}</p>
                            <p><span className="font-semibold">Control:</span> {selectedSavedSnapshot.controlTopic || "-"}</p>
                            <p><span className="font-semibold">Content type:</span> {selectedSavedSnapshot.contentType || "-"}</p>
                        </div>

                        <label className="mt-300 flex flex-col gap-100 text-200 text-foreground">
                            <span className="font-semibold">Notes (read-only)</span>
                            <textarea
                                value={selectedSavedSnapshot.note || ""}
                                readOnly
                                className="min-h-[120px] rounded-md border border-border bg-background px-300 py-200 text-200 text-foreground"
                            />
                        </label>

                        <div className="mt-300 flex flex-wrap gap-200">
                            <button
                                type="button"
                                onClick={handleDownloadSavedSelected}
                                className="rounded-md border border-border bg-background px-300 py-200 text-200 font-semibold text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                Download Selected Image
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleDeleteSavedSnapshot(selectedSavedSnapshot)}
                                className="inline-flex items-center gap-100 rounded-md border border-destructive/40 bg-destructive/10 px-300 py-200 text-200 font-semibold text-destructive hover:bg-destructive/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                            >
                                <Trash2 className="h-4 w-4" aria-hidden="true" />
                                Delete Saved Image
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </main>
    );
}
