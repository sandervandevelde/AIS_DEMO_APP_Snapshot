import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AppProposalRecord } from "@/services/app-proposals.service";

vi.mock("@/hooks/auth.context", () => ({
    useAuth: () => ({ session: { user: { id: "user-1", email: "reviewer@example.test" } } }),
}));
vi.mock("@/services/app-proposals.service", () => ({
    listAppProposals: vi.fn(),
    createAppProposal: vi.fn(),
    completeAppProposal: vi.fn(),
    undoCompleteAppProposal: vi.fn(),
    declineAppProposal: vi.fn(),
    undoDeclineAppProposal: vi.fn(),
    deleteAppProposal: vi.fn(),
    implementAppProposal: vi.fn(),
    undoImplementAppProposal: vi.fn(),
}));

import { AppProposals } from "./app-proposals.component";
import {
    deleteAppProposal, implementAppProposal, listAppProposals, undoImplementAppProposal,
} from "@/services/app-proposals.service";

function proposal(index: number, overrides: Partial<AppProposalRecord> = {}): AppProposalRecord {
    return {
        id: `proposal-${index}`,
        priority: "medium",
        title: `Proposal ${index}`,
        description: "Improve the monitoring workflow",
        proposedAt: "2026-10-06T08:00:00Z",
        proposedByName: "Proposer",
        completed: false,
        declined: false,
        implemented: false,
        ...overrides,
    };
}

beforeEach(() => vi.resetAllMocks());
afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
});

describe("proposal controls", () => {
    it("shows implemented proposals by default and supports hiding, revealing, and searching their audit", async () => {
        vi.mocked(listAppProposals).mockResolvedValue([
            proposal(1, { completed: true, implemented: true, implementedByName: "Delivery reviewer" }),
            proposal(2, { completed: true }),
            proposal(3),
            proposal(4, { declined: true }),
        ]);
        render(<AppProposals />);
        await screen.findByRole("heading", { name: "Proposal 1" });
        expect(screen.getAllByRole("button", { name: "Mark Implemented" })).toHaveLength(1);
        expect(screen.getAllByRole("button", { name: "Undo Implementation" })).toHaveLength(1);

        fireEvent.click(screen.getByRole("checkbox", { name: "Hide implemented proposals" }));
        expect(screen.queryByRole("heading", { name: "Proposal 1" })).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole("checkbox", { name: "Hide implemented proposals" }));
        expect(screen.getByRole("heading", { name: "Proposal 1" })).toBeVisible();
        fireEvent.change(screen.getByRole("textbox", { name: "Search all fields" }), {
            target: { value: "Delivery reviewer" },
        });
        expect(screen.getAllByRole("article")).toHaveLength(1);
        expect(screen.getByRole("heading", { name: "Proposal 1" })).toBeVisible();
    });

    it("pages results, resets when filtering or resizing, and supports All", async () => {
        vi.mocked(listAppProposals).mockResolvedValue(
            Array.from({ length: 11 }, (_, i) => proposal(i + 1)),
        );
        render(<AppProposals />);
        await screen.findByText("Page 1 of 3");
        expect(screen.getAllByRole("article")).toHaveLength(5);
        expect(screen.getByRole("button", { name: "Previous" })).toBeDisabled();
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
        expect(screen.getByText("Page 2 of 3")).toBeVisible();
        expect(screen.getByRole("heading", { name: "Proposal 6" })).toBeVisible();
        fireEvent.change(screen.getByRole("textbox", { name: "Search all fields" }), {
            target: { value: "Proposal 11" },
        });
        expect(screen.getByText("Page 1 of 1")).toBeVisible();
        expect(screen.getAllByRole("article")).toHaveLength(1);
        fireEvent.change(screen.getByRole("textbox", { name: "Search all fields" }), { target: { value: "" } });
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
        fireEvent.click(screen.getByRole("button", { name: "10" }));
        expect(screen.getByText("Page 1 of 2")).toBeVisible();
        expect(screen.getAllByRole("article")).toHaveLength(10);
        fireEvent.click(screen.getByRole("button", { name: "All" }));
        expect(screen.getAllByRole("article")).toHaveLength(11);
        expect(screen.getByRole("button", { name: "Next" })).toBeDisabled();
        expect(screen.getAllByRole("button", { pressed: true })).toHaveLength(1);
    });

    it("clamps the current page after its last proposal is deleted", async () => {
        const items = Array.from({ length: 6 }, (_, i) => proposal(i + 1));
        vi.mocked(listAppProposals).mockResolvedValueOnce(items).mockResolvedValue(items.slice(0, 5));
        vi.spyOn(window, "confirm").mockReturnValue(true);
        render(<AppProposals />);
        await screen.findByText("Page 1 of 2");
        fireEvent.click(screen.getByRole("button", { name: "Next" }));
        fireEvent.click(screen.getByRole("button", { name: "Delete" }));
        await screen.findByText("Page 1 of 1");
        expect(deleteAppProposal).toHaveBeenCalledWith({ id: "proposal-6", userId: "user-1" });
        expect(screen.getAllByRole("article")).toHaveLength(5);
    });

    it("marks an approved proposal implemented and undoes it after refreshing", async () => {
        const approved = proposal(1, { completed: true });
        vi.mocked(listAppProposals)
            .mockResolvedValueOnce([approved])
            .mockResolvedValueOnce([{ ...approved, implemented: true }])
            .mockResolvedValueOnce([approved]);
        render(<AppProposals />);
        fireEvent.click(await screen.findByRole("button", { name: "Mark Implemented" }));
        fireEvent.click(await screen.findByRole("button", { name: "Undo Implementation" }));
        await screen.findByRole("button", { name: "Mark Implemented" });
        expect(implementAppProposal).toHaveBeenCalledWith({
            id: "proposal-1", userId: "user-1",
            implementedByName: "reviewer@example.test", implementedByEmail: "reviewer@example.test",
        });
        expect(undoImplementAppProposal).toHaveBeenCalledWith({ id: "proposal-1", userId: "user-1" });
    });

    it("keeps the previous state and displays an implementation failure", async () => {
        vi.mocked(listAppProposals).mockResolvedValue([proposal(1, { completed: true })]);
        vi.mocked(implementAppProposal).mockRejectedValue(new Error("Approval changed; refresh and try again."));
        render(<AppProposals />);
        fireEvent.click(await screen.findByRole("button", { name: "Mark Implemented" }));
        await waitFor(() => expect(screen.getByText(/Approval changed/)).toBeVisible());
        expect(within(screen.getByRole("article")).queryByText("Implemented", { exact: true })).not.toBeInTheDocument();
    });
});
