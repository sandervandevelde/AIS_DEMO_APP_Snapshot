import { afterEach, describe, expect, it, vi } from "vitest";

const { entriesQuery, chunksQuery, chunkFilters } = vi.hoisted(() => ({
    entriesQuery: vi.fn(),
    chunksQuery: vi.fn(),
    chunkFilters: vi.fn(),
}));

vi.mock("@/lib/rayfin-client", () => ({
    getRayfinClient: () => ({
        data: {
            SavedSnapshotEntry: {
                select: () => ({
                    where: () => ({
                        orderBy: () => ({ execute: entriesQuery }),
                    }),
                }),
            },
            SavedSnapshotChunk: {
                select: () => ({
                    where: (filter: unknown) => {
                        chunkFilters(filter);
                        return {
                            orderBy: () => ({
                                first: () => {
                                    let cursor: string | undefined;
                                    return {
                                        after(value: string) {
                                            cursor = value;
                                            return this;
                                        },
                                        executePaginated: () => chunksQuery(filter, cursor),
                                    };
                                },
                            }),
                        };
                    },
                }),
            },
        },
    }),
}));

import { listSavedSnapshots } from "./saved-snapshot.service";

afterEach(() => vi.resetAllMocks());

describe("saved snapshot loading", () => {
    it("fetches and reassembles paginated chunks for the current user", async () => {
        entriesQuery.mockResolvedValue([{ id: "snapshot-1", imagePayloadLength: 5 }]);
        chunksQuery
            .mockResolvedValueOnce({
                items: [{ chunkIndex: 0, chunkBase64: "aGVs" }],
                hasNextPage: true,
                endCursor: "page-2",
            })
            .mockResolvedValueOnce({
                items: [{ chunkIndex: 1, chunkBase64: "bG8=" }],
                hasNextPage: false,
            });

        const snapshots = await listSavedSnapshots("user-1");

        expect(snapshots[0].imagePayloadBase64).toBe("aGVsbG8=");
        expect(snapshots[0].payloadError).toBeUndefined();
        expect(chunksQuery).toHaveBeenCalledTimes(2);
        expect(chunksQuery).toHaveBeenNthCalledWith(2, expect.anything(), "page-2");
        expect(chunkFilters).toHaveBeenCalledWith({
            user_id: { eq: "user-1" },
            savedSnapshotEntry_id: { eq: "snapshot-1" },
        });
    });

    it("rejects a missing cursor rather than silently truncating data", async () => {
        entriesQuery.mockResolvedValue([{ id: "snapshot-1", imagePayloadLength: 5 }]);
        chunksQuery.mockResolvedValue({ items: [], hasNextPage: true });
        await expect(listSavedSnapshots("user-1")).rejects.toThrow("invalid pagination cursor");
    });

    it("stops scheduling chunk reads when the view is cancelled", async () => {
        const controller = new AbortController();
        entriesQuery.mockResolvedValue([
            { id: "snapshot-1", imagePayloadLength: 5 },
            { id: "snapshot-2", imagePayloadLength: 5 },
            { id: "snapshot-3", imagePayloadLength: 5 },
        ]);
        let release!: () => void;
        const pending = new Promise<void>((resolve) => { release = resolve; });
        chunksQuery.mockImplementation(async () => {
            await pending;
            return { items: [], hasNextPage: false };
        });
        const result = listSavedSnapshots("user-1", controller.signal);
        const rejection = expect(result).rejects.toMatchObject({ name: "AbortError" });
        await vi.waitFor(() => expect(chunksQuery).toHaveBeenCalledTimes(2));
        controller.abort();
        release();
        await rejection;
        expect(chunksQuery).toHaveBeenCalledTimes(2);
    });
});
