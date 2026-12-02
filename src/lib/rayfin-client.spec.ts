import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkError } from "@microsoft/rayfin-lib";

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
});

describe("Rayfin connection", () => {
    it("uses deployed runtime configuration instead of build-time coordinates", async () => {
        vi.stubEnv("VITE_RAYFIN_API_URL", "https://old.example");
        vi.stubEnv("VITE_RAYFIN_PUBLISHABLE_KEY", "pk-old");
        vi.stubEnv("VITE_FABRIC_WORKSPACE_ID", "old-workspace");
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({
            apiUrl: "https://new.example/backend/",
            publishableKey: "pk-new",
            workspaceId: "new-workspace",
            itemId: "new-item",
            portalUrl: "https://fabric.example",
        }), { headers: { "content-type": "application/json" } })));

        const { initializeRayfinClient, getRayfinClient } = await import("./rayfin-client");
        const client = await initializeRayfinClient();
        expect(client.runtimeConfig?.apiUrl).toBe("https://new.example/backend/");
        expect(client.runtimeConfig?.workspaceId).toBe("new-workspace");
        expect(client.runtimeConfig?.itemId).toBe("new-item");
        expect(getRayfinClient()).toBe(client);
    });

    it("uses development settings when runtime configuration is absent", async () => {
        vi.stubEnv("VITE_RAYFIN_API_URL", "https://dev.example");
        vi.stubEnv("VITE_RAYFIN_PUBLISHABLE_KEY", "pk-dev");
        vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("", { status: 404 })));
        const { initializeRayfinClient } = await import("./rayfin-client");
        const client = await initializeRayfinClient();
        expect(client.runtimeConfig?.apiUrl).toBe("https://dev.example");
    });

    it("does not hide runtime configuration fetch failures", async () => {
        vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
        const { initializeRayfinClient } = await import("./rayfin-client");
        await expect(initializeRayfinClient()).rejects.toThrow("Failed to load Rayfin config");
    });

    it("allows proposal and saved snapshot requests 60 seconds before timing out", async () => {
        vi.stubEnv("VITE_RAYFIN_API_URL", "https://dev.example");
        vi.stubEnv("VITE_RAYFIN_PUBLISHABLE_KEY", "pk-dev");
        vi.stubGlobal("fetch", vi.fn()
            .mockResolvedValueOnce(new Response("", { status: 404 }))
            .mockImplementation(() => new Promise(() => {})));
        const { initializeRayfinClient } = await import("./rayfin-client");
        const client = await initializeRayfinClient();
        vi.useFakeTimers();

        const requests = [
            client.data.AppProposalEntry.select(["id"]).execute(),
            client.data.SavedSnapshotEntry.select(["id"]).execute(),
        ];
        let settled = false;
        const results = Promise.allSettled(requests).then((value) => {
            settled = true;
            return value;
        });

        await vi.advanceTimersByTimeAsync(59_999);
        expect(settled).toBe(false);
        await vi.advanceTimersByTimeAsync(1);
        for (const result of await results) {
            expect(result.status).toBe("rejected");
            if (result.status === "rejected") {
                expect(result.reason.message).toContain("Request timed out after 60000ms");
            }
        }
    });

    it("explains fetch failures without mislabeling HTTP errors", async () => {
        const { describeRayfinError } = await import("./rayfin-client");
        const network = describeRayfinError(new NetworkError("Network error: Failed to fetch"), "load proposals");
        expect(network).toContain("browser could not reach");
        expect(network).toContain("CORS");
        expect(network).toContain("Failed to fetch");
        expect(describeRayfinError(new NetworkError("Access denied", 403), "load proposals"))
            .toBe("Could not load proposals: Access denied");
    });
});
