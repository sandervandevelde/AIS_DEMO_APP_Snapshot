//-----------------------------------------------------------------------
// <copyright company="Microsoft Corporation">
//        Copyright (c) Microsoft Corporation.  All rights reserved.
//        Licensed under the MIT license. See LICENSE file in the project root for full license information.
// </copyright>
//-----------------------------------------------------------------------

import { createRoot } from 'react-dom/client';
import { bootstrapAuth } from './services/rayfin-auth.service';
import Root from './Root';
import { ErrorFallback } from './ErrorFallback';

import "./global.css"

const root = createRoot(document.getElementById('root')!);
root.render(<div className="flex min-h-screen items-center justify-center bg-background text-foreground">Connecting to Fabric...</div>);
void bootstrapAuth().then(
    (rayfinAuthService) => root.render(<Root rayfinAuthService={rayfinAuthService} />),
    (error: unknown) => root.render(<ErrorFallback error={error} resetErrorBoundary={() => window.location.reload()} />),
);
