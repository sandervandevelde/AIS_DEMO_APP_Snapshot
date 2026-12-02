//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { RayfinClient, resolveRayfinConfig } from "@microsoft/rayfin-client";
import { NetworkError } from "@microsoft/rayfin-lib";

let _client: RayfinClient | undefined;

export async function initializeRayfinClient(): Promise<RayfinClient> {
    if (_client) return _client;

    const config = await resolveRayfinConfig({
        apiUrl: import.meta.env.VITE_RAYFIN_API_URL,
        publishableKey: import.meta.env.VITE_RAYFIN_PUBLISHABLE_KEY,
        workspaceId: import.meta.env.VITE_FABRIC_WORKSPACE_ID,
        itemId: import.meta.env.VITE_FABRIC_ITEM_ID,
        portalUrl: import.meta.env.VITE_FABRIC_PORTAL_URL,
    });

    if (!config.baseUrl || !config.publishableKey) {
        throw new Error("Rayfin backend configuration is missing its API URL or publishable key. Check the deployment configuration or run 'npx rayfin up'.");
    }

    _client = new RayfinClient({
        ...config,
        baseUrl: config.baseUrl,
        publishableKey: config.publishableKey,
        authStorage: true,
        timeout: 60_000,
    });
    return _client;
}

export function getRayfinClient(): RayfinClient {
    if (!_client) throw new Error("Rayfin client has not been initialized.");
    return _client;
}

export function describeRayfinError(error: unknown, operation: string): string {
    const detail = error instanceof Error ? error.message : String(error);
    if (error instanceof NetworkError && error.status == null) {
        const apiUrl = _client?.runtimeConfig?.apiUrl;
        let endpoint = "the configured Rayfin backend";
        if (apiUrl) {
            try {
                endpoint = new URL(apiUrl).origin;
            } catch {
                endpoint = "the configured Rayfin backend (invalid API URL)";
            }
        }
        return `Could not ${operation}: the browser could not reach ${endpoint}. Check your network connection, browser console for CORS or security errors, and the Rayfin deployment configuration and service health. The browser does not provide the exact cause. Details: ${detail}`;
    }
    return `Could not ${operation}: ${detail}`;
}