import { getRayfinClient } from "@/lib/rayfin-client";

export interface CreateAppProposalInput {
    priority: "low" | "medium" | "high";
    title: string;
    description: string;
    proposedByName: string;
    proposedByEmail?: string;
    userId: string;
}

export interface AppProposalRecord {
    id: string;
    priority: "low" | "medium" | "high";
    title: string;
    description: string;
    proposedAt: string;
    proposedByName: string;
    proposedByEmail?: string;
    completed: boolean;
    completedAt?: string;
    completedByName?: string;
    completedByEmail?: string;
    declined: boolean;
    declinedAt?: string;
    declinedByName?: string;
    declinedByEmail?: string;
    implemented: boolean;
    implementedAt?: string;
    implementedByName?: string;
    implementedByEmail?: string;
}

export interface CompleteAppProposalInput {
    id: string;
    completedByName: string;
    completedByEmail?: string;
    userId: string;
}

export interface UndoCompleteAppProposalInput {
    id: string;
    userId: string;
}

export interface DeclineAppProposalInput {
    id: string;
    declinedByName: string;
    declinedByEmail?: string;
    userId: string;
}

export interface DeleteAppProposalInput {
    id: string;
    userId: string;
}

export interface ImplementAppProposalInput {
    id: string;
    implementedByName: string;
    implementedByEmail?: string;
    userId: string;
}

const notImplemented = {
    implemented: false,
    implementedAt: null,
    implementedByName: null,
    implementedByEmail: null,
};

function normalizeText(value: unknown): string {
    return String(value ?? "").trim();
}

export async function listAppProposals(userId: string): Promise<AppProposalRecord[]> {
    const client = getRayfinClient();
    let query = client.data.AppProposalEntry
        .select([
            "id",
            "priority",
            "title",
            "description",
            "proposedAt",
            "proposedByName",
            "proposedByEmail",
            "completed",
            "completedAt",
            "completedByName",
            "completedByEmail",
            "declined",
            "declinedAt",
            "declinedByName",
            "declinedByEmail",
            "implemented",
            "implementedAt",
            "implementedByName",
            "implementedByEmail",
        ])
        .where({ user_id: { eq: userId } })
        .orderBy({ completed: "asc", priority: "desc", proposedAt: "desc", id: "asc" })
        .first(100);

    const entries: Record<string, unknown>[] = [];
    const seenCursors = new Set<string>();
    while (true) {
        const page = await query.executePaginated();
        entries.push(...page.items);
        if (!page.hasNextPage) break;
        if (!page.endCursor || seenCursors.has(page.endCursor)) {
            throw new Error("Could not load all proposals: invalid pagination cursor.");
        }
        seenCursors.add(page.endCursor);
        query = query.after(page.endCursor);
    }

    return entries.map((entry) => ({
        id: String(entry.id),
        priority: (entry.priority as "low" | "medium" | "high" | undefined) ?? "medium",
        title: String(entry.title ?? ""),
        description: String(entry.description ?? ""),
        proposedAt: String(entry.proposedAt ?? ""),
        proposedByName: String(entry.proposedByName ?? ""),
        proposedByEmail: entry.proposedByEmail ? String(entry.proposedByEmail) : undefined,
        completed: Boolean(entry.completed),
        completedAt: entry.completedAt ? String(entry.completedAt) : undefined,
        completedByName: entry.completedByName ? String(entry.completedByName) : undefined,
        completedByEmail: entry.completedByEmail ? String(entry.completedByEmail) : undefined,
        declined: Boolean(entry.declined),
        declinedAt: entry.declinedAt ? String(entry.declinedAt) : undefined,
        declinedByName: entry.declinedByName ? String(entry.declinedByName) : undefined,
        declinedByEmail: entry.declinedByEmail ? String(entry.declinedByEmail) : undefined,
        implemented: Boolean(entry.implemented),
        implementedAt: entry.implementedAt ? String(entry.implementedAt) : undefined,
        implementedByName: entry.implementedByName ? String(entry.implementedByName) : undefined,
        implementedByEmail: entry.implementedByEmail ? String(entry.implementedByEmail) : undefined,
    } satisfies AppProposalRecord));
}

export async function createAppProposal(input: CreateAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.create({
        priority: input.priority,
        title: normalizeText(input.title),
        description: normalizeText(input.description),
        proposedAt: new Date(),
        proposedByName: normalizeText(input.proposedByName),
        proposedByEmail: input.proposedByEmail || null,
        completed: false,
        completedAt: null,
        completedByName: null,
        completedByEmail: null,
        declined: false,
        declinedAt: null,
        declinedByName: null,
        declinedByEmail: null,
        user_id: input.userId,
        ...notImplemented,
    });
}

export async function completeAppProposal(input: CompleteAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.update(
        { id: input.id },
        {
            completed: true,
            completedAt: new Date(),
            completedByName: normalizeText(input.completedByName),
            completedByEmail: input.completedByEmail || null,
            declined: false,
            declinedAt: null,
            declinedByName: null,
            declinedByEmail: null,
        },
    );
}

export async function undoCompleteAppProposal(input: UndoCompleteAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.update(
        { id: input.id },
        {
            ...notImplemented,
            completed: false,
            completedAt: null,
            completedByName: null,
            completedByEmail: null,
            declined: false,
            declinedAt: null,
            declinedByName: null,
            declinedByEmail: null,
        },
    );
}

export async function declineAppProposal(input: DeclineAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.update(
        { id: input.id },
        {
            ...notImplemented,
            completed: false,
            completedAt: null,
            completedByName: null,
            completedByEmail: null,
            declined: true,
            declinedAt: new Date(),
            declinedByName: normalizeText(input.declinedByName),
            declinedByEmail: input.declinedByEmail || null,
        },
    );
}

export async function undoDeclineAppProposal(input: UndoCompleteAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.update(
        { id: input.id },
        {
            declined: false,
            declinedAt: null,
            declinedByName: null,
            declinedByEmail: null,
        },
    );
}

export async function deleteAppProposal(input: DeleteAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    await client.data.AppProposalEntry.delete({ id: input.id });
}

export async function implementAppProposal(input: ImplementAppProposalInput): Promise<void> {
    const client = getRayfinClient();
    const [proposal] = await client.data.AppProposalEntry
        .select(["completed", "declined"])
        .where({ id: { eq: input.id }, user_id: { eq: input.userId } })
        .first(1)
        .execute();
    if (!proposal || !proposal.completed || proposal.declined) {
        throw new Error("Only approved proposals can be marked as implemented. Refresh the list and try again.");
    }
    await client.data.AppProposalEntry.update(
        { id: input.id },
        {
            implemented: true,
            implementedAt: new Date(),
            implementedByName: normalizeText(input.implementedByName),
            implementedByEmail: input.implementedByEmail || null,
        },
    );
}

export async function undoImplementAppProposal(input: UndoCompleteAppProposalInput): Promise<void> {
    await getRayfinClient().data.AppProposalEntry.update({ id: input.id }, notImplemented);
}
