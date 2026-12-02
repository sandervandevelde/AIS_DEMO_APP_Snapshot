import { afterEach, describe, expect, it, vi } from "vitest";

const { readPage, readApproval, selectedFields, update, filter, cursors } = vi.hoisted(() => ({
    readPage: vi.fn(),
    readApproval: vi.fn(),
    selectedFields: vi.fn(),
    update: vi.fn(),
    filter: vi.fn(),
    cursors: vi.fn(),
}));

vi.mock("@/lib/rayfin-client", () => ({
    getRayfinClient: () => ({
        data: {
            AppProposalEntry: {
                select: (fields: string[]) => {
                    selectedFields(fields);
                    return {
                    where: (value: unknown) => {
                        filter(value);
                        return {
                            first: () => ({ execute: readApproval }),
                            orderBy: () => ({
                                first: () => {
                                    const builder = (cursor?: string) => ({
                                        after(value: string) {
                                            cursors(value);
                                            return builder(value);
                                        },
                                        executePaginated: () => readPage(cursor),
                                    });
                                    return builder();
                                },
                            }),
                        };
                    },
                    };
                },
                update,
            },
        },
    }),
}));

import {
    declineAppProposal,
    implementAppProposal,
    listAppProposals,
    undoCompleteAppProposal,
    undoImplementAppProposal,
} from "./app-proposals.service";

afterEach(() => vi.resetAllMocks());

describe("proposal persistence", () => {
    it("reads every page and treats legacy null implementation fields as not implemented", async () => {
        readPage.mockResolvedValueOnce({
            items: [{ id: "proposal-1", completed: true, implemented: null }],
            hasNextPage: true,
            endCursor: "next",
        }).mockResolvedValueOnce({
            items: [{
                id: "proposal-2",
                completed: true,
                implemented: true,
                implementedAt: "2026-10-06T09:00:00Z",
                implementedByName: "Reviewer",
            }],
            hasNextPage: false,
        });

        const result = await listAppProposals("user-1");

        expect(result).toHaveLength(2);
        expect(result[0].implemented).toBe(false);
        expect(result[1]).toMatchObject({ implemented: true, implementedByName: "Reviewer" });
        expect(filter).toHaveBeenCalledWith({ user_id: { eq: "user-1" } });
        expect(readPage).toHaveBeenNthCalledWith(2, "next");
    });

    it.each([undefined, "repeat"])("rejects a missing or repeated pagination cursor (%s)", async (cursor) => {
        readPage.mockResolvedValue({ items: [], hasNextPage: true, endCursor: cursor });
        await expect(listAppProposals("user-1")).rejects.toThrow("invalid pagination cursor");
        expect(readPage.mock.calls.length).toBeLessThanOrEqual(2);
    });

    it("records implementation audit details only for an approved proposal", async () => {
        readApproval.mockResolvedValue([{ completed: true, declined: false }]);
        await implementAppProposal({
            id: "proposal-1",
            userId: "user-1",
            implementedByName: " Reviewer ",
            implementedByEmail: "reviewer@example.test",
        });
        expect(selectedFields).toHaveBeenCalledWith(["completed", "declined"]);
        expect(filter).toHaveBeenCalledWith({ id: { eq: "proposal-1" }, user_id: { eq: "user-1" } });
        expect(update).toHaveBeenCalledWith({ id: "proposal-1" }, {
            implemented: true,
            implementedAt: expect.any(Date),
            implementedByName: "Reviewer",
            implementedByEmail: "reviewer@example.test",
        });
    });

    it.each([null, { completed: false }, { completed: true, declined: true }])(
        "rejects implementation if approval is absent or invalid (%j)",
        async (proposal) => {
            readApproval.mockResolvedValue(proposal ? [proposal] : []);
            await expect(implementAppProposal({
                id: "proposal-1", userId: "user-1", implementedByName: "Reviewer",
            })).rejects.toThrow("Only approved proposals");
            expect(update).not.toHaveBeenCalled();
        },
    );

    it("clears implementation audit on undo, reopening, or decline", async () => {
        await undoImplementAppProposal({ id: "proposal-1", userId: "user-1" });
        await undoCompleteAppProposal({ id: "proposal-1", userId: "user-1" });
        await declineAppProposal({ id: "proposal-1", userId: "user-1", declinedByName: "Reviewer" });
        for (const [, changes] of update.mock.calls) {
            expect(changes).toMatchObject({
                implemented: false, implementedAt: null, implementedByName: null, implementedByEmail: null,
            });
        }
        expect(update.mock.calls[0][1]).not.toHaveProperty("completed");
        expect(update.mock.calls[1][1]).toMatchObject({ completed: false });
    });
});
